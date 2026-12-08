-- Delete a Pro League stage or season from the Results Editor, keeping its data.
--
--   results_admin_delete_stage   one stage of a season with more than one;
--                                later numbered stages move up a number
--   results_admin_delete_season  a season with one stage left
--
-- Nothing is removed: a deleted stage or season is marked deleted_at and
-- gets a key of its own ('deleted-<id>'), which frees its number for a new
-- stage or season. The public results, player pages and the editor no longer
-- list it. Undoing the deletion in the action logs restores it, with its key,
-- name and numbers, while nothing has taken them since.
--
-- Both ask for the word DELETE, which the editor has the admin type.
--
-- published_tournament_editions lists a competition's published seasons that
-- are not deleted, so the public Pro League page lists only those.

ALTER TABLE public.results_editions ADD COLUMN deleted_at timestamp with time zone;
ALTER TABLE public.results_stages ADD COLUMN deleted_at timestamp with time zone;

ALTER TABLE private.results_admin_action_logs
  DROP CONSTRAINT results_admin_action_logs_action_type_check,
  ADD CONSTRAINT results_admin_action_logs_action_type_check
    CHECK (action_type IN (
      'match_result', 'match_games', 'stroke_rounds', 'entry_withdrawal', 'entry_standings',
      'stage_entry_added', 'edition_status', 'edition_completion', 'undo', 'entry_team',
      'player_alias', 'team_details', 'entry_captain', 'edition_added', 'stage_added',
      'team_added', 'team_removed', 'teams_imported', 'championship_winner',
      'stage_deleted', 'edition_deleted'
    ));

-- ---------------------------------------------------------------------------
-- Delete stage, delete season
-- ---------------------------------------------------------------------------

-- One stage of a Pro League season that has another. Its key becomes
-- 'deleted-<id>'; each later numbered stage moves up one (Stage 3 becomes
-- Stage 2), in order, so no two stages share a key. One logged action.
CREATE FUNCTION public.results_admin_delete_stage(p_stage_id bigint, p_confirmation text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  later public.results_stages%ROWTYPE;
  saved public.results_stages%ROWTYPE;
  stage_number integer;
  later_number integer;
  renamed text[] := ARRAY[]::text[];
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL THEN
    RAISE EXCEPTION 'Stage is required.' USING ERRCODE = '22023';
  END IF;
  IF p_confirmation IS DISTINCT FROM 'DELETE' THEN
    RAISE EXCEPTION 'Type DELETE to delete the stage.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown stage.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  IF edition.competition_key <> 'proleague' OR edition.edition_key !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'Stages are deleted from Pro League seasons only.' USING ERRCODE = '22023';
  END IF;
  -- The same lock as Add stage, so numbers never cross.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-stage:' || edition.id, 0));

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id FOR UPDATE;
  IF (SELECT count(*) FROM public.results_stages AS other
      WHERE other.edition_id = edition.id AND other.deleted_at IS NULL) < 2 THEN
    RAISE EXCEPTION '% has one stage. Delete the season instead.', edition.label USING ERRCODE = '55000';
  END IF;

  UPDATE public.results_stages
  SET stage_key = 'deleted-' || stage.id, deleted_at = statement_timestamp()
  WHERE id = stage.id
  RETURNING * INTO saved;
  changes := changes || private.results_change('results_stages', saved.id, to_jsonb(stage), to_jsonb(saved));

  stage_number := substring(stage.stage_key FROM '^stage-([0-9]+)$')::integer;
  IF stage_number IS NOT NULL THEN
    FOR later IN
      SELECT * FROM public.results_stages AS other
      WHERE other.edition_id = edition.id AND other.deleted_at IS NULL
        AND other.stage_key ~ '^stage-[0-9]+$'
        AND substring(other.stage_key FROM '^stage-([0-9]+)$')::integer > stage_number
      ORDER BY substring(other.stage_key FROM '^stage-([0-9]+)$')::integer
      FOR UPDATE
    LOOP
      later_number := substring(later.stage_key FROM '^stage-([0-9]+)$')::integer;
      UPDATE public.results_stages
      SET stage_key = 'stage-' || (later_number - 1),
          label = CASE WHEN later.label = 'Stage ' || later_number THEN 'Stage ' || (later_number - 1) ELSE later.label END
      WHERE id = later.id
      RETURNING * INTO saved;
      changes := changes || private.results_change('results_stages', saved.id, to_jsonb(later), to_jsonb(saved));
      renamed := array_append(renamed, later.label || ' is now ' || saved.label);
    END LOOP;
  END IF;

  action_id := private.results_admin_log(
    'stage_deleted', edition,
    edition.label || ' · ' || stage.label || ' deleted'
      || CASE WHEN cardinality(renamed) > 0 THEN '; ' || array_to_string(renamed, ', ') ELSE '' END,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );
  RETURN jsonb_build_object('action_id', action_id, 'stage_id', stage.id, 'renumbered', cardinality(renamed));
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Another admin changed this season at the same moment. Reload to see it.' USING ERRCODE = 'PT409';
END;
$$;

-- A Pro League season with one stage left. Its key becomes 'deleted-<id>',
-- so Add season can number a new season in its place. One logged action.
CREATE FUNCTION public.results_admin_delete_season(p_edition_id bigint, p_confirmation text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  saved public.results_editions%ROWTYPE;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_edition_id IS NULL THEN
    RAISE EXCEPTION 'Season is required.' USING ERRCODE = '22023';
  END IF;
  IF p_confirmation IS DISTINCT FROM 'DELETE' THEN
    RAISE EXCEPTION 'Type DELETE to delete the season.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(p_edition_id);
  IF edition.competition_key <> 'proleague' OR edition.edition_key !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'Only Pro League seasons are deleted here.' USING ERRCODE = '22023';
  END IF;
  -- The same locks as Add season and Add stage.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-season:' || edition.competition_key, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-stage:' || edition.id, 0));

  SELECT * INTO edition FROM public.results_editions WHERE id = p_edition_id FOR UPDATE;
  IF (SELECT count(*) FROM public.results_stages AS other
      WHERE other.edition_id = edition.id AND other.deleted_at IS NULL) > 1 THEN
    RAISE EXCEPTION '% has more than one stage. Delete its stages first.', edition.label USING ERRCODE = '55000';
  END IF;

  UPDATE public.results_editions
  SET edition_key = 'deleted-' || edition.id, deleted_at = statement_timestamp()
  WHERE id = edition.id
  RETURNING * INTO saved;

  action_id := private.results_admin_log(
    'edition_deleted', edition, edition.label || ' deleted',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_editions', saved.id, to_jsonb(edition), to_jsonb(saved))
  );
  RETURN jsonb_build_object('action_id', action_id, 'edition_id', edition.id);
END;
$$;

-- ---------------------------------------------------------------------------
-- Readers: a deleted stage or season is not listed
-- ---------------------------------------------------------------------------

