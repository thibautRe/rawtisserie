-- Photos received from another instance got its `exif` but not the width and height a
-- render reads from it (their renders never read the file's metadata again, since `exif`
-- was there), so the info panel showed no size for them. `exifColumns` now copies them;
-- this fills the photos received before.
UPDATE photos
SET width = (exif->>'width')::int, height = (exif->>'height')::int
WHERE (width IS NULL OR height IS NULL)
  AND jsonb_typeof(exif->'width') = 'number' AND jsonb_typeof(exif->'height') = 'number'
  AND (exif->>'width')::numeric > 0 AND (exif->>'height')::numeric > 0
  AND (exif->>'width')::numeric = trunc((exif->>'width')::numeric)
  AND (exif->>'height')::numeric = trunc((exif->>'height')::numeric);
