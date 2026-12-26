/**
 * Model files the browser runs (raw denoise's networks, the nets behind masks), downloaded
 * the first time they're needed and kept in the browser (Cache API, one cache per kind):
 * an id never names another file. Without the Cache API (plain HTTP), the HTTP cache keeps
 * them (the server says so), up to its size limits.
 */
import { fetchBytes } from '../api/client.ts';

/** The file at `url` (kept in the cache `cacheName`), or null when it can't be had. */
export async function fetchModelFile(
  url: string,
  cacheName: string,
  onProgress?: (fraction: number) => void,
): Promise<ArrayBuffer | null> {
  const cache = typeof caches === 'undefined' ? null : await caches.open(cacheName).catch(() => null);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    try {
      return await hit.arrayBuffer();
    } catch {
      // Unreadable: downloaded again below, which replaces it.
    }
  }
  const bytes = await fetchBytes(url, onProgress).catch(() => null);
  if (!bytes) return null;
  void cache
    ?.put(url, new Response(bytes.slice(0), { headers: { 'content-type': 'application/octet-stream' } }))
    .catch(() => {});
  return bytes;
}
