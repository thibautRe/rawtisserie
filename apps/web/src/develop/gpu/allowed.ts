/**
 * Whether the developer may use the GPU (roadmap 2.8): yes unless it's switched off on
 * this device, from the render time's panel (`setGpuAllowed`, `localStorage.gpu` =
 * `'off'`): a way out for a driver that renders wrongly, and how `perf/sliders.perf.ts`
 * measures the CPU. Off, the point pass, the detail steps and raw denoise all run on the
 * processor.
 */
import { useSyncExternalStore } from 'react';

export const GPU_KEY = 'gpu';

/** The choice when it can't be stored: it lasts as long as the page. */
let unstored: boolean | null = null;

export function gpuAllowed(): boolean {
  if (unstored !== null) return unstored;
  try {
    return localStorage.getItem(GPU_KEY) !== 'off';
  } catch {
    return true;
  }
}

const listeners = new Set<() => void>();

/** Use the GPU or not from now on, on this device. */
export function setGpuAllowed(on: boolean) {
  try {
    if (on) localStorage.removeItem(GPU_KEY);
    else localStorage.setItem(GPU_KEY, 'off');
    unstored = null;
  } catch {
    // Private browsing may refuse.
    unstored = on;
  }
  for (const l of listeners) l();
}

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  // Switched in another tab.
  const storage = (e: StorageEvent) => e.key === GPU_KEY && onChange();
  addEventListener('storage', storage);
  return () => {
    listeners.delete(onChange);
    removeEventListener('storage', storage);
  };
};

/** [`gpuAllowed`], following the switch. */
export function useGpuAllowed(): boolean {
  return useSyncExternalStore(subscribe, gpuAllowed, () => true);
}

/** What rendered a frame's point operations. */
export type Engine = 'gpu' | 'pool' | 'cpu';
