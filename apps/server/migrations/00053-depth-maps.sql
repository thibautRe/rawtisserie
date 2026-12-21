-- Roadmap 4.23: masks select a range of the photo's depth. Each photo's depth map is a
-- file in the object store (`depth/<storage key>.rtdepth`, `photos/depth.ts`), estimated
-- once by a neural net; `depth_version` is the model it's from (NULL: none stored).
-- Derived data, local to this instance like focus maps: it doesn't travel.
ALTER TABLE photos ADD COLUMN depth_version integer;
