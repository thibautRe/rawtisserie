import type { Photo } from '@rawtisserie/api';
import { fetchBytes } from '../api/client.ts';
import { fetchOriginal } from '../api/originals.ts';
import { SHOWCASE } from './handoff.ts';
import type { Sample } from './samples.ts';

/**
 * A demo sample's RAW file for the public developer (`samplePath`): its original, through
 * the showcase's share, on rawtisserie.com. Elsewhere the share isn't there (and its
 * server grants no CORS), so it's the binned DNG the demo develops.
 */
export async function sampleFile(
  sample: Sample,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<File> {
  if (window.location.origin === SHOWCASE.origin) {
    const base = `/api/shared/${SHOWCASE.share}`;
    const res = await fetch(`${base}/versions/${sample.version}`, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { photoId, filename } = (await res.json()) as Pick<Photo, 'photoId' | 'filename'>;
    const bytes = await fetchOriginal(`${base}/photos/${photoId}/original`, { onProgress, signal });
    return new File([bytes], filename);
  }
  const bytes = await fetchBytes(sample.raw, onProgress, signal);
  return new File([bytes], `${sample.id}.dng`);
}
