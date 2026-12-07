/**
 * What an export of a library version writes into its file and names it by: shared by the
 * browser's exports and the server's (roadmap 6.7).
 */
import type { ExportMetadata, FilenameFields, PhotoMetadata } from '@rawtisserie/pipeline';
import type { Photo } from './index.ts';

/** What an export knows about the photo: its file's metadata, and what file names can use. */
export interface ExportInfo {
  metadata: ExportMetadata;
  filename: FilenameFields;
}

/**
 * A library version: the file's metadata with the library's corrections (camera,
 * exposure, date, location, artist…), and the version's curation.
 */
export function photoExportInfo(photo: Photo, metadata: PhotoMetadata): ExportInfo {
  const corrected: PhotoMetadata = {
    ...metadata,
    make: photo.cameraMake,
    model: photo.cameraModel,
    lensModel: photo.lens,
    iso: photo.iso,
    exposureTime: photo.exposureTime,
    fNumber: photo.fNumber,
    focalLength: photo.focalLength,
    exposureBias: photo.exposureBias,
    capturedAt: photo.capturedAt,
    gpsLatitude: photo.gpsLatitude,
    gpsLongitude: photo.gpsLongitude,
    // A corrected position makes the file's altitude meaningless.
    gpsAltitude:
      photo.gpsLatitude === metadata.gpsLatitude && photo.gpsLongitude === metadata.gpsLongitude
        ? metadata.gpsAltitude
        : null,
    artist: photo.artist,
    copyright: photo.copyright,
  };
  return {
    metadata: {
      photo: corrected,
      title: photo.title,
      description: photo.description,
      rating: photo.rating,
      label: photo.colorLabel,
      tags: photo.tags,
    },
    filename: photoFilenameFields(photo),
  };
}

/** What a library version's file names can refer to (the library's values, corrections included). */
export function photoFilenameFields(photo: Photo): FilenameFields {
  return {
    filename: photo.filename,
    versionName: photo.versionName,
    versionIndex: photo.versionIndex,
    versionCount: photo.versionCount,
    title: photo.title,
    capturedAt: photo.capturedAt,
    camera: photo.cameraModel,
    lens: photo.lens,
    iso: photo.iso,
    rating: photo.rating,
  };
}

/** `name`, or with -2, -3… before its extension until `taken` says no. */
export function uniqueName(name: string, taken: (name: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken(candidate)) return candidate;
  }
}
