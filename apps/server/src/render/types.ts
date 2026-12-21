import type { EditParams, FocusMap, PhotoMetadata } from '@rawtisserie/pipeline';
import type { KeptSource } from './kept.ts';
import type { DepthSource, ExposureSource } from './source.ts';

export interface RenderJob {
  jobId: number;
  /** The original's key in the object store. */
  sourceKey: string;
  params: EditParams | null;
  /** The version has no history: render the recipe a new image starts with (`defaultRecipe`). */
  autoDefaults: boolean;
  /** With `autoDefaults`: edits from another application, imported on top of the default recipe. */
  importedEdits: string | null;
  /** With `importedEdits`: the owner's LUTs by name (theirs: they may render with them). */
  userLuts: { id: string; name: string }[];
  extractMetadata: boolean;
  /** Measure where the photo is in focus (it hasn't been, or by an older measure). */
  measureFocus: boolean;
  /** Ids of the LUTs the recipe may use (built-in, or the owner's). */
  luts: string[];
  /** The other photos the recipe blends in (multiple exposure). */
  exposures: ExposureSource[];
  /** The photo's kept raw denoise, when it's the recipe's (roadmap 3.12). */
  kept: KeptSource | null;
  /** The photo's depth map, when the recipe reads it (roadmap 4.23). */
  depth: DepthSource | null;
  /** Renders to store as AVIF (`quality` on sharp's 1–100 scale), by object key. */
  outputs: { key: string; maxSize: number; quality: number }[];
}

export type RenderResult =
  | {
      jobId: number;
      ok: true;
      metadata: PhotoMetadata | null;
      /** With `measureFocus`, where the photo is in focus. */
      focus: FocusMap | null;
      /** With `autoDefaults`, the recipe rendered: `defaultRecipe`, its auto-tunes run. */
      defaultRecipe: EditParams | null;
      /** With `importedEdits`, their import on top of `defaultRecipe` (what was rendered then). */
      imported: { label: string; recipe: EditParams } | null;
      /** `params` with its pending auto-tunes resolved (what was rendered), if it had any. */
      resolvedRecipe: EditParams | null;
    }
  | { jobId: number; ok: false; error: string };
