-- Roadmap 4.23: masks select a range of the photo's sky map (how likely each part is
-- sky), estimated once by a neural net like the depth map, and stored the same way
-- (`sky/<storage key>.rtsky`, `photos/maps.ts`); `sky_version` is the model it's from
-- (NULL: none stored). Derived data, local to this instance: it doesn't travel.
ALTER TABLE photos ADD COLUMN sky_version integer;
