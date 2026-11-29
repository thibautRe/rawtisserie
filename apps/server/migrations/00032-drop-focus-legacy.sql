-- The focus maps 00031 left in the database have moved to the object store (or were
-- dropped as stale by FOCUS_VERSION 3); an instance that skipped the move just measures
-- them again. VACUUM FULL ran when they moved, so dropping the column frees nothing more.
ALTER TABLE photos DROP COLUMN focus_legacy;