-- The public results of one season.
CREATE OR REPLACE FUNCTION private.published_tournament_results(p_competition text, p_edition text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ed public.results_editions%ROWTYPE;
BEGIN
  SELECT * INTO ed FROM public.results_editions
  WHERE competition_key = p_competition AND edition_key = p_edition
    AND status = 'published' AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
      'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
      'settings', jsonb_strip_nulls(jsonb_build_object(
        'bracket_locked', ed.settings->>'bracket_locked',
        'championship', CASE WHEN ed.competition_key = 'proleague' THEN jsonb_build_object(
          'champion', ed.settings->'championship'->>'champion',
          'qualified', ARRAY(SELECT jsonb_build_object('slot', v->>'slot', 'team', v->>'team')
            FROM jsonb_array_elements(ed.settings->'championship'->'qualified') v),
          -- The semifinal winners the results editor ticked, by team name.
          'finalists', CASE WHEN jsonb_typeof(ed.settings->'championship'->'finalists') = 'array'
            THEN ARRAY(SELECT jsonb_array_elements_text(ed.settings->'championship'->'finalists')) END
        ) END
      ))
    ),
    'stages', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_key, r.label, r.format, r.sort_order,
          jsonb_strip_nulls(jsonb_build_object('first_to',
            (SELECT jsonb_object_agg(k,v) FROM jsonb_each(r.rules->'first_to') item(k,v)
             WHERE k IN ('R1','R2','R32','R16','QF','SF','F') AND jsonb_typeof(v) = 'number'),
            'draw_released', CASE WHEN ed.competition_key = 'worldopen' THEN jsonb_strip_nulls(jsonb_build_object(
              'R1', r.rules->'draw_released'->'R1', 'R2', r.rules->'draw_released'->'R2')) END,
            'record_format', r.rules->>'record_format')) AS rules
        FROM public.results_stages r
        WHERE r.edition_id = ed.id AND r.deleted_at IS NULL
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'teams', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.team_key, r.name, r.sort_order, brand.color_bg, brand.color_fg, brand.logo_path
        FROM public.results_teams r
        LEFT JOIN public.results_team_brands brand
          ON brand.competition_key = ed.competition_key AND brand.team_name = r.name
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'entrants', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.name_key, r.display_name, r.discord_user_id, r.team_id, r.seed, r.sort_order,
          (ed.competition_key = 'superleague' AND r.details ? 'signup') AS has_qualifier_signup,
          jsonb_strip_nulls(jsonb_build_object(
            'qualification', CASE WHEN ed.competition_key = 'masters' THEN r.details->>'qualification' END,
            'qualification_order', CASE WHEN ed.competition_key = 'masters' THEN r.details->'qualification_order' END,
            'qualification_list_name', CASE WHEN ed.competition_key = 'masters' THEN r.details->>'qualification_list_name' END,
            'signup', CASE WHEN ed.competition_key = 'lightningcup' AND r.details ? 'signup'
              THEN jsonb_build_object('nine_hole_best', r.details->'signup'->>'nine_hole_best',
                'eighteen_hole_best', r.details->'signup'->>'eighteen_hole_best',
                'best_rating', r.details->'signup'->>'best_rating', 'peak_rank', r.details->'signup'->>'peak_rank') END
          )) AS details
        FROM public.results_entrants r
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'stage_entries', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_id, r.entry_key, r.entrant_id, r.team_id, r.from_match_id, r.from_outcome, r.group_key, r.seed, r.slot, r.display_name, r.withdrawn, r.typed_points, r.typed_diff, r.typed_record, r.is_captain,
          jsonb_strip_nulls(jsonb_build_object(
            'qualification', r.details->>'qualification', 'enters_at', r.details->>'enters_at',
            'field_order', r.details->'field_order',
            'points_text', r.details->>'points_text', 'diff_text', r.details->>'diff_text',
            'level_notes', (SELECT jsonb_object_agg(k,v) FROM jsonb_each_text(r.details->'level_notes') item(k,v)
              WHERE k IN ('level-1','level-2','level-3','level-4') AND lower(v) IN ('dq','forfeit'))
          )) AS details
        FROM public.results_stage_entries r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.slot NULLS LAST, r.id
      ) row_data
    ),
    'matches', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_id, r.match_key, r.sort_order, r.match_number, r.round_code, r.group_key, r.week, r.a_entrant_id, r.a_team_id, r.a_from_match_id, r.a_from_outcome, r.a_is_bye, r.b_entrant_id, r.b_team_id, r.b_from_match_id, r.b_from_outcome, r.b_is_bye, r.score_a, r.score_b, r.score_a_text, r.score_b_text, r.outcome, r.forfeit_side, r.winner_override,
          jsonb_strip_nulls(jsonb_build_object('a_seed',r.details->'a_seed','b_seed',r.details->'b_seed',
            'a_label',r.details->>'a_label','b_label',r.details->>'b_label')) AS details
        FROM public.results_matches r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.sort_order, r.id
      ) row_data
    ),
    'match_games', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.kind, r.game_number, r.score_a, r.score_b, r.score_a_text, r.score_b_text
        FROM public.results_match_games r JOIN public.results_matches m ON m.id = r.match_id
        WHERE m.edition_id = ed.id AND m.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.match_id, r.kind, r.game_number
      ) row_data
    ),
    'stage_rounds', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_id, r.round_key, r.round_group, r.round_order, r.label
        FROM public.results_stage_rounds r JOIN public.results_stages s ON s.id = r.stage_id
        WHERE s.edition_id = ed.id AND s.deleted_at IS NULL
        ORDER BY r.stage_id, r.round_order
      ) row_data
    ),
    'stroke_rounds', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_id, r.entrant_id, r.round_key, r.score
        FROM public.results_stroke_rounds r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.entrant_id, r.round_key
      ) row_data
    ),
    'stroke_player_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.rounds_played, r.counting_scores, r.total, r.total_rank, r.list_position, r.team_total
        FROM public.results_stroke_player_totals r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.list_position
      ) row_data
    ),
    'stroke_player_group_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.round_group, r.group_order, r.rounds_played, r.group_total, r.group_rank, r.list_position
        FROM public.results_stroke_player_group_totals r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.group_order, r.list_position
      ) row_data
    ),
    'stroke_team_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.players, r.counted_rounds, r.total, r.total_rank, r.list_position
        FROM public.results_stroke_team_totals r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.list_position
      ) row_data
    ),
    'stroke_team_group_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.round_group, r.group_order, r.group_total
        FROM public.results_stroke_team_group_totals r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.group_order, r.stage_entry_id
      ) row_data
    ),
    'match_game_results', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.is_pending, r.is_void, r.games_won_a, r.games_won_b, r.diff_a, r.diff_b, r.result_a, r.result_b
        FROM public.results_match_game_results r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.sort_order, r.match_id
      ) row_data
    ),
    'round_robin_standings', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.group_key, r.slot, r.withdrawn, r.matches_played, r.match_wins, r.match_losses, r.games_won, r.games_lost, r.diff
        FROM public.results_round_robin_standings r
        WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.slot, r.stage_entry_id
      ) row_data
    ),
    'entrant_seed_points', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.entrant_id, r.seed_points, r.calculated_seed
        FROM public.results_entrant_seed_points r
        WHERE r.edition_id = ed.id
        ORDER BY r.calculated_seed, r.entrant_id
      ) row_data
    ),
    'bracket_state', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.sort_order, r.a_entrant_id, r.a_team_id, r.a_is_bye, r.a_pending_match_id, r.a_pending_outcome, r.b_entrant_id, r.b_team_id, r.b_is_bye, r.b_pending_match_id, r.b_pending_outcome, r.status, r.winner_side, r.winner_entrant_id, r.winner_team_id, r.winner_is_bye, r.loser_entrant_id, r.loser_team_id, r.loser_is_bye, r.display_number
        FROM public.results_bracket_state(ed.id) r
        WHERE r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.sort_order, r.match_id
      ) row_data
    ),
    'stage_placements', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entry_key, r.group_key, r.slot, r.from_match_id, r.from_outcome, r.entrant_id, r.team_id, r.is_bye
        FROM public.results_stage_placements(ed.id) r
        WHERE r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
        ORDER BY r.stage_id, r.slot, r.stage_entry_id
      ) row_data
    )
  );
END;
$function$;

