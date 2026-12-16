-- Colour calibration's log mixing now pivots on the grey of the scene (the white the
-- adaptation lands on), not on the input's equal channels, which a light far from D65
-- turned into a colour: such mixes tinted greys. Versions whose current entry log-mixes
-- after an adaptation from another light render differently, so they are rendered
-- again, in the background (`render_background`). Trashed ones too, for a restore.
UPDATE versions v SET render_status = 'pending', render_error = NULL, render_background = true
FROM history_entries h
WHERE h.version_id = v.id
  AND h.seq = v.history_end
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.recipe->'modules') = 'array' THEN h.recipe->'modules' ELSE '[]'::jsonb END) m
    WHERE m->>'kind' = 'colorCalibration'
      AND coalesce(m->>'enabled', 'true') <> 'false'
      AND coalesce((m->'params'->>'logMix')::float, 0) > 0
      AND coalesce((m->'params'->>'mixerStrength')::float, 1) <> 0
      AND coalesce(m->'params'->>'adaptation', 'cat16') <> 'none'
      AND coalesce(m->'params'->>'illuminant', '') <> 'pipeline'
      AND (coalesce(m->'params'->'red', '[1,0,0]') <> '[1,0,0]'::jsonb
        OR coalesce(m->'params'->'green', '[0,1,0]') <> '[0,1,0]'::jsonb
        OR coalesce(m->'params'->'blue', '[0,0,1]') <> '[0,0,1]'::jsonb)
  );
