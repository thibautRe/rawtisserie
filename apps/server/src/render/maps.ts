/**
 * Photo maps (roadmap 4.23) in the server's workers: renders, loupe tiles and exports of
 * a recipe with depth or sky parts read the photo's maps (`RenderSource.maps`).
 */
import type { Developer } from '@rawtisserie/pipeline/node';
import { storage } from '../storage/index.ts';
import type { MapSource } from './source.ts';

/**
 * Give `dev` its photo's maps it doesn't have yet. One that can't be read is left out:
 * parts of its kind then select everything, as in the developer without one.
 */
export async function loadMaps(dev: Developer, maps: readonly MapSource[]): Promise<void> {
  for (const map of maps) {
    if (dev.hasMap(map.kind)) continue;
    const bytes = await storage.read(map.key).catch(() => null);
    if (!bytes) continue;
    try {
      dev.loadMap(bytes);
    } catch (err) {
      console.warn(`A ${map.kind} map was refused`, err);
    }
  }
}