-- A player's results, for their profile.
CREATE OR REPLACE FUNCTION private.published_player_results(p_discord_user_id text, p_proleague_names text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  discord_id text := NULLIF(btrim(p_discord_user_id), '');
  name_keys text[];
  ed record;
  player_team_ids bigint[];
  team_ids bigint[];
  entrant_ids bigint[];
  match_ids bigint[];
  stroke_stage_ids bigint[];
  phase_stage_ids bigint[];
  states jsonb;
  result jsonb := '[]'::jsonb;
BEGIN
  IF discord_id IS NOT NULL AND discord_id !~ '^[0-9]{5,25}$' THEN
    RAISE EXCEPTION 'A Discord user ID is 5 to 25 digits.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_proleague_names) > 20
    OR EXISTS (SELECT 1 FROM unnest(p_proleague_names) AS name WHERE length(name) > 100) THEN
    RAISE EXCEPTION 'At most 20 Pro League names of up to 100 characters.' USING ERRCODE = '22023';
  END IF;

  -- The profile's own name rule: lower case, letters and digits only.
  name_keys := ARRAY(
    SELECT DISTINCT regexp_replace(lower(name), '[^a-z0-9]+', '', 'g')
    FROM unnest(COALESCE(p_proleague_names, '{}'::text[])) AS name
  );
  name_keys := array_remove(name_keys, '');
  IF discord_id IS NULL AND cardinality(name_keys) = 0 THEN
    RETURN result;
  END IF;

  FOR ed IN
    SELECT edition.*, competition.sort_order AS competition_order,
      array_agg(entrant.id ORDER BY entrant.id) AS player_ids
    FROM public.results_entrants AS entrant
    JOIN public.results_editions AS edition
      ON edition.id = entrant.edition_id AND edition.status = 'published' AND edition.deleted_at IS NULL
    JOIN public.results_competitions AS competition
      ON competition.competition_key = edition.competition_key
    WHERE entrant.discord_user_id = discord_id
      OR (cardinality(name_keys) > 0 AND edition.competition_key = 'proleague'
        AND entrant.discord_user_id IS NULL
        AND (regexp_replace(lower(entrant.display_name), '[^a-z0-9]+', '', 'g') = ANY (name_keys)
          OR EXISTS (
            SELECT 1 FROM public.results_stage_entries AS spelling
            WHERE spelling.entrant_id = entrant.id
              AND regexp_replace(lower(spelling.display_name), '[^a-z0-9]+', '', 'g') = ANY (name_keys))))
    GROUP BY edition.id, competition.sort_order
    ORDER BY competition.sort_order, edition.competition_key, edition.ordinal, edition.edition_key
  LOOP
    -- The player's teams: the edition team on the entrant (World Cup) and the
    -- team of each stage entry (Pro League rosters change between stages).
    player_team_ids := ARRAY(
      SELECT entrant.team_id FROM public.results_entrants AS entrant
      WHERE entrant.id = ANY (ed.player_ids) AND entrant.team_id IS NOT NULL
      UNION
      SELECT entry.team_id FROM public.results_stage_entries AS entry
      WHERE entry.edition_id = ed.id AND entry.entrant_id = ANY (ed.player_ids) AND entry.team_id IS NOT NULL
    );

    -- Bracket sides are resolved through feeder links, so a player's later
    -- matches are found in the resolved state, not in the match rows.
    states := '[]'::jsonb;
    match_ids := '{}';
    IF EXISTS (SELECT 1 FROM public.results_matches AS match WHERE match.edition_id = ed.id) THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(row_data) ORDER BY row_data.stage_id, row_data.sort_order, row_data.match_id), '[]'::jsonb),
        COALESCE(array_agg(row_data.match_id), '{}')
      INTO states, match_ids
      FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.sort_order, r.a_entrant_id, r.a_team_id, r.a_is_bye, r.a_pending_match_id, r.a_pending_outcome, r.b_entrant_id, r.b_team_id, r.b_is_bye, r.b_pending_match_id, r.b_pending_outcome, r.status, r.winner_side, r.winner_entrant_id, r.winner_team_id, r.winner_is_bye, r.loser_entrant_id, r.loser_team_id, r.loser_is_bye, r.display_number
        FROM public.results_bracket_state(ed.id) AS r
        WHERE r.a_entrant_id = ANY (ed.player_ids) OR r.b_entrant_id = ANY (ed.player_ids)
          OR r.a_team_id = ANY (player_team_ids) OR r.b_team_id = ANY (player_team_ids)
      ) AS row_data;
    END IF;

    -- Opponents and team-mates are named on the profile.
    entrant_ids := ARRAY(
      SELECT unnest(ed.player_ids)
      UNION
      SELECT side.id FROM jsonb_array_elements(states) AS state,
        LATERAL (VALUES ((state->>'a_entrant_id')::bigint), ((state->>'b_entrant_id')::bigint)) AS side(id)
      WHERE side.id IS NOT NULL
      UNION
      SELECT entrant.id FROM public.results_entrants AS entrant
      WHERE entrant.edition_id = ed.id AND entrant.team_id = ANY (player_team_ids)
    );
    team_ids := ARRAY(
      SELECT unnest(player_team_ids)
      UNION
      SELECT side.id FROM jsonb_array_elements(states) AS state,
        LATERAL (VALUES ((state->>'a_team_id')::bigint), ((state->>'b_team_id')::bigint)) AS side(id)
      WHERE side.id IS NOT NULL
    );
    stroke_stage_ids := ARRAY(
      SELECT DISTINCT entry.stage_id FROM public.results_stage_entries AS entry
      JOIN public.results_stages AS stage ON stage.id = entry.stage_id AND stage.format = 'stroke' AND stage.deleted_at IS NULL
      WHERE entry.edition_id = ed.id AND entry.entrant_id = ANY (ed.player_ids)
    );
    -- A stage with no overall total (the Pro League Championship) is scored
    -- by phase, so its phase totals are its result. Other stages' weekly and
    -- level totals are not part of a player's history.
    phase_stage_ids := ARRAY(
      SELECT stage.id FROM public.results_stages AS stage
      WHERE stage.id = ANY (stroke_stage_ids) AND stage.rules->>'total_scoring' = 'none'
    );

    result := result || jsonb_build_array(jsonb_build_object(
      'edition', jsonb_build_object(
        'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
        'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
        'settings', jsonb_strip_nulls(jsonb_build_object(
          'bracket_locked', ed.settings->>'bracket_locked',
          'championship', CASE WHEN ed.competition_key = 'proleague' THEN jsonb_build_object(
            'champion', ed.settings->'championship'->>'champion',
            'qualified', ARRAY(SELECT jsonb_build_object('slot', v->>'slot', 'team', v->>'team')
              FROM jsonb_array_elements(ed.settings->'championship'->'qualified') v)
          ) END
        ))
      ),
      'player_entrant_ids', to_jsonb(ed.player_ids),
      'stages', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.stage_key, r.label, r.format, r.sort_order,
            jsonb_strip_nulls(jsonb_build_object('first_to',
              (SELECT jsonb_object_agg(k,v) FROM jsonb_each(r.rules->'first_to') item(k,v)
               WHERE k IN ('R1','R2','R32','R16','QF','SF','F') AND jsonb_typeof(v) = 'number'),
              'draw_released', CASE WHEN ed.competition_key = 'worldopen' THEN jsonb_strip_nulls(jsonb_build_object(
                'R1', r.rules->'draw_released'->'R1', 'R2', r.rules->'draw_released'->'R2')) END,
              'record_format', r.rules->>'record_format')) AS rules
          FROM public.results_stages r
          WHERE r.edition_id = ed.id AND r.deleted_at IS NULL
          ORDER BY r.sort_order, r.id
        ) row_data
      ),
      'teams', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.team_key, r.name, r.sort_order
          FROM public.results_teams r
          WHERE r.edition_id = ed.id AND r.id = ANY (team_ids)
          ORDER BY r.sort_order, r.id
        ) row_data
      ),
      'entrants', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.name_key, r.display_name, r.discord_user_id, r.team_id, r.seed, r.sort_order
          FROM public.results_entrants r
          WHERE r.edition_id = ed.id AND r.id = ANY (entrant_ids)
          ORDER BY r.sort_order, r.id
        ) row_data
      ),
      -- The player's own entries, their teams' entries (team totals, group
      -- standings) and each opponent's entry in the stage of a match shown.
      'stage_entries', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.stage_id, r.entry_key, r.entrant_id, r.team_id, r.from_match_id, r.from_outcome, r.group_key, r.seed, r.slot, r.display_name, r.withdrawn, r.typed_points, r.typed_diff, r.typed_record,
            jsonb_strip_nulls(jsonb_build_object(
              'qualification', r.details->>'qualification', 'enters_at', r.details->>'enters_at',
              'field_order', r.details->'field_order',
              'points_text', r.details->>'points_text', 'diff_text', r.details->>'diff_text',
              'level_notes', (SELECT jsonb_object_agg(k,v) FROM jsonb_each_text(r.details->'level_notes') item(k,v)
                WHERE k IN ('level-1','level-2','level-3','level-4') AND lower(v) IN ('dq','forfeit'))
            )) AS details
          FROM public.results_stage_entries r
          WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL) AND (
            r.entrant_id = ANY (ed.player_ids)
            OR (r.entrant_id IS NULL AND r.team_id = ANY (player_team_ids))
            OR (r.entrant_id = ANY (entrant_ids) AND r.stage_id IN (
              SELECT (state->>'stage_id')::bigint FROM jsonb_array_elements(states) AS state)))
          ORDER BY r.stage_id, r.slot NULLS LAST, r.id
        ) row_data
      ),
      'matches', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.stage_id, r.match_key, r.sort_order, r.match_number, r.round_code, r.group_key, r.week, r.a_entrant_id, r.a_team_id, r.a_from_match_id, r.a_from_outcome, r.a_is_bye, r.b_entrant_id, r.b_team_id, r.b_from_match_id, r.b_from_outcome, r.b_is_bye, r.score_a, r.score_b, r.score_a_text, r.score_b_text, r.outcome, r.forfeit_side, r.winner_override,
            jsonb_strip_nulls(jsonb_build_object('a_seed',r.details->'a_seed','b_seed',r.details->'b_seed',
              'a_label',r.details->>'a_label','b_label',r.details->>'b_label')) AS details
          FROM public.results_matches r
          WHERE r.edition_id = ed.id AND r.id = ANY (match_ids)
          ORDER BY r.stage_id, r.sort_order, r.id
        ) row_data
      ),
      'match_games', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.match_id, r.kind, r.game_number, r.score_a, r.score_b, r.score_a_text, r.score_b_text
          FROM public.results_match_games r
          WHERE r.match_id = ANY (match_ids)
          ORDER BY r.match_id, r.kind, r.game_number
        ) row_data
      ),
      'match_game_results', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.match_id, r.stage_id, r.match_key, r.is_pending, r.is_void, r.games_won_a, r.games_won_b, r.diff_a, r.diff_b, r.result_a, r.result_b
          FROM public.results_match_game_results r
          WHERE r.match_id = ANY (match_ids)
          ORDER BY r.stage_id, r.sort_order, r.match_id
        ) row_data
      ),
      'bracket_state', states,
      'stage_rounds', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_id, r.round_key, r.round_group, r.round_order, r.label
          FROM public.results_stage_rounds r
          WHERE r.stage_id = ANY (stroke_stage_ids)
          ORDER BY r.stage_id, r.round_order
        ) row_data
      ),
      'stroke_rounds', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_id, r.entrant_id, r.round_key, r.score
          FROM public.results_stroke_rounds r
          WHERE r.edition_id = ed.id AND r.entrant_id = ANY (ed.player_ids) AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
          ORDER BY r.stage_id, r.entrant_id, r.round_key
        ) row_data
      ),
      -- The calculation views rank within a stage, so they are filtered by
      -- stage first: only the player's stroke stages are calculated.
      'stroke_player_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.rounds_played, r.counting_scores, r.total, r.total_rank, r.list_position, r.team_total
          FROM public.results_stroke_player_totals r
          WHERE r.stage_id = ANY (stroke_stage_ids) AND r.entrant_id = ANY (ed.player_ids)
          ORDER BY r.stage_id, r.list_position
        ) row_data
      ),
      'stroke_player_group_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.round_group, r.group_order, r.rounds_played, r.group_total, r.group_rank, r.list_position
          FROM public.results_stroke_player_group_totals r
          WHERE r.stage_id = ANY (phase_stage_ids) AND r.entrant_id = ANY (ed.player_ids)
          ORDER BY r.stage_id, r.group_order, r.list_position
        ) row_data
      ),
      -- The same rows as results_stroke_team_totals. That view recalculates
      -- the stage's player totals once per team; here they are calculated
      -- once per stage and summed by team, with the view's rules for the
      -- total, rank and list position. The database test compares the two.
      'stroke_team_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.players, r.counted_rounds, r.total, r.total_rank, r.list_position
          FROM (
            SELECT totals.*,
              CASE
                WHEN totals.total IS NOT NULL
                  THEN rank() OVER (PARTITION BY totals.stage_id, (totals.total IS NULL) ORDER BY totals.total)::integer
              END AS total_rank,
              row_number() OVER (
                PARTITION BY totals.stage_id
                ORDER BY totals.total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
              )::integer AS list_position
            FROM (
              SELECT team_entry.id AS stage_entry_id, team_entry.stage_id, team_entry.team_id, team_entry.slot,
                count(player.stage_entry_id)::integer AS players,
                COALESCE(sum(cardinality(player.counting_scores)), 0)::integer AS counted_rounds,
                CASE
                  WHEN COALESCE(stage.rules->>'total_scoring', 'counting') = 'none' THEN NULL
                  ELSE COALESCE(sum(player.team_total), 0)::integer
                END AS total
              FROM public.results_stage_entries AS team_entry
              JOIN public.results_stages AS stage ON stage.id = team_entry.stage_id
              LEFT JOIN public.results_stroke_player_totals AS player
                ON player.stage_id = team_entry.stage_id AND player.team_id = team_entry.team_id
                AND player.stage_id = ANY (stroke_stage_ids)
              WHERE team_entry.stage_id = ANY (stroke_stage_ids)
                AND stage.format = 'stroke'
                AND team_entry.entrant_id IS NULL
                AND team_entry.from_match_id IS NULL
                AND team_entry.team_id IS NOT NULL
              GROUP BY team_entry.id, stage.rules
            ) AS totals
          ) AS r
          WHERE r.team_id = ANY (player_team_ids)
          ORDER BY r.stage_id, r.list_position
        ) row_data
      ),
      'stroke_team_group_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.round_group, r.group_order, r.group_total
          FROM public.results_stroke_team_group_totals r
          WHERE r.stage_id = ANY (phase_stage_ids) AND r.team_id = ANY (player_team_ids)
          ORDER BY r.stage_id, r.group_order, r.stage_entry_id
        ) row_data
      ),
      'round_robin_standings', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.group_key, r.slot, r.withdrawn, r.matches_played, r.match_wins, r.match_losses, r.games_won, r.games_lost, r.diff
          FROM public.results_round_robin_standings r
          WHERE r.edition_id = ed.id AND r.entrant_id = ANY (ed.player_ids)
          ORDER BY r.stage_id, r.slot, r.stage_entry_id
        ) row_data
      )
    ));
  END LOOP;

  RETURN result;
