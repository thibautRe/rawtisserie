-- Instances that stay in step (roadmap 8.24, phase 1): what two instances last agreed on
-- for a version, so one sent again merges rather than replaces. A copy keeps what it was
-- last sent, or last sent back (`origin_patch`: culling, metadata, corrections and the
-- collection's path, as `SentVersion` carries them); compared with the copy as it is, a
-- field changed here since keeps its value here. A version sent elsewhere keeps the same
-- per instance (`sent_versions.patch`), and its revision then (`revision`), for when a
-- copy comes back.
ALTER TABLE versions ADD COLUMN origin_patch jsonb;
ALTER TABLE sent_versions ADD COLUMN patch jsonb;
ALTER TABLE sent_versions ADD COLUMN revision integer;
