-- Instances that stay in step (roadmap 8.24, phase 2): each transfer also sends what
-- changed since the last one of the user's settings, and what was removed. `sync` says
-- which kinds a connection takes: `presets` (module presets and styles), `luts`, `tags`
-- (tags without photos, shortcuts, redirects) and `searches` (saved filters).
ALTER TABLE remote_instances
  ADD COLUMN sync text[] NOT NULL DEFAULT '{presets,luts,tags,searches}';

-- What was sent to a connection, by kind (`preset`, `lut`, `tag`, `redirect`, `search`)
-- and key (an id, a tag, a redirect's name): unchanged, it isn't sent again; gone here,
-- its removal is sent, with `home` (where a copy came from: `{ instance, id }`).
CREATE TABLE sent_settings (
  remote_id uuid NOT NULL REFERENCES remote_instances (id) ON DELETE CASCADE,
  kind text NOT NULL,
  key text NOT NULL,
  fingerprint text NOT NULL,
  home jsonb,
  PRIMARY KEY (remote_id, kind, key)
);

-- A saved search received from another instance remembers where it came from, as presets do.
ALTER TABLE filter_presets
  ADD COLUMN origin_instance uuid,
  ADD COLUMN origin_preset uuid;

-- A transfer has sent the settings (once, before its versions; not again when it resumes).
ALTER TABLE transfers ADD COLUMN settings_sent boolean NOT NULL DEFAULT false;
