-- Both early-round draws were released in the verified 2026 World Open archive.
UPDATE public.results_stages AS stage
SET rules = stage.rules || '{"draw_released":{"R1":true,"R2":true}}'::jsonb
FROM public.results_editions AS edition
WHERE stage.edition_id = edition.id AND stage.stage_key = 'bracket'
  AND edition.competition_key = 'worldopen' AND edition.edition_key = '2026';

-- The Round of 32 bracket draw shuffled the 16 direct qualifiers. These draw
-- positions restore their separately displayed field order (2026 Results O2:O17).
WITH draw_slots(match_key, side, field_order) AS (VALUES
  ('r32-10','a',1), ('r32-14','a',2), ('r32-5','b',3), ('r32-13','a',4),
  ('r32-7','b',5), ('r32-9','a',6), ('r32-8','a',7), ('r32-16','b',8),
  ('r32-4','a',9), ('r32-11','b',10), ('r32-12','b',11), ('r32-14','b',12),
  ('r32-15','b',13), ('r32-16','a',14), ('r32-6','a',15), ('r32-5','a',16)
)
UPDATE public.results_stage_entries AS entry
SET details = entry.details || jsonb_build_object('field_order', draw.field_order)
FROM draw_slots AS draw
JOIN public.results_matches AS match ON match.match_key = draw.match_key AND match.round_code = 'R32'
JOIN public.results_stages AS stage ON stage.id = match.stage_id AND stage.stage_key = 'bracket'
JOIN public.results_editions AS edition ON edition.id = stage.edition_id
WHERE edition.competition_key = 'worldopen' AND edition.edition_key = '2026'
  AND entry.stage_id = stage.id AND entry.details->>'enters_at' = 'R32'
  AND entry.entrant_id = CASE draw.side WHEN 'a' THEN match.a_entrant_id ELSE match.b_entrant_id END;
