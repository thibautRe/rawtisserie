/** The recipe a version without history renders with, for the workers that render on demand. */
import { defaultRecipe, importEdits, lutIds } from '@rawtisserie/pipeline';
import { type Developer, lensfun } from '@rawtisserie/pipeline/node';
import { readLut } from '../luts/files.ts';

/** What a version without history shows: the default recipe, or the edits it was imported with on top. */
export async function startingRecipe(
  dev: Developer,
  importedEdits: string | null,
  luts: { id: string; name: string }[],
) {
  const metadata = JSON.parse(dev.metadata());
  const base = defaultRecipe(metadata, lensfun());
  if (!importedEdits) return base;
  const recipe = (await importEdits(importedEdits, { base, metadata, luts }).catch(() => null))?.recipe ?? base;
  // The user's LUTs it found by name.
  for (const id of lutIds(recipe)) {
    if (dev.hasLut(id)) continue;
    const lut = await readLut(id);
    if (lut) dev.loadLut(lut);
  }
  return recipe;
}
