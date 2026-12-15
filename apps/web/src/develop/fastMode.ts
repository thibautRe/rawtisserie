/**
 * Fast mode (roadmap 10.4): the library's developer opens a photo's fast copy (a few MB,
 * `fastUrl`) instead of its original on phones and slow connections, and High-res mode
 * swaps the original in once it's there. "Fast" and "High-res" are what the app says;
 * the copy and how it's made are the pipeline's (`fast.rs`).
 *
 * - An original already in the browser (`hasOriginal`) opens as is: nothing to wait for.
 * - Phones open the copy and fetch the original only when asked (a phone plan pays it).
 * - Elsewhere, the copy first, then the original behind it, swapped in when it's there;
 *   the original at once only when it's known to come quickly (`quickFor`, from the
 *   speed of the last downloads, which the original behind the copy measures).
 * - An instance on this machine (`localhost`, `isLocalInstance`) opens originals: there's
 *   no network to spare, and making the copy would only add a wait.
 * - `Always` opens the copy everywhere, and the original only when asked, as phones do.
 * - The preference (`Automatic`, `Always`, `Never`) is the device's (localStorage), set
 *   from the status bar's save indicator, where what's shown is said.
 */
import { useSyncExternalStore } from 'react';
import { knownSpeed } from '../api/originals.ts';

export type FastModePreference = 'auto' | 'always' | 'never';

export const FAST_MODE_PREFERENCES: { value: FastModePreference; label: string; description: string }[] = [
  { value: 'auto', label: 'Automatic', description: 'Until the high-res file is in; on phones, until asked' },
  { value: 'always', label: 'Always', description: 'High-res only when you ask for it' },
  { value: 'never', label: 'Never', description: 'Always wait for the high-res file' },
];

const PREFERENCE_KEY = 'developer.fastMode';

const listeners = new Set<() => void>();

function readPreference(): FastModePreference {
  const saved = localStorage.getItem(PREFERENCE_KEY);
  return saved === 'always' || saved === 'never' ? saved : 'auto';
}

export function setFastModePreference(value: FastModePreference) {
  localStorage.setItem(PREFERENCE_KEY, value);
  for (const l of listeners) l();
}

export function useFastModePreference(): FastModePreference {
  return useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), readPreference);
}

/** Up to this to download the original: quick, no copy first. */
export const QUICK_SECONDS = 4;

/** Whether a file of `bytes` is known to download quickly (not before any download). */
export function quickFor(bytes: number): boolean {
  const speed = knownSpeed();
  return speed !== null && bytes / speed <= QUICK_SECONDS;
}

/**
 * The app is served from this machine (a local instance): originals come at disk speed.
 * `debug.remote` in localStorage says otherwise (the browser checks, served locally).
 */
export function isLocalInstance(hostname = location.hostname): boolean {
  if (localStorage.getItem('debug.remote')) return false;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

/** How a photo opens: from its fast copy or not, and whether the original follows unasked. */
export interface Opening {
  fast: boolean;
  /** Fetch the original behind the copy, and swap it in (not on phones). */
  highResBehind: boolean;
}

export function chooseOpening(o: {
  preference: FastModePreference;
  phone: boolean;
  /** Null: the photo has no copy (an image). */
  fastUrl: string | null;
  /** The original is in the browser already. */
  cached: boolean;
  /** Served from this machine (`isLocalInstance`): Automatic opens originals. */
  local: boolean;
  fileSize: number;
}): Opening {
  const never = { fast: false, highResBehind: false };
  if (!o.fastUrl || o.cached || o.preference === 'never') return never;
  if (o.preference === 'always') return { fast: true, highResBehind: false };
  if (o.local) return never;
  if (o.phone) return { fast: true, highResBehind: false };
  return quickFor(o.fileSize) ? never : { fast: true, highResBehind: true };
}

/** What the developer shows of Fast mode (`DeveloperView`'s `fast`): a photo that has a copy. */
export interface FastState {
  /** The fast copy is shown (Fast mode); false once the original is (High-res mode). */
  shown: boolean;
  /** What a sample of the copy stands for, in the original's photosites along each side. */
  block: number;
  /** The original's download, as a fraction, while it goes on. */
  progress: number | null;
  /** Why the original couldn't be had, the last time it was asked for. */
  error: string | null;
  /** The original's size, in bytes. */
  fileSize: number;
  /** Download the original and show it: done once it's shown (at once if it is). */
  highRes: () => Promise<void>;
}

/** The preference now, outside React (`useFastModePreference` in it). */
export function fastModePreference(): FastModePreference {
  return readPreference();
}

/**
 * The high-res file behind a fast copy, for one load of the page: downloaded once, by
 * whoever asks first (the page behind the copy, or the user), and swapped in by `swap`.
 * Progress and failure go to `onChange`; `abort` stops it when the page leaves the photo.
 */
export class HighResDownload {
  #promise: Promise<void> | null = null;
  readonly #abort = new AbortController();
  readonly #fetch: (o: { signal: AbortSignal; onProgress: (p: number) => void }) => Promise<ArrayBuffer>;
  readonly #swap: (bytes: ArrayBuffer) => Promise<unknown>;
  readonly #onChange: (s: { progress: number | null; error: string | null; done: boolean }) => void;

  constructor(
    fetch: (o: { signal: AbortSignal; onProgress: (p: number) => void }) => Promise<ArrayBuffer>,
    swap: (bytes: ArrayBuffer) => Promise<unknown>,
    onChange: (s: { progress: number | null; error: string | null; done: boolean }) => void,
  ) {
    this.#fetch = fetch;
    this.#swap = swap;
    this.#onChange = onChange;
  }

  get started() {
    return this.#promise !== null;
  }

  /** Download and swap in the high-res file: done once it's shown. Asked again after a failure, it tries again. */
  start(): Promise<void> {
    this.#promise ??= (async () => {
      const signal = this.#abort.signal;
      try {
        this.#onChange({ progress: 0, error: null, done: false });
        const bytes = await this.#fetch({
          signal,
          onProgress: (progress) => !signal.aborted && this.#onChange({ progress, error: null, done: false }),
        });
        if (signal.aborted) return;
        await this.#swap(bytes);
        if (!signal.aborted) this.#onChange({ progress: null, error: null, done: true });
      } catch (err) {
        this.#promise = null;
        if (signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        this.#onChange({ progress: null, error: `The high-res file couldn’t be downloaded: ${message}`, done: false });
        throw err;
      }
    })();
    return this.#promise;
  }

  abort() {
    this.#abort.abort();
  }
}
