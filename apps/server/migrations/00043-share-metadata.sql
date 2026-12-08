-- A share may show its photos' curation and filing (roadmap 8.18): tags, rating, flag,
-- colour label and collection. Without it, its audience sees none of them, and can't
-- filter, search or sort by them (`Scope.hideMetadata`).
ALTER TABLE shares ADD COLUMN show_metadata boolean NOT NULL DEFAULT false;
-- Shares made before showed it: they keep doing so.
UPDATE shares SET show_metadata = true;
