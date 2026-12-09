-- Renders queued by a migration (a look change re-rendering the library) wait behind
-- everything else: uploads and edits first, then these, most recent captures first.
-- Cleared once rendered.
ALTER TABLE versions ADD COLUMN render_background boolean NOT NULL DEFAULT false;
