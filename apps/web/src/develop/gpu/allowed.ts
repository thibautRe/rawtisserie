/**
 * Whether the developer may run the point pass on the GPU (roadmap 2.8): yes unless
 * `localStorage.gpu` is `'off'`, a way out for a driver that renders wrongly, and how
 * `perf/sliders.perf.ts` measures the CPU.
 */
export const GPU_KEY = 'gpu';

export function gpuAllowed(): boolean {
  try {
    return localStorage.getItem(GPU_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** What rendered a frame's point operations. */
export type Engine = 'gpu' | 'pool' | 'cpu';
