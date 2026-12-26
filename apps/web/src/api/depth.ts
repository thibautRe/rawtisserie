/**
 * Photos' depth maps (roadmap 4.23), which masks' depth ranges read. A library version's
 * comes from the server (`/api/versions/:id/depth`, or a share's), which estimates one the
 * first time it's asked for (seconds), unless this browser can run the net: then the
 * developer asks for a stored map only, and if there's none estimates it here (the server
 * holds back meanwhile: its claim), sends it, and uses the map the server keeps, so it
 * renders as previews do. The public developer's photos are estimated here, or have none.
 * Kept for the last few photos, and where each stands for the mask editor
 * (`useDepthState`).
 */
import { DEPTH_MODEL } from '@rawtisserie/pipeline';
import { useSyncExternalStore } from 'react';

/**
 * Where a photo's map stands: being fetched (or estimated), here, not to be had (no model
 * on this server, or no WebGPU in the public developer: depth ranges select everything),
 * or failed (asked again by the next render that needs it).
 */
export type DepthState = 'loading' | 'ready' | 'unavailable' | 'failed';

/** Estimates the open photo's map in this browser (`RenderBackend.estimateDepth` with the net). */
export type EstimateDepth = () => Promise<ArrayBuffer>;

/** Maps kept, by key: a few photos' (each a few hundred KB). */
const KEPT = 8;
const maps = new Map<string, Promise<ArrayBuffer | null>>();
const states = new Map<string, DepthState>();
const listeners = new Set<() => void>();

const depthUrl = (base: string, versionId: string) =>
  `${base}/versions/${encodeURIComponent(versionId)}/depth?model=${DEPTH_MODEL}`;

function setState(key: string, state: DepthState) {
  states.set(key, state);
  for (const l of listeners) l();
}

/** The map kept under `key`, or `load`'s (then kept, and followed by `useDepthState`). */
function kept(key: string, load: () => Promise<ArrayBuffer | null>): Promise<ArrayBuffer | null> {
  let map = maps.get(key);
  if (map) {
    // Most recently used last.
    maps.delete(key);
    maps.set(key, map);
    return map;
  }
  setState(key, 'loading');
  map = load();
  map.then(
    (bytes) => setState(key, bytes ? 'ready' : 'unavailable'),
    () => {
      // Asked again by the next render that needs it.
      if (maps.get(key) === map) maps.delete(key);
      setState(key, 'failed');
    },
  );
  maps.set(key, map);
  while (maps.size > KEPT) maps.delete(maps.keys().next().value!);
  return map.catch(() => null);
}

async function get(url: string): Promise<ArrayBuffer | null | 'none'> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (res.status === 204) return null;
  if (res.status === 404 && url.includes('estimate=browser')) return 'none';
  if (!res.ok) throw new Error(`Depth map: ${res.status} ${res.statusText}`);
  return res.arrayBuffer();
}

/** Estimated here, then sent: answers the map the server keeps (another, if it had one). */
async function estimateAndSend(base: string, versionId: string, estimate: EstimateDepth): Promise<ArrayBuffer> {
  const map = await estimate();
  const res = await fetch(`${base}/versions/${encodeURIComponent(versionId)}/depth`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream' },
    body: map,
  });
  if (!res.ok) throw new Error(`Depth map: ${res.status} ${res.statusText}`);
  return res.arrayBuffer();
}

/**
 * The depth map of version `versionId`'s photo through `base` (`/api`, or a share's), or
 * null when there's none to be had: a `RenderBackend` depth source. With `estimate` (one's
 * own library, in a browser that runs the net), estimated here if the server has none; if
 * that fails, the server estimates it.
 */
export function depthMap(base: string, versionId: string, estimate?: EstimateDepth): Promise<ArrayBuffer | null> {
  const url = depthUrl(base, versionId);
  return kept(url, async () => {
    if (estimate) {
      const stored = await get(`${url}&estimate=browser`);
      if (stored !== 'none') return stored;
      try {
        return await estimateAndSend(base, versionId, estimate);
      } catch (err) {
        console.warn('Depth estimated on the server instead', err);
        const map = await get(`${url}&estimate=server`);
        return map === 'none' ? null : map;
      }
    }
    const map = await get(url);
    return map === 'none' ? null : map;
  });
}

/**
 * The depth map of a photo of the public developer (`key`: the file opened), estimated
 * here, or null without `estimate` (no WebGPU).
 */
export function localDepthMap(key: string, estimate: EstimateDepth | null): Promise<ArrayBuffer | null> {
  return kept(`local:${key}`, () => (estimate ? estimate() : Promise.resolve(null)));
}

/** The key `useDepthState` follows: a version's (through `base`), or a local photo's. */
export const depthKey = (base: string, versionId: string) => depthUrl(base, versionId);
export const localDepthKey = (key: string) => `local:${key}`;

/** Where the map under `key` (`depthKey`, `localDepthKey`) stands; null when nothing asked for it yet. */
export function useDepthState(key: string | undefined): DepthState | null {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
    () => (key ? (states.get(key) ?? null) : null),
  );
}
