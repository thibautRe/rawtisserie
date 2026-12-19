/**
 * Raw denoise kept with the photo (roadmap 3.12), in the server's workers: renders,
 * loupe tiles and exports read it when it's the recipe's (they never denoise for
 * previews). Taken into the developer, it's checked against the photo there.
 */
import { type EditParams, denoiseKeyName } from '@rawtisserie/pipeline';
import type { Developer } from '@rawtisserie/pipeline/node';
import { storage } from '../storage/index.ts';

/** Where the photo's kept denoise is, and its `denoiseKeyName` (`RenderSource.kept`). */
export interface KeptSource {
  storageKey: string;
  key: string;
}

/**
 * Take the photo's kept denoise into `dev` when it's for `recipe`: renders of a recipe
 * with that key then read it, at any strength. Whether it did.
 */
export async function takeKept(dev: Developer, recipe: EditParams | null, kept: KeptSource | null): Promise<boolean> {
  if (!kept || !recipe || denoiseKeyName(recipe) !== kept.key) return false;
  const bytes = await storage.read(kept.storageKey);
  if (!bytes) return false;
  try {
    dev.provideKeptDenoise(bytes);
    return true;
  } catch (err) {
    // Damaged, or not this photo's: rendered without it.
    console.warn('A kept raw denoise was refused', err);
    return false;
  }
}
