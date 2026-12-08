-- One player's results across every published edition, for the player profile.
--
-- A profile shows Pro League stages from up to nine editions and match results
-- from the tournaments. Reading each edition whole would repeat
-- published_tournament_results once per edition. This read returns, for each
-- published edition the player appears in, the rows of that edition that
-- concern the player, in the same layout and with the same fields as the
-- per-edition read, so it exposes nothing that read does not already expose.
--
-- A player is found by Discord ID, and in Pro League (whose workbooks carry no
-- Discord IDs) by the league names linked to them in player_league_aliases,
-- which the caller passes. A Pro League entrant that has a Discord ID is never
-- matched by name. Draft and locked editions are never read.

CREATE FUNCTION private.published_player_results(p_discord_user_id text, p_proleague_names text[])
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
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
      ON edition.id = entrant.edition_id AND edition.status = 'published'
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
      JOIN public.results_stages AS stage ON stage.id = entry.stage_id AND stage.format = 'stroke'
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
          WHERE r.edition_id = ed.id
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
          WHERE r.edition_id = ed.id AND (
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
          WHERE r.edition_id = ed.id AND r.entrant_id = ANY (ed.player_ids)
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
$$;

-- Bind the private helper at definition time, as published_tournament_results
-- does: the API roles call the wrapper without USAGE on private or SELECT on
-- the results tables.
CREATE FUNCTION public.published_player_results(p_discord_user_id text, p_proleague_names text[] DEFAULT '{}'::text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.published_player_results(p_discord_user_id, p_proleague_names);

REVOKE ALL ON FUNCTION private.published_player_results(text,text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.published_player_results(text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.published_player_results(text,text[]) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.published_player_results(text,text[]) TO anon, authenticated, service_role;