END;
$function$;

-- The editor's seasons.
CREATE OR REPLACE FUNCTION public.results_admin_editions(p_competition text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', edition.id,
      'competition_key', edition.competition_key,
      'edition_key', edition.edition_key,
      'label', edition.label,
      'ordinal', edition.ordinal,
      'status', edition.status,
      'completed_at', edition.completed_at,
      'row_version', edition.row_version
    ) ORDER BY edition.ordinal DESC, edition.edition_key DESC)
    FROM public.results_editions AS edition
    WHERE edition.competition_key = p_competition AND edition.deleted_at IS NULL
  ), '[]'::jsonb);
END;
$function$;

-- The editor's view of one season.
CREATE OR REPLACE FUNCTION public.results_admin_edition(p_competition text, p_edition text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ed public.results_editions%ROWTYPE;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  SELECT * INTO ed
  FROM public.results_editions
  WHERE competition_key = p_competition AND edition_key = p_edition AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'id', ed.id, 'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
      'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
      'row_version', ed.row_version, 'updated_at', ed.updated_at, 'settings', ed.settings,
      'completed_at', ed.completed_at, 'completion', private.results_edition_completion(ed.id),
      'can_edit', ed.status <> 'locked'
    ),
    'stages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', stage.id, 'stage_key', stage.stage_key, 'label', stage.label, 'format', stage.format,
        'sort_order', stage.sort_order, 'rules', stage.rules
      ) ORDER BY stage.sort_order, stage.id)
      FROM public.results_stages AS stage
      WHERE stage.edition_id = ed.id AND stage.deleted_at IS NULL
    ), '[]'::jsonb),
    'stage_rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_id', round.stage_id, 'round_key', round.round_key, 'round_group', round.round_group,
        'round_order', round.round_order, 'label', round.label
      ) ORDER BY round.stage_id, round.round_order)
      FROM public.results_stage_rounds AS round
      JOIN public.results_stages AS stage ON stage.id = round.stage_id
      WHERE stage.edition_id = ed.id AND stage.deleted_at IS NULL
    ), '[]'::jsonb),
    'teams', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', team.id, 'team_key', team.team_key, 'name', team.name, 'sort_order', team.sort_order,
        'color_bg', brand.color_bg, 'color_fg', brand.color_fg, 'logo_path', brand.logo_path,
        'brand_version', brand.row_version
      ) ORDER BY team.sort_order, team.id)
      FROM public.results_teams AS team
      LEFT JOIN public.results_team_brands AS brand
        ON brand.competition_key = ed.competition_key AND brand.team_name = team.name
      WHERE team.edition_id = ed.id
    ), '[]'::jsonb),
    'entrants', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', entrant.id, 'name_key', entrant.name_key, 'display_name', entrant.display_name,
        'team_id', entrant.team_id, 'seed', entrant.seed, 'sort_order', entrant.sort_order
      ) ORDER BY entrant.sort_order, entrant.id)
      FROM public.results_entrants AS entrant
      WHERE entrant.edition_id = ed.id
    ), '[]'::jsonb),
    'stage_entries', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', entry.id, 'stage_id', entry.stage_id, 'entry_key', entry.entry_key,
        'entrant_id', entry.entrant_id, 'team_id', entry.team_id,
        'from_match_id', entry.from_match_id, 'from_outcome', entry.from_outcome,
        'group_key', entry.group_key, 'seed', entry.seed, 'slot', entry.slot,
        'display_name', entry.display_name, 'withdrawn', entry.withdrawn,
        'typed_points', entry.typed_points, 'typed_diff', entry.typed_diff,
        'typed_record', entry.typed_record, 'row_version', entry.row_version,
        'is_captain', entry.is_captain,
        -- A player whose rounds count differently toward the team total, as the stroke views read it.
        'team_counting_rounds', CASE WHEN entry.details->>'team_counting_rounds' ~ '^[0-9]+$'
          THEN (entry.details->>'team_counting_rounds')::integer END
      ) ORDER BY entry.stage_id, entry.group_key NULLS FIRST, entry.slot NULLS LAST, entry.id)
      FROM public.results_stage_entries AS entry
      WHERE entry.edition_id = ed.id AND entry.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'matches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', match.id, 'stage_id', match.stage_id, 'match_key', match.match_key,
        'sort_order', match.sort_order, 'match_number', match.match_number,
        'round_code', match.round_code, 'group_key', match.group_key, 'week', match.week,
        'a_entrant_id', match.a_entrant_id, 'a_team_id', match.a_team_id,
        'a_from_match_id', match.a_from_match_id, 'a_from_outcome', match.a_from_outcome, 'a_is_bye', match.a_is_bye,
        'b_entrant_id', match.b_entrant_id, 'b_team_id', match.b_team_id,
        'b_from_match_id', match.b_from_match_id, 'b_from_outcome', match.b_from_outcome, 'b_is_bye', match.b_is_bye,
        'a_label', match.details->>'a_label', 'b_label', match.details->>'b_label',
        'score_a', match.score_a, 'score_b', match.score_b,
        'score_a_text', match.score_a_text, 'score_b_text', match.score_b_text,
        'outcome', match.outcome, 'forfeit_side', match.forfeit_side,
        'winner_override', match.winner_override, 'notes', match.notes,
        'row_version', match.row_version, 'updated_at', match.updated_at
      ) ORDER BY match.stage_id, match.sort_order, match.id)
      FROM public.results_matches AS match
      WHERE match.edition_id = ed.id AND match.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'match_games', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', game.match_id, 'kind', game.kind, 'game_number', game.game_number,
        'score_a', game.score_a, 'score_b', game.score_b,
        'score_a_text', game.score_a_text, 'score_b_text', game.score_b_text
      ) ORDER BY game.match_id, game.kind, game.game_number)
      FROM public.results_match_games AS game
      JOIN public.results_matches AS match ON match.id = game.match_id
      WHERE match.edition_id = ed.id AND match.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'stroke_rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_id', round.stage_id, 'entrant_id', round.entrant_id, 'round_key', round.round_key,
        'score', round.score, 'row_version', round.row_version
      ) ORDER BY round.stage_id, round.entrant_id, round.round_key)
      FROM public.results_stroke_rounds AS round
      WHERE round.edition_id = ed.id AND round.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'match_game_results', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', result.match_id, 'stage_id', result.stage_id, 'is_pending', result.is_pending,
        'is_void', result.is_void, 'games_won_a', result.games_won_a, 'games_won_b', result.games_won_b,
        'diff_a', result.diff_a, 'diff_b', result.diff_b, 'result_a', result.result_a, 'result_b', result.result_b
      ) ORDER BY result.stage_id, result.sort_order, result.match_id)
      FROM public.results_match_game_results AS result
      WHERE result.edition_id = ed.id AND result.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'round_robin_standings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', standing.stage_entry_id, 'stage_id', standing.stage_id,
        'entrant_id', standing.entrant_id, 'group_key', standing.group_key, 'slot', standing.slot,
        'withdrawn', standing.withdrawn, 'matches_played', standing.matches_played,
        'match_wins', standing.match_wins, 'match_losses', standing.match_losses,
        'games_won', standing.games_won, 'games_lost', standing.games_lost, 'diff', standing.diff
      ) ORDER BY standing.stage_id, standing.group_key, standing.slot, standing.stage_entry_id)
      FROM public.results_round_robin_standings AS standing
      WHERE standing.edition_id = ed.id AND standing.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'stroke_player_totals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', total.stage_entry_id, 'stage_id', total.stage_id, 'entrant_id', total.entrant_id,
        'team_id', total.team_id, 'rounds_played', total.rounds_played, 'total', total.total,
        'total_rank', total.total_rank, 'list_position', total.list_position
      ) ORDER BY total.stage_id, total.list_position)
      FROM public.results_stroke_player_totals AS total
      WHERE total.edition_id = ed.id AND total.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'stroke_player_group_totals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', total.stage_entry_id, 'stage_id', total.stage_id, 'entrant_id', total.entrant_id,
        'round_group', total.round_group, 'group_total', total.group_total
      ) ORDER BY total.stage_id, total.group_order, total.list_position)
      FROM public.results_stroke_player_group_totals AS total
      WHERE total.edition_id = ed.id AND total.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb),
    'bracket_state', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', state.match_id, 'stage_id', state.stage_id,
        'a_entrant_id', state.a_entrant_id, 'a_team_id', state.a_team_id, 'a_is_bye', state.a_is_bye,
        'b_entrant_id', state.b_entrant_id, 'b_team_id', state.b_team_id, 'b_is_bye', state.b_is_bye,
        'status', state.status, 'winner_side', state.winner_side, 'display_number', state.display_number
      ) ORDER BY state.stage_id, state.sort_order, state.match_id)
      FROM public.results_bracket_state(ed.id) AS state
      WHERE state.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
    ), '[]'::jsonb)
  );
