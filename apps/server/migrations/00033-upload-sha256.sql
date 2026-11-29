-- An upload's hash, kept once `complete` has read the whole file and before it takes it
-- in: when that's interrupted (a restart) after the photo was created, the next
-- `complete` finds the versions it made by it and answers them again.
ALTER TABLE uploads ADD COLUMN sha256 text;
