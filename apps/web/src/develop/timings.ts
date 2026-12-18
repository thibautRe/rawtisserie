/**
 * Where a frame's time goes, step by step, in the pipeline worker (roadmap 2.8 step 3:
 * measuring browsers and devices). Steps mark their end; each gets the time since the
 * last mark. The developer shows them when its address has `timings` (`showTimings`),
 * phones included, where there's no console at hand.
 */
export type Timings = Record<string, number>;

let current: Timings | null = null;
let last = 0;

/** A frame starts (at `now`, `performance.now()`). */
export function startTimings(now: number) {
  current = {};
  last = now;
}

/** The step called `name` ends now: its time since the last mark (summed if it repeats). */
export function mark(name: string) {
  if (!current) return;
  const now = performance.now();
  current[name] = (current[name] ?? 0) + now - last;
  last = now;
}

/** The frame's steps, and none from now on until the next frame starts. */
export function takeTimings(): Timings | null {
  const t = current;
  current = null;
  return t;
}

/** Whether the developer shows each frame's steps (`?timings` in its address). */
export const showTimings = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('timings');
