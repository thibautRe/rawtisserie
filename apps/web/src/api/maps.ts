/**
 * Photos' maps (roadmap 4.23: depth, sky), which masks' depth and sky parts read. A
 * library version's comes from the server (`/api/versions/:id/<kind>`, or a share's),
 * which estimates one the first time it's asked for (seconds), unless this browser can
 * run the net: then the developer asks for a stored map only, and if there's none
 * estimates it here (the server holds back meanwhile: its claim), sends it, and uses the
 * map the server keeps, so it renders as previews do. The public developer's photos are
 * estimated here, or have none. Kept for the last few photos, and where each stands for
 * the mask editor (`useMapState`).
 */
import { MAP_MODELS, type MapKind } from '@rawtisserie/pipeline';
import { useMemo, useSyncExternalStore } from 'react';

/**
 * Where a photo's map stands: being fetched (or estimated), here, not to be had (no model
 * on this server, or no WebGPU in the public developer: its parts select everything), or
 * failed (asked again by the next render that needs it).
 */
export type MapState = 'loading' | 'ready' | 'unavailable' | 'failed';

/** Where each of a photo's maps stands (`idle`: not asked for yet). */
export type MapStates = Record<MapKind, MapState | 'idle'>;

/** Estimates the open photo's map of a kind in this browser (`RenderBackend.estimateMap` with its net). */
export type EstimateMap = (kind: MapKind) => Promise<ArrayBuffer>;

/** Maps kept, by key: a few photos' (each a few hundred KB). */
const KEPT = 12;
const maps = new Map<string, Promise<ArrayBuffer | null>>();
const states = new Map<string, MapState>();
const listeners = new Set<() => void>();

const mapUrl = (base: string, versionId: string, kind: MapKind) =>
  `${base}/versions/${encodeURIComponent(versionId)}/${kind}?model=${MAP_MODELS[kind]}`;

function setState(key: string, state: MapState) {
  states.set(key, state);
  for (const l of listeners) l();
}

/** The map kept under `key`, or `load`'s (then kept, and followed by `useMapState`). */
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
  if (!res.ok) throw new Error(`Photo map: ${res.status} ${res.statusText}`);
  return res.arrayBuffer();
}

/** Estimated here, then sent: answers the map the server keeps (another, if it had one). */
async function estimateAndSend(base: string, versionId: string, kind: MapKind, estimate: EstimateMap) {
  const map = await estimate(kind);
  const res = await fetch(`${base}/versions/${encodeURIComponent(versionId)}/${kind}`, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream' },
    body: map,
  });
  if (!res.ok) throw new Error(`Photo map: ${res.status} ${res.statusText}`);
  return res.arrayBuffer();
}

/**
 * The map of `kind` of version `versionId`'s photo through `base` (`/api`, or a share's),
 * or null when there's none to be had: a `RenderBackend` map source. With `estimate`
 * (one's own library, in a browser that runs the nets), estimated here if the server has
 * none; if that fails, the server estimates it.
 */
export function photoMap(
  base: string,
  versionId: string,
  kind: MapKind,
  estimate?: EstimateMap,
): Promise<ArrayBuffer | null> {
  const url = mapUrl(base, versionId, kind);
  return kept(url, async () => {
    if (estimate) {
      const stored = await get(`${url}&estimate=browser`);
      if (stored !== 'none') return stored;
      try {
        return await estimateAndSend(base, versionId, kind, estimate);
      } catch (err) {
        console.warn(`The ${kind} map estimated on the server instead`, err);
        const map = await get(`${url}&estimate=server`);
        return map === 'none' ? null : map;
      }
    }
    const map = await get(url);
    return map === 'none' ? null : map;
  });
}

/**
 * The map of `kind` of a photo of the public developer (`key`: the file opened),
 * estimated here, or null without `estimate` (no WebGPU).
 */
export function localPhotoMap(key: string, kind: MapKind, estimate: EstimateMap | null): Promise<ArrayBuffer | null> {
  return kept(localMapKey(key, kind), () => (estimate ? estimate(kind) : Promise.resolve(null)));
}

/** The key `useMapState` follows: a version's (through `base`), or a local photo's. */
export const mapKey = (base: string, versionId: string, kind: MapKind) => mapUrl(base, versionId, kind);
export const localMapKey = (key: string, kind: MapKind) => `local:${kind}:${key}`;

/** Where the map under `key` (`mapKey`, `localMapKey`) stands; null when nothing asked for it yet. */
export function useMapState(key: string | undefined): MapState | null {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
    () => (key ? (states.get(key) ?? null) : null),
  );
}

/**
 * Where each of a photo's maps stands, by `keyOf` (a kind's `mapKey` or `localMapKey`), or
 * null without one (`keyOf` null: the photo can have none).
 */
export function useMapStates(keyOf: ((kind: MapKind) => string) | null): MapStates | null {
  const depth = useMapState(keyOf?.('depth'));
  const sky = useMapState(keyOf?.('sky'));
  const some = keyOf !== null;
  return useMemo(() => (some ? { depth: depth ?? 'idle', sky: sky ?? 'idle' } : null), [some, depth, sky]);
}
