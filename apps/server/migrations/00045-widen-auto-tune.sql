-- Filmic's auto-tune now widens the default range instead of fitting the scene's
-- (`filmic::AutoTune::Widen`). Versions still at their automatic first entry, untouched
-- (one entry, the current one), get their filmic marked for auto-tune again and are
-- re-rendered: the render worker resolves it and writes the entry back (`resolveEntry`),
-- as for a preset's auto-tune. Edited versions keep what they have, trashed ones too.
-- In the background (`render_background`): uploads and edits go first.
WITH marked AS (
  UPDATE history_entries h
  SET recipe = jsonb_set(h.recipe, '{modules}', (
    SELECT jsonb_agg(CASE WHEN m->>'kind' = 'filmic' THEN m || '{"autoTune": true}'::jsonb ELSE m END ORDER BY i)
    FROM jsonb_array_elements(h.recipe->'modules') WITH ORDINALITY AS t(m, i)
  ))
  FROM versions v
  WHERE h.version_id = v.id
    AND h.seq = 1
    AND v.history_end = 1
    AND v.trashed_at IS NULL
    AND h.label IN ('Defaults (auto)', 'Lens correction (auto)')
    AND NOT EXISTS (SELECT 1 FROM history_entries o WHERE o.version_id = v.id AND o.seq <> 1)
    -- A list of modules with a filmic instance (false for anything else, older recipes included).
    AND h.recipe @> '{"modules": [{"kind": "filmic"}]}'::jsonb
  RETURNING h.version_id
)
UPDATE versions SET render_status = 'pending', render_error = NULL, render_background = true
WHERE id IN (SELECT version_id FROM marked);
