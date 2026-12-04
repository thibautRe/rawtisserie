-- A RAW file imported to replace a JPEG (roadmap 8.20, `uploads.replaces`) waits for its
-- first render before it's merged. The upload is gone by then, so the version keeps what it
-- replaces until the merge is applied: a later `finish_import` still finds it.
ALTER TABLE versions ADD COLUMN merge_from uuid REFERENCES versions (id) ON DELETE SET NULL;
