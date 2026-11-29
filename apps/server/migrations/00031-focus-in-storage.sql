-- Focus maps (roadmap 8.9) move to the object store (`focus/<storage key>.json`): at
-- about 700 KB each, they had made the database 18 GB, and every render and zoom tile
-- read one. `focus_version` is the measure the stored map is from (NULL: none stored).
-- The maps stored here are moved by the server on start (`moveFocusMaps`), which then
-- reclaims the space; a later migration drops `focus_legacy`.
ALTER TABLE photos ADD COLUMN focus_version integer;
ALTER TABLE photos RENAME COLUMN focus TO focus_legacy;