END;
$function$;

-- A deleted season is not edited until it is restored.
CREATE OR REPLACE FUNCTION private.results_admin_edition_for_edit(p_edition_id bigint)
 RETURNS results_editions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  edition public.results_editions%ROWTYPE;
BEGIN
  SELECT * INTO edition
  FROM public.results_editions
  WHERE id = p_edition_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown edition.' USING ERRCODE = '22023';
  END IF;
  IF edition.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION '% was deleted. Restore it from the action logs to edit it.', edition.label
      USING ERRCODE = '55000';
  END IF;
  IF edition.status = 'locked' THEN
    RAISE EXCEPTION '% % is locked. Set it to published before editing results.', edition.competition_key, edition.label
      USING ERRCODE = '55000';
  END IF;
  RETURN edition;
END;
$function$;

-- Undo restores a deleted stage or season: its key, name and numbers.
CREATE OR REPLACE FUNCTION private.results_admin_undo(p_action_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  target private.results_admin_action_logs%ROWTYPE;
  edition public.results_editions%ROWTYPE;
  change record;
  current_row jsonb;
  restored_row jsonb;
  undo_changes jsonb := '[]'::jsonb;
  undo_id uuid;
  row_table text;
  row_id bigint;
  alias_row jsonb;
  before_row jsonb;
  after_row jsonb;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_action_id IS NULL THEN
    RAISE EXCEPTION 'Action is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;
  IF target.action_type = 'edition_added' THEN
    RAISE EXCEPTION 'Adding a season cannot be undone.' USING ERRCODE = '55000';
  END IF;

  -- Edition first, then the log row, in the same order as every edit.
  -- A deleted season is restored by undoing its deletion, so it is not edited first.
  IF target.action_type IN ('edition_status', 'edition_deleted') THEN
    SELECT * INTO edition FROM public.results_editions WHERE id = target.edition_id FOR UPDATE;
  ELSE
    edition := private.results_admin_edition_for_edit(target.edition_id);
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id FOR UPDATE;
  IF target.action_type = 'undo' OR target.undone_by_action_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS prior_undo WHERE prior_undo.target_action_id = target.id
  ) THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;

  FOR change IN
    SELECT item.value, item.ordinality
    FROM jsonb_array_elements(target.changes) WITH ORDINALITY AS item(value, ordinality)
    ORDER BY item.ordinality DESC
  LOOP
    row_table := change.value->>'table';
    row_id := (change.value->>'id')::bigint;
    before_row := change.value->'before';
    after_row := change.value->'after';
    IF jsonb_typeof(before_row) = 'null' THEN before_row := NULL; END IF;
    IF jsonb_typeof(after_row) = 'null' THEN after_row := NULL; END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        SELECT to_jsonb(match) INTO current_row FROM public.results_matches AS match WHERE match.id = row_id FOR UPDATE;
      WHEN 'results_match_games' THEN
        SELECT to_jsonb(game) INTO current_row FROM public.results_match_games AS game WHERE game.id = row_id FOR UPDATE;
      WHEN 'results_stroke_rounds' THEN
        SELECT to_jsonb(round) INTO current_row FROM public.results_stroke_rounds AS round WHERE round.id = row_id FOR UPDATE;
      WHEN 'results_stage_entries' THEN
        SELECT to_jsonb(entry) INTO current_row FROM public.results_stage_entries AS entry WHERE entry.id = row_id FOR UPDATE;
      WHEN 'results_team_brands' THEN
        SELECT to_jsonb(brand) INTO current_row FROM public.results_team_brands AS brand WHERE brand.id = row_id FOR UPDATE;
      WHEN 'results_entrants' THEN
        SELECT to_jsonb(entrant) INTO current_row FROM public.results_entrants AS entrant WHERE entrant.id = row_id FOR UPDATE;
      WHEN 'results_editions' THEN
        SELECT to_jsonb(ed) INTO current_row FROM public.results_editions AS ed WHERE ed.id = row_id FOR UPDATE;
      WHEN 'results_stages' THEN
        SELECT to_jsonb(stage) INTO current_row FROM public.results_stages AS stage WHERE stage.id = row_id FOR UPDATE;
      WHEN 'results_teams' THEN
        SELECT to_jsonb(team) INTO current_row FROM public.results_teams AS team WHERE team.id = row_id FOR UPDATE;
      WHEN 'player_league_aliases' THEN
        -- An alias is keyed by its league and name, not an id.
        alias_row := COALESCE(after_row, before_row);
        SELECT to_jsonb(alias) INTO current_row FROM public.player_league_aliases AS alias
        WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key'
        FOR UPDATE;
      ELSE
        RAISE EXCEPTION 'Unsupported logged table %.', row_table USING ERRCODE = '55000';
    END CASE;
    IF NOT FOUND THEN
      current_row := NULL;
    END IF;

    IF NOT private.results_row_matches(current_row, after_row) THEN
      RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
        USING ERRCODE = '55000';
    END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        UPDATE public.results_matches AS match
        SET score_a = source.score_a, score_b = source.score_b,
            score_a_text = source.score_a_text, score_b_text = source.score_b_text,
            outcome = source.outcome, forfeit_side = source.forfeit_side,
            winner_override = source.winner_override
        FROM jsonb_populate_record(NULL::public.results_matches, before_row) AS source
        WHERE match.id = row_id
        RETURNING to_jsonb(match) INTO restored_row;
      WHEN 'results_match_games' THEN
        IF before_row IS NULL THEN
          DELETE FROM public.results_match_games WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          INSERT INTO public.results_match_games (id, match_id, kind, game_number, score_a, score_b, score_a_text, score_b_text)
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.match_id, source.kind, source.game_number,
                 source.score_a, source.score_b, source.score_a_text, source.score_b_text
          FROM jsonb_populate_record(NULL::public.results_match_games, before_row) AS source
          RETURNING to_jsonb(results_match_games) INTO restored_row;
        ELSE
          UPDATE public.results_match_games AS game
          SET score_a = source.score_a, score_b = source.score_b,
              score_a_text = source.score_a_text, score_b_text = source.score_b_text
          FROM jsonb_populate_record(NULL::public.results_match_games, before_row) AS source
          WHERE game.id = row_id
          RETURNING to_jsonb(game) INTO restored_row;
        END IF;
      WHEN 'results_stroke_rounds' THEN
        IF before_row IS NULL THEN
          DELETE FROM public.results_stroke_rounds WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          INSERT INTO public.results_stroke_rounds (id, edition_id, stage_id, entrant_id, round_key, score)
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.edition_id, source.stage_id, source.entrant_id, source.round_key, source.score
          FROM jsonb_populate_record(NULL::public.results_stroke_rounds, before_row) AS source
          RETURNING to_jsonb(results_stroke_rounds) INTO restored_row;
        ELSE
          UPDATE public.results_stroke_rounds AS round
          SET score = source.score
          FROM jsonb_populate_record(NULL::public.results_stroke_rounds, before_row) AS source
          WHERE round.id = row_id
          RETURNING to_jsonb(round) INTO restored_row;
        END IF;
      WHEN 'results_stage_entries' THEN
        IF before_row IS NULL THEN
          -- An added player: the entry goes, unless results were entered for it.
          IF after_row->>'entrant_id' IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.results_stroke_rounds AS round
            WHERE round.stage_id = (after_row->>'stage_id')::bigint
              AND round.entrant_id = (after_row->>'entrant_id')::bigint
          ) THEN
            RAISE EXCEPTION 'This player has round scores. Clear them before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          -- An added team: it goes once no player is on it in the stage.
          IF after_row->>'entrant_id' IS NULL AND after_row->>'team_id' IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.results_stage_entries AS player
            WHERE player.stage_id = (after_row->>'stage_id')::bigint
              AND player.team_id = (after_row->>'team_id')::bigint
              AND player.entrant_id IS NOT NULL
          ) THEN
            RAISE EXCEPTION 'This team has players in the stage. Move them off the team before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          DELETE FROM public.results_stage_entries WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          -- A removed team: it returns to its rows, if no other entry took them.
          IF EXISTS (
            SELECT 1 FROM public.results_stage_entries AS other
            WHERE other.stage_id = (before_row->>'stage_id')::bigint
              AND other.slot = (before_row->>'slot')::integer
          ) THEN
            RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
              USING ERRCODE = '55000';
          END IF;
          INSERT INTO public.results_stage_entries (
            id, edition_id, stage_id, entry_key, entrant_id, team_id, from_match_id, from_outcome,
            group_key, seed, slot, display_name, withdrawn, typed_points, typed_diff, typed_record,
            details, is_captain
          )
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.edition_id, source.stage_id, source.entry_key, source.entrant_id,
                 source.team_id, source.from_match_id, source.from_outcome, source.group_key, source.seed,
                 source.slot, source.display_name, source.withdrawn, source.typed_points, source.typed_diff,
                 source.typed_record, COALESCE(source.details, '{}'::jsonb), COALESCE(source.is_captain, false)
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          RETURNING to_jsonb(results_stage_entries) INTO restored_row;
        ELSE
          -- The row it had goes back with the team; the placement trigger
          -- finds another under the team if that row was taken since.
          UPDATE public.results_stage_entries AS entry
          SET withdrawn = source.withdrawn, typed_points = source.typed_points,
              typed_diff = source.typed_diff, typed_record = source.typed_record,
              team_id = source.team_id,
              slot = COALESCE(source.slot, entry.slot),
              -- Logged before captains existed: leave the flag as it is.
              is_captain = COALESCE(source.is_captain, entry.is_captain)
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          WHERE entry.id = row_id
          RETURNING to_jsonb(entry) INTO restored_row;
        END IF;
      WHEN 'results_team_brands' THEN
        IF before_row IS NULL THEN
          -- A brand the editor created: undo removes it.
          DELETE FROM public.results_team_brands WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_team_brands AS brand
          SET color_bg = source.color_bg, color_fg = source.color_fg, logo_path = source.logo_path
          FROM jsonb_populate_record(NULL::public.results_team_brands, before_row) AS source
          WHERE brand.id = row_id
          RETURNING to_jsonb(brand) INTO restored_row;
        END IF;
      WHEN 'results_entrants' THEN
        IF before_row IS NULL THEN
          -- An entrant created by an add: undo removes it.
          DELETE FROM public.results_entrants WHERE id = row_id;
          restored_row := NULL;
        ELSE
          -- A player mapping: undo restores the Discord user it had.
          UPDATE public.results_entrants AS entrant
          SET discord_user_id = source.discord_user_id
          FROM jsonb_populate_record(NULL::public.results_entrants, before_row) AS source
          WHERE entrant.id = row_id
          RETURNING to_jsonb(entrant) INTO restored_row;
        END IF;
      WHEN 'results_editions' THEN
        UPDATE public.results_editions AS ed
        SET status = before_row->>'status',
            completed_at = (before_row->>'completed_at')::timestamp with time zone,
            -- Championship winners live in the settings.
            settings = COALESCE(before_row->'settings', ed.settings),
            -- A deleted season gets back its key, and shows again.
            edition_key = COALESCE(before_row->>'edition_key', ed.edition_key),
            deleted_at = CASE WHEN before_row ? 'deleted_at'
              THEN (before_row->>'deleted_at')::timestamp with time zone ELSE ed.deleted_at END
        WHERE ed.id = row_id
        RETURNING to_jsonb(ed) INTO restored_row;
      WHEN 'results_stages' THEN
        IF before_row IS NULL THEN
          -- An added stage: it goes while it holds no teams or players.
          IF EXISTS (SELECT 1 FROM public.results_stage_entries AS listed WHERE listed.stage_id = row_id) THEN
            RAISE EXCEPTION 'This stage has teams or players. Remove them before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          DELETE FROM public.results_stages WHERE id = row_id;
          restored_row := NULL;
        ELSE
          -- A deleted stage gets back its key and name, and a renumbered stage its number.
          UPDATE public.results_stages AS stage
          SET sort_order = (before_row->>'sort_order')::integer,
              stage_key = COALESCE(before_row->>'stage_key', stage.stage_key),
              label = COALESCE(before_row->>'label', stage.label),
              deleted_at = CASE WHEN before_row ? 'deleted_at'
                THEN (before_row->>'deleted_at')::timestamp with time zone ELSE stage.deleted_at END
          WHERE stage.id = row_id
          RETURNING to_jsonb(stage) INTO restored_row;
        END IF;
      WHEN 'results_teams' THEN
        IF before_row IS NULL THEN
          -- A team the editor created: it goes once nothing refers to it.
          DELETE FROM public.results_teams WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_teams AS team
          SET name = before_row->>'name', sort_order = (before_row->>'sort_order')::integer
          WHERE team.id = row_id
          RETURNING to_jsonb(team) INTO restored_row;
        END IF;
      WHEN 'player_league_aliases' THEN
        IF before_row IS NULL THEN
          -- An alias the editor added: undo removes it.
          DELETE FROM public.player_league_aliases AS alias
          WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key';
          restored_row := NULL;
        ELSE
          UPDATE public.player_league_aliases AS alias
          SET guild_id = source.guild_id, discord_user_id = source.discord_user_id, active = source.active
          FROM jsonb_populate_record(NULL::public.player_league_aliases, before_row) AS source
          WHERE alias.league_key = source.league_key AND alias.league_player_key = source.league_player_key
          RETURNING to_jsonb(alias) INTO restored_row;
        END IF;
    END CASE;

    undo_changes := undo_changes || private.results_change(row_table, row_id, current_row, restored_row);
  END LOOP;

  undo_id := private.results_admin_log(
    'undo', edition, 'Undo: ' || target.summary,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, undo_changes, target.id
  );

  UPDATE private.results_admin_action_logs
  SET undone_at = clock_timestamp(), undone_by_action_id = undo_id
  WHERE id = target.id;

  RETURN jsonb_build_object('action_id', undo_id, 'undone_action_id', target.id);
