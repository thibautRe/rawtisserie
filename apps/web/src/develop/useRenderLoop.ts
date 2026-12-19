import type { EditParams } from '@rawtisserie/pipeline';
import { useEffect, useRef, useState } from 'react';
import { type Frame, PipelineCrash, type RenderBackend } from './renderBackend.ts';
import type { Overlays, Region } from './protocol.ts';
import type { ScopeRequest } from './scopes.ts';

/** The shortest time between two renders' starts, while dragging. */
const MIN_FRAME_MS = 1000 / 60;

export interface Job {
  params: EditParams;
  /** Bounds of the full-size render, in device pixels. */
  width: number;
  height: number;
  /** Only this part of the full-size render (a zoomed-in view). */
  region?: Region | null;
  /** Fraction of the full size actually rendered (< 1 for drafts). */
  scale: number;
  overlays: Overlays;
  /** A scope to draw from the render. */
  scope?: ScopeRequest | null;
  /** A compared recipe (`RenderBackend.render`'s `compare`). */
  compare?: boolean;
}

/** Whether two frames sit the same way: only their pixels (and scope, timing) differ. */
function sameGeometry(a: Frame, b: Frame) {
  const p = a.placement;
  const q = b.placement;
  return (
    a.fullWidth === b.fullWidth &&
    a.fullHeight === b.fullHeight &&
    a.sourceWidth === b.sourceWidth &&
    a.sourceHeight === b.sourceHeight &&
    p.x === q.x &&
    p.y === q.y &&
    p.width === q.width &&
    p.height === q.height &&
    p.frameWidth === q.frameWidth &&
    p.frameHeight === q.frameHeight &&
    JSON.stringify(a.mapping) === JSON.stringify(b.mapping)
  );
}

/**
 * Re-render whenever the parameters or the viewport change. At most one render is
 * in flight; changes made meanwhile are coalesced into a single follow-up render,
 * so dragging a slider never builds up a backlog.
 *
 * `frame` is React state, the frame last committed with its geometry. Frames come at up
 * to 60 a second (the GPU's, roadmap 2.8), and a commit re-renders the whole developer:
 * a frame that sits like the shown one, with a newer render already queued (so the
 * developer renders for that change anyway), goes to `present` instead, which hands its
 * bitmaps to their canvases. Any other frame, the last of a drag included, is committed,
 * and the caller draws it in a layout effect, in step with its placement. `pending`,
 * `progress` (counts frames shown) and `ms` follow every frame.
 */
export function useRenderLoop(backend: RenderBackend | null, job: Job | null, present?: (frame: Frame) => void) {
  /** The last frame committed, and the job it was rendered for. */
  const [shown, setShown] = useState<{ frame: Frame; job: Job } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** `retried`: the job last rendered again after a crash (once only: it may crash again). */
  const state = useRef<{ busy: boolean; next: Job | null; retried: Job | null }>({
    busy: false,
    next: null,
    retried: null,
  });
  /** The last frame shown either way, the job it was for, and how many there were. */
  const latest = useRef<{ frame: Frame | null; job: Job | null; count: number }>({ frame: null, job: null, count: 0 });
  const presentRef = useRef(present);
  presentRef.current = present;

  useEffect(() => {
    if (!backend || !job || job.width < 1 || job.height < 1) return;
    const s = state.current;
    const run = async (j: Job) => {
      s.busy = true;
      const start = performance.now();
      try {
        const full = { width: j.width, height: j.height, region: j.region };
        const frame = await backend.render(
          j.params,
          Math.floor(j.width * j.scale),
          Math.floor(j.height * j.scale),
          j.overlays,
          full,
          j.region && scaleRegion(j.region, j.scale),
          j.scope,
          j.compare,
        );
        const last = latest.current;
        const quiet = !!s.next && !!presentRef.current && !!last.frame && sameGeometry(last.frame, frame);
        latest.current = { frame, job: j, count: last.count + 1 };
        if (quiet) presentRef.current!(frame);
        else setShown({ frame, job: j });
        setError(null);
      } catch (err) {
        // The pipeline crashed (out of memory): once the photo is open again in another
        // worker, this job renders again, unless a newer one is waiting.
        if (err instanceof PipelineCrash && s.retried !== j) {
          const reopened = await err.reopened.then(
            () => true,
            () => false,
          );
          if (reopened) {
            s.retried = j;
            s.next ??= j;
            return;
          }
        }
        setError(err instanceof Error ? err.message : String(err));
        // Nothing more is coming for this job.
        latest.current = { ...latest.current, job: j };
        setShown((prev) => prev && { frame: prev.frame, job: j });
      } finally {
        // Renders faster than the screen (the GPU's, roadmap 2.8) would only load the
        // main thread with frames it can't show: at most one per 60 Hz frame. Changes
        // made meanwhile still coalesce into the next.
        const wait = MIN_FRAME_MS - (performance.now() - start);
        if (wait > 0 && s.next) await new Promise((resolve) => setTimeout(resolve, wait));
        s.busy = false;
        const next = s.next;
        s.next = null;
        if (next) void run(next);
      }
    };
    if (s.busy) s.next = job;
    else void run(job);
  }, [backend, job]);

  // Read on each render: frames presented without a commit count too.
  const { job: shownJob, count, frame: last } = latest.current;
  // Whether the frame doesn't show the latest job yet (rendering, or queued).
  const pending = !!job && shownJob !== job;
  return {
    frame: shown?.frame ?? null,
    error,
    pending,
    progress: count,
    ms: last?.ms ?? null,
    engine: last?.engine ?? null,
  };
}

/** `r` of a render, in a render `scale` times its size (rounded outwards). */
function scaleRegion(r: Region, scale: number): Region {
  if (scale === 1) return r;
  const x = Math.floor(r.x * scale);
  const y = Math.floor(r.y * scale);
  return { x, y, width: Math.ceil((r.x + r.width) * scale) - x, height: Math.ceil((r.y + r.height) * scale) - y };
}
