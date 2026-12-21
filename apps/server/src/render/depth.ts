/**
 * Depth maps (roadmap 4.23) in the server's workers: renders, loupe tiles and exports of
 * a recipe with depth ranges read the photo's map (`RenderSource.depth`).
 */
import type { Developer } from '@rawtisserie/pipeline/node';
import { storage } from '../storage/index.ts';
import type { DepthSource } from './source.ts';

/**
 * Give `dev` its photo's depth map. One that can't be read is left out: depth ranges
 * then select everything, as in the developer without one. Whether it did.
 */
export async function loadDepth(dev: Developer, depth: DepthSource | null): Promise<boolean> {
  if (!depth) return false;
  const bytes = await storage.read(depth.key).catch(() => null);
  if (!bytes) return false;
  try {
    dev.loadDepth(bytes);
    return true;
  } catch (err) {
    console.warn('A depth map was refused', err);
    return false;
  }
}
