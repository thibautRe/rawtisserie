import type { PhotoMetadata } from '@rawtisserie/pipeline';
import type { ExportInfo } from '@rawtisserie/api';

// A library version's: shared with the server's exports (roadmap 6.7).
export { photoExportInfo, photoFilenameFields, type ExportInfo } from '@rawtisserie/api';

/** A file opened from disk: its own metadata, no curation. */
export function fileExportInfo(filename: string, metadata: PhotoMetadata): ExportInfo {
  return {
    metadata: { photo: metadata, title: null, description: null, rating: 0, label: null, tags: [] },
    filename: {
      filename,
      versionName: null,
      versionIndex: 1,
      versionCount: 1,
      title: null,
      capturedAt: metadata.capturedAt,
      camera: metadata.model,
      lens: metadata.lensModel,
      iso: metadata.iso,
      rating: 0,
    },
  };
}
