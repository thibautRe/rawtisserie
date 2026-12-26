/**
 * Raw denoise models (roadmap 3.5), downloaded the first time a recipe uses one and kept
 * in the browser (`fetchModelFile`; `scripts/fetch-denoise-models.sh` pins them).
 */
import { fetchModelFile } from './modelFiles.ts';

export function fetchDenoiseModel(id: string, onProgress?: (fraction: number) => void): Promise<ArrayBuffer | null> {
  return fetchModelFile(`/api/denoise-models/${encodeURIComponent(id)}`, 'denoise-models', onProgress);
}
