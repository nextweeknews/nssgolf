-- PostgREST passes a PT422 validation message to the editor. A 55000 error
-- becomes a 500 response and the API gateway hides the named result.
CREATE OR REPLACE FUNCTION private.results_check_scored_bracket_pairings(p_edition_id bigint, p_before jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  blocked text;
BEGIN
  IF p_before IS NULL THEN RETURN; END IF;
  WITH RECURSIVE changed AS MATERIALIZED (
    SELECT b.match_id, p_before -> b.match_id::text AS previous
    FROM private.results_scored_bracket_pairings(p_edition_id) b
    WHERE p_before ? b.match_id::text AND p_before -> b.match_id::text <> b.pairing
  ), ancestors(id) AS (
    -- Clearing a scored semifinal can itself require clearing a later result.
    -- Among changed matches, name one with no changed match downstream.
    SELECT feeder.id FROM changed c JOIN public.results_matches m ON m.id = c.match_id
    CROSS JOIN LATERAL (VALUES (m.a_from_match_id), (m.b_from_match_id)) feeder(id) WHERE feeder.id IS NOT NULL
    UNION
    SELECT feeder.id FROM ancestors a JOIN public.results_matches m ON m.id = a.id
    CROSS JOIN LATERAL (VALUES (m.a_from_match_id), (m.b_from_match_id)) feeder(id) WHERE feeder.id IS NOT NULL
  )
  SELECT concat_ws(' · ', s.label, nullif(m.round_code,''), m.match_key,
    coalesce(a.display_name, ta.name, 'TBD') || ' v ' || coalesce(b.display_name, tb.name, 'TBD'))
  INTO blocked
  FROM changed c JOIN public.results_matches m ON m.id = c.match_id
  JOIN public.results_stages s ON s.id = m.stage_id
  LEFT JOIN public.results_entrants a ON a.id = (c.previous #>> '{0,0}')::bigint
  LEFT JOIN public.results_teams ta ON ta.id = (c.previous #>> '{0,1}')::bigint
  LEFT JOIN public.results_entrants b ON b.id = (c.previous #>> '{1,0}')::bigint
  LEFT JOIN public.results_teams tb ON tb.id = (c.previous #>> '{1,1}')::bigint
  WHERE NOT EXISTS (SELECT 1 FROM ancestors WHERE id = c.match_id)
  ORDER BY s.sort_order DESC, m.sort_order DESC, m.id DESC LIMIT 1;

  IF blocked IS NOT NULL THEN
    RAISE EXCEPTION 'Clear the saved result for % first. Set its outcome to Normal, clear all scores, games and the winner override, then save it before changing the earlier match.', blocked
      USING ERRCODE = 'PT422';
  END IF;
END;
$$;