EXCEPTION
  WHEN unique_violation OR foreign_key_violation THEN
    RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
      USING ERRCODE = '55000';
END;
$function$;

-- ---------------------------------------------------------------------------
-- Helpers that pick a stage pass over deleted ones
-- ---------------------------------------------------------------------------

-- Import teams copies from the latest earlier stage that is not deleted.
CREATE OR REPLACE FUNCTION private.results_team_import_plan(p_stage_id bigint)
 RETURNS TABLE(source_stage_id bigint, team_key text, team_name text, team_slot integer, team_id bigint, team_listed boolean, name_key text, display_name text, discord_user_id text, is_captain boolean, player_slot integer, entrant_id bigint, entry_id bigint, current_team_id bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH target AS (
    SELECT stage.id, stage.edition_id, stage.sort_order, edition.competition_key, edition.ordinal,
           private.results_team_stage_kind(stage.id) AS kind
    FROM public.results_stages AS stage
    JOIN public.results_editions AS edition ON edition.id = stage.edition_id
    WHERE stage.id = p_stage_id
  ),
  source AS (
    SELECT candidate.id
    FROM target
    CROSS JOIN public.results_stages AS candidate
    JOIN public.results_editions AS candidate_edition ON candidate_edition.id = candidate.edition_id
    WHERE target.kind IS NOT NULL
      AND candidate_edition.competition_key = target.competition_key
      AND candidate.format = 'stroke'
      AND candidate.stage_key ~ '^(season|stage-[0-9]+)$'
      AND candidate.deleted_at IS NULL AND candidate_edition.deleted_at IS NULL
      AND candidate.id <> target.id
      AND (
        candidate_edition.ordinal < target.ordinal
        OR (candidate.edition_id = target.edition_id AND candidate.sort_order < target.sort_order)
      )
      AND EXISTS (
        SELECT 1 FROM public.results_stage_entries AS listed
        WHERE listed.stage_id = candidate.id AND listed.entrant_id IS NULL
          AND listed.from_match_id IS NULL AND listed.team_id IS NOT NULL
      )
    ORDER BY candidate_edition.ordinal DESC, candidate.sort_order DESC, candidate.id DESC
    LIMIT 1
  ),
  source_team AS (
    SELECT source.id AS stage_id, team.id, team.team_key, team.name, listed.slot
    FROM source
    JOIN public.results_stage_entries AS listed
      ON listed.stage_id = source.id AND listed.entrant_id IS NULL
     AND listed.from_match_id IS NULL AND listed.team_id IS NOT NULL
    JOIN public.results_teams AS team ON team.id = listed.team_id
  )
  SELECT
    source_team.stage_id,
    source_team.team_key,
    COALESCE(target_team.name, source_team.name),
    source_team.slot,
    target_team.id,
    target_entry.id IS NOT NULL,
    entrant.name_key,
    entrant.display_name,
    entrant.discord_user_id,
    player.is_captain,
    player.slot,
    target_entrant.id,
    target_player.id,
    target_player.team_id
  FROM target
  CROSS JOIN source_team
  LEFT JOIN public.results_teams AS target_team
    ON target_team.edition_id = target.edition_id AND target_team.team_key = source_team.team_key
  LEFT JOIN public.results_stage_entries AS target_entry
    ON target_entry.stage_id = target.id AND target_entry.team_id = target_team.id
   AND target_entry.entrant_id IS NULL AND target_entry.from_match_id IS NULL
  LEFT JOIN public.results_stage_entries AS player
    ON player.stage_id = source_team.stage_id AND player.team_id = source_team.id
   AND player.entrant_id IS NOT NULL
  LEFT JOIN public.results_entrants AS entrant ON entrant.id = player.entrant_id
  LEFT JOIN public.results_entrants AS target_entrant
    ON target_entrant.edition_id = target.edition_id AND target_entrant.name_key = entrant.name_key
  LEFT JOIN public.results_stage_entries AS target_player
    ON target_player.stage_id = target.id AND target_player.entrant_id = target_entrant.id
  WHERE target.kind = 'regular' OR target_entry.id IS NOT NULL
$function$;

-- A new stage takes its rounds and rules from a stage that is not deleted,
-- and a championship goes after the stages that are left.
CREATE OR REPLACE FUNCTION private.results_create_stage(p_edition_id bigint, p_kind text, OUT stage_id bigint, OUT stage_key text, OUT stage_label text, OUT changes jsonb)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  edition public.results_editions%ROWTYPE;
  template public.results_stages%ROWTYPE;
  championship public.results_stages%ROWTYPE;
  moved public.results_stages%ROWTYPE;
  created public.results_stages%ROWTYPE;
  stage_number integer;
  new_sort integer;
  default_rules jsonb;
BEGIN
  SELECT * INTO edition FROM public.results_editions WHERE id = p_edition_id;

  IF p_kind = 'regular' THEN
    IF EXISTS (
      SELECT 1 FROM public.results_stages AS stage
      WHERE stage.edition_id = edition.id AND stage.stage_key = 'season'
    ) THEN
      RAISE EXCEPTION '% is played as a single stage.', edition.label USING ERRCODE = '55000';
    END IF;
    SELECT COALESCE(max(substring(stage.stage_key FROM '^stage-([0-9]+)$')::integer), 0) + 1,
           COALESCE(max(stage.sort_order), 0) + 1
    INTO stage_number, new_sort
    FROM public.results_stages AS stage
    WHERE stage.edition_id = edition.id AND stage.stage_key ~ '^stage-[0-9]+$';
    new_sort := greatest(stage_number, new_sort);
    stage_key := 'stage-' || stage_number;
    stage_label := 'Stage ' || stage_number;
    default_rules := '{"counting_rounds": 3, "blank_unplayed_total": true, "group_scoring": "sum"}'::jsonb;

    SELECT stage.* INTO template
    FROM public.results_stages AS stage
    JOIN public.results_editions AS other ON other.id = stage.edition_id
    WHERE other.competition_key = edition.competition_key AND stage.format = 'stroke'
      AND other.deleted_at IS NULL AND stage.deleted_at IS NULL
      AND stage.stage_key ~ '^(season|stage-[0-9]+)$'
    ORDER BY other.ordinal DESC, stage.sort_order DESC, stage.id DESC
    LIMIT 1;
  ELSIF p_kind = 'championship' THEN
    IF EXISTS (
      SELECT 1 FROM public.results_stages AS stage
      WHERE stage.edition_id = edition.id AND stage.stage_key = 'championship'
    ) THEN
      RAISE EXCEPTION '% already has a championship.', edition.label USING ERRCODE = '55000';
    END IF;
    stage_key := 'championship';
    stage_label := 'Championship';
    SELECT greatest(9, COALESCE(max(stage.sort_order), 0) + 1) INTO new_sort
    FROM public.results_stages AS stage
    WHERE stage.edition_id = edition.id AND stage.deleted_at IS NULL;
    default_rules := '{"group_scoring": "min", "total_scoring": "none", "blank_unplayed_team_group": true}'::jsonb;

    SELECT stage.* INTO template
    FROM public.results_stages AS stage
    JOIN public.results_editions AS other ON other.id = stage.edition_id
    WHERE other.competition_key = edition.competition_key AND stage.format = 'stroke'
      AND other.deleted_at IS NULL AND stage.deleted_at IS NULL
      AND stage.stage_key = 'championship'
    ORDER BY other.ordinal DESC, stage.sort_order DESC, stage.id DESC
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'A new stage is a regular-season stage or the championship.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (edition.id, stage_key, stage_label, 'stroke', new_sort, COALESCE(template.rules, default_rules))
  RETURNING * INTO created;
  stage_id := created.id;
  changes := private.results_change('results_stages', created.id, NULL, to_jsonb(created));

  IF template.id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.results_stage_rounds AS round WHERE round.stage_id = template.id
  ) THEN
    INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
    SELECT created.id, round.round_key, round.round_group, round.round_order, round.label
    FROM public.results_stage_rounds AS round
    WHERE round.stage_id = template.id;
  ELSIF p_kind = 'regular' THEN
    INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
    SELECT created.id, week || '-' || game, 'w' || week, (week - 1) * 2 + game, week || '-' || game
    FROM generate_series(1, 4) AS week, generate_series(1, 2) AS game;
  ELSE
    INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
    VALUES (created.id, 'sf-1', 'sf', 1, 'SF-1'), (created.id, 'sf-2', 'sf', 2, 'SF-2'),
           (created.id, 'f-1', 'f', 3, 'F-1'), (created.id, 'f-2', 'f', 4, 'F-2');
  END IF;

  -- A regular stage added after the championship goes before it.
  IF p_kind = 'regular' THEN
    SELECT * INTO championship FROM public.results_stages AS stage
    WHERE stage.edition_id = edition.id AND stage.stage_key = 'championship'
    FOR UPDATE;
    IF FOUND AND championship.sort_order <= new_sort THEN
      UPDATE public.results_stages SET sort_order = new_sort + 1
      WHERE id = championship.id
      RETURNING * INTO moved;
      changes := changes || private.results_change('results_stages', moved.id, to_jsonb(championship), to_jsonb(moved));
    END IF;
  END IF;
