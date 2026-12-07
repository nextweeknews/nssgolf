-- Compare the participants in saved results across a complete editor operation.
-- In particular a multi-game save can temporarily change the winner while its
-- individual games are being replaced.
CREATE FUNCTION private.results_scored_bracket_pairings(p_edition_id bigint)
RETURNS TABLE (match_id bigint, pairing jsonb)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT m.id, jsonb_build_array(
    jsonb_build_array(b.a_entrant_id, b.a_team_id, b.a_is_bye, b.a_pending_match_id, b.a_pending_outcome),
    jsonb_build_array(b.b_entrant_id, b.b_team_id, b.b_is_bye, b.b_pending_match_id, b.b_pending_outcome))
  FROM public.results_bracket_state(p_edition_id) b
  JOIN public.results_matches m ON m.id = b.match_id
  WHERE (m.a_from_match_id IS NOT NULL OR m.b_from_match_id IS NOT NULL)
    AND (m.outcome <> 'normal' OR num_nonnulls(m.score_a, m.score_b, m.score_a_text, m.score_b_text, m.winner_override) > 0
      OR EXISTS (SELECT 1 FROM public.results_match_games g WHERE g.match_id = m.id))
$$;

CREATE FUNCTION private.results_lock_bracket_pairings(p_edition_id bigint, p_match_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  pairings jsonb;
BEGIN
  PERFORM private.require_admin_actor();
  IF p_edition_id IS NULL THEN RETURN NULL; END IF;
  -- Serialize final saves with feeder corrections before either reads its
  -- baseline, including when the final did not yet have a score.
  PERFORM 1 FROM public.results_editions WHERE id = p_edition_id FOR NO KEY UPDATE;
  IF NOT EXISTS (SELECT 1 FROM public.results_matches m WHERE m.edition_id = p_edition_id
    AND (m.a_from_match_id IS NOT NULL OR m.b_from_match_id IS NOT NULL)
    AND (p_match_id IS NULL OR p_match_id IN (m.a_from_match_id, m.b_from_match_id))) THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_object_agg(match_id, pairing) INTO pairings
  FROM private.results_scored_bracket_pairings(p_edition_id);
  RETURN pairings;
END;
$$;

CREATE FUNCTION private.results_check_scored_bracket_pairings(p_edition_id bigint, p_before jsonb)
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
      USING ERRCODE = '55000';
  END IF;
END;
$$;

-- Keep the existing validation, optimistic versions and audit/undo routines.
-- The public signatures are unchanged. The original implementations are now
-- private and only the guarded entry points are executable by API clients.

ALTER FUNCTION public.results_admin_set_match_result(bigint, bigint, text, integer, integer, text, text, text, text) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.results_admin_set_match_result(bigint, bigint, text, integer, integer, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.results_admin_set_match_result(
  p_match_id bigint,
  p_expected_version bigint,
  p_outcome text,
  p_score_a integer DEFAULT NULL,
  p_score_b integer DEFAULT NULL,
  p_score_a_text text DEFAULT NULL,
  p_score_b_text text DEFAULT NULL,
  p_forfeit_side text DEFAULT NULL,
  p_winner_override text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  edition bigint;
  before_pairings jsonb;
  saved jsonb;
BEGIN
  SELECT edition_id INTO edition FROM public.results_matches WHERE id = p_match_id;
  before_pairings := private.results_lock_bracket_pairings(edition, p_match_id);
  saved := private.results_admin_set_match_result(p_match_id, p_expected_version, p_outcome, p_score_a, p_score_b, p_score_a_text, p_score_b_text, p_forfeit_side, p_winner_override);
  PERFORM private.results_check_scored_bracket_pairings(edition, before_pairings);
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_set_match_result(bigint, bigint, text, integer, integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_set_match_result(bigint, bigint, text, integer, integer, text, text, text, text) TO authenticated;

ALTER FUNCTION public.results_admin_set_match_games(bigint, bigint, jsonb) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.results_admin_set_match_games(bigint, bigint, jsonb) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.results_admin_set_match_games(
  p_match_id bigint,
  p_expected_version bigint,
  p_games jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  edition bigint;
  before_pairings jsonb;
  saved jsonb;
BEGIN
  SELECT edition_id INTO edition FROM public.results_matches WHERE id = p_match_id;
  before_pairings := private.results_lock_bracket_pairings(edition, p_match_id);
  saved := private.results_admin_set_match_games(p_match_id, p_expected_version, p_games);
  PERFORM private.results_check_scored_bracket_pairings(edition, before_pairings);
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_set_match_games(bigint, bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_set_match_games(bigint, bigint, jsonb) TO authenticated;

ALTER FUNCTION public.results_admin_set_entry_withdrawn(bigint, bigint, boolean) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.results_admin_set_entry_withdrawn(bigint, bigint, boolean) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.results_admin_set_entry_withdrawn(
  p_stage_entry_id bigint,
  p_expected_version bigint,
  p_withdrawn boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  edition bigint;
  before_pairings jsonb;
  saved jsonb;
BEGIN
  SELECT edition_id INTO edition FROM public.results_stage_entries WHERE id = p_stage_entry_id;
  before_pairings := private.results_lock_bracket_pairings(edition);
  saved := private.results_admin_set_entry_withdrawn(p_stage_entry_id, p_expected_version, p_withdrawn);
  PERFORM private.results_check_scored_bracket_pairings(edition, before_pairings);
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_set_entry_withdrawn(bigint, bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_set_entry_withdrawn(bigint, bigint, boolean) TO authenticated;

ALTER FUNCTION public.results_admin_undo(uuid) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.results_admin_undo(uuid) FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.results_admin_undo(p_action_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  edition bigint;
  before_pairings jsonb;
  saved jsonb;
BEGIN
  SELECT edition_id INTO edition FROM private.results_admin_action_logs
  WHERE id = p_action_id AND action_type IN ('match_result','match_games','entry_withdrawal');
  before_pairings := private.results_lock_bracket_pairings(edition);
  saved := private.results_admin_undo(p_action_id);
  PERFORM private.results_check_scored_bracket_pairings(edition, before_pairings);
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_undo(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_undo(uuid) TO authenticated;
REVOKE ALL ON FUNCTION private.results_scored_bracket_pairings(bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.results_lock_bracket_pairings(bigint, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.results_check_scored_bracket_pairings(bigint, jsonb) FROM PUBLIC, anon, authenticated, service_role;
