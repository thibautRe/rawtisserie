/**
 * Photos' depth maps (roadmap 4.23), which masks' depth ranges read: fetched from the
 * server (`/api/versions/:id/depth`, or a share's), which estimates one the first time
 * it's asked for (seconds). Kept here for the last few versions, and where each stands
 * for the mask editor (`useDepthState`).
 */
import { DEPTH_MODEL } from '@rawtisserie/pipeline';
import { useSyncExternalStore } from 'react';

/**
 * Where a version's map stands: being fetched (or estimated), here, not to be had on
 * this server (no model: depth ranges select everything), or failed (asked again by the
 * next render that needs it).
 */
export type DepthState = 'loading' | 'ready' | 'unavailable' | 'failed';

/** Maps kept, by address: a few photos' (each a few hundred KB). */
const KEPT = 8;
const maps = new Map<string, Promise<ArrayBuffer | null>>();
const states = new Map<string, DepthState>();
const listeners = new Set<() => void>();

const depthUrl = (base: string, versionId: string) =>
  `${base}/versions/${encodeURIComponent(versionId)}/depth?model=${DEPTH_MODEL}`;

function setState(url: string, state: DepthState) {
  states.set(url, state);
  for (const l of listeners) l();
}

/**
 * The depth map of version `versionId`'s photo through `base` (`/api`, or a share's), or
 * null when the server can't make one: a `RenderBackend` depth source.
 */
export function depthMap(base: string, versionId: string): Promise<ArrayBuffer | null> {
  const url = depthUrl(base, versionId);
  let map = maps.get(url);
  if (map) {
    // Most recently used last.
    maps.delete(url);
    maps.set(url, map);
    return map;
  }
  setState(url, 'loading');
  map = fetch(url, { credentials: 'same-origin' }).then(async (res) => {
    if (res.status === 204) return null;
    if (!res.ok) throw new Error(`Depth map: ${res.status} ${res.statusText}`);
    return res.arrayBuffer();
  });
  map.then(
    (bytes) => setState(url, bytes ? 'ready' : 'unavailable'),
    () => {
      // Asked again by the next render that needs it.
      if (maps.get(url) === map) maps.delete(url);
      setState(url, 'failed');
    },
  );
  maps.set(url, map);
  while (maps.size > KEPT) maps.delete(maps.keys().next().value!);
  return map.catch(() => null);
}

/** Where version `versionId`'s map stands; null when nothing asked for it yet. */
export function useDepthState(base: string, versionId: string | undefined): DepthState | null {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
    () => (versionId ? (states.get(depthUrl(base, versionId)) ?? null) : null),
  );
}