END;
$function$;

-- A season is complete when the stages that are left are scored.
CREATE OR REPLACE FUNCTION private.results_edition_completion(p_edition_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  stroke_count integer;
  match_count integer;
  empty_stage text;
  last_stage record;
  final_round record;
BEGIN
  SELECT count(*) FILTER (WHERE stage.format = 'stroke'),
         count(*) FILTER (WHERE stage.format IN ('bracket', 'round_robin'))
  INTO stroke_count, match_count
  FROM public.results_stages AS stage
  WHERE stage.edition_id = p_edition_id AND stage.deleted_at IS NULL;
  IF stroke_count = 0 OR match_count > 0 THEN
    RETURN jsonb_build_object('eligible', false, 'ready', false,
      'reason', 'Only stroke-play events are marked complete. An event with matches is finished when every match is decided.');
  END IF;

  SELECT stage.label INTO empty_stage
  FROM public.results_stages AS stage
  WHERE stage.edition_id = p_edition_id AND stage.format = 'stroke' AND stage.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.results_stroke_rounds AS round WHERE round.stage_id = stage.id)
  ORDER BY stage.sort_order, stage.id
  LIMIT 1;
  IF empty_stage IS NOT NULL THEN
    RETURN jsonb_build_object('eligible', true, 'ready', false, 'reason', empty_stage || ' has no scores yet.');
  END IF;

  SELECT stage.id, stage.label INTO last_stage
  FROM public.results_stages AS stage
  WHERE stage.edition_id = p_edition_id AND stage.format = 'stroke' AND stage.deleted_at IS NULL
  ORDER BY stage.sort_order DESC, stage.id DESC
  LIMIT 1;
  SELECT round.round_key, round.label INTO final_round
  FROM public.results_stage_rounds AS round
  WHERE round.stage_id = last_stage.id
  ORDER BY round.round_order DESC
  LIMIT 1;
  IF final_round.round_key IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.results_stroke_rounds AS round
    WHERE round.stage_id = last_stage.id AND round.round_key = final_round.round_key
  ) THEN
    RETURN jsonb_build_object('eligible', true, 'ready', false,
      'reason', 'No one has a score in the last round of ' || last_stage.label || ' (' || final_round.label || ') yet.');
  END IF;

  RETURN jsonb_build_object('eligible', true, 'ready', true, 'reason', NULL);
END;
$function$;

-- ---------------------------------------------------------------------------
-- The published seasons of a competition, for a public season list
-- ---------------------------------------------------------------------------

-- The keys of the published editions that are not deleted, in order. A public
-- page lists these seasons, so a deleted season leaves its list. Only keys of
-- published editions, which their results already show, are returned.
CREATE FUNCTION private.published_tournament_editions(p_competition text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(jsonb_agg(edition.edition_key ORDER BY edition.ordinal, edition.id), '[]'::jsonb)
  FROM public.results_editions AS edition
  WHERE edition.competition_key = p_competition
    AND edition.status = 'published' AND edition.deleted_at IS NULL;
$$;

CREATE FUNCTION public.published_tournament_editions(p_competition text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
RETURN private.published_tournament_editions(p_competition);

REVOKE ALL ON FUNCTION private.published_tournament_editions(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.published_tournament_editions(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.published_tournament_editions(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.published_tournament_editions(text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.results_admin_delete_stage(bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_delete_season(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_delete_stage(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_delete_season(bigint, text) TO authenticated;
