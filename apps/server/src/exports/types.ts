/** Messages between the export runner (`serverExports.ts`) and its worker (`worker.ts`). */
import type { Photo } from '@rawtisserie/api';
import type { EditParams, ExportOptions } from '@rawtisserie/pipeline';
import type { ExposureSource } from '../render/source.ts';

export interface ExportJob {
  jobId: number;
  /** The original's key in the object store. */
  sourceKey: string;
  /** The current recipe; null for the original. */
  params: EditParams | null;
  /** No history yet: the recipe a new image starts with (and its imported edits). */
  autoDefaults: boolean;
  importedEdits: string | null;
  userLuts: { id: string; name: string }[];
  luts: string[];
  exposures: ExposureSource[];
  options: ExportOptions;
  /** The version, for what the file says (its curation, the library's corrections). */
  photo: Photo;
  /** Where the file goes in the object store. */
  key: string;
}

export type ExportJobResult = { jobId: number; ok: true; size: number } | { jobId: number; ok: false; error: string };
