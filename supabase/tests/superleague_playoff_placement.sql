\set ON_ERROR_STOP on
\echo 1..7

-- Super League playoffs: the final and 3rd-place match linked to the
-- semi-finals, and the admin action that places a player in a playoff side.
-- The checks run on an invented season (edition placement-test); the
-- signed-in users are the local fixture users created by npm run dev:reset
-- (Avery Admin holds the Discord administrator role, Parker Player does not).
-- The whole file runs in one transaction that is rolled back.

BEGIN;

CREATE TEMPORARY TABLE test_ids (name text PRIMARY KEY, id bigint NOT NULL);

CREATE FUNCTION pg_temp.tid(p_name text) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT id FROM test_ids WHERE name = p_name);

CREATE FUNCTION pg_temp.login(p_user uuid, p_session uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claim.session_id', p_session::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'session_id', p_session, 'role', 'authenticated')::text, true);
END;
$$;

CREATE FUNCTION pg_temp.call(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  result jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO result;
  RESET ROLE;
  RETURN result;
END;
$$;

CREATE FUNCTION pg_temp.refused(p_sql text, p_state text, p_label text, p_message text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  got text := 'no error';
  message text;
BEGIN
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    got := SQLSTATE;
    message := SQLERRM;
  END;
  RESET ROLE;
  IF got IS DISTINCT FROM p_state THEN
    RAISE EXCEPTION '%: expected SQLSTATE %, got % (%)', p_label, p_state, got, message;
  END IF;
  IF p_message IS NOT NULL AND strpos(message, p_message) = 0 THEN
    RAISE EXCEPTION '%: expected message containing %, got %', p_label, p_message, message;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.version(p_id bigint) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT row_version FROM public.results_matches WHERE id = p_id);

CREATE FUNCTION pg_temp.place(p_match text, p_side text, p_player text) RETURNS text LANGUAGE sql
RETURN format('SELECT public.results_admin_set_match_player(%s, %s, %L, %s)',
  pg_temp.tid(p_match), pg_temp.version(pg_temp.tid(p_match)), p_side,
  COALESCE(pg_temp.tid(p_player)::text, 'NULL'));

-- A bracket match's two players as the bracket state resolves them, as 'a,b'.
CREATE FUNCTION pg_temp.state(p_match text) RETURNS text LANGUAGE sql STABLE
RETURN (SELECT concat_ws(',', COALESCE(state.a_entrant_id::text, '-'), COALESCE(state.b_entrant_id::text, '-'))
        FROM public.results_bracket_state(pg_temp.tid('edition')) AS state
        WHERE state.match_id = pg_temp.tid(p_match));

-- ---------------------------------------------------------------------------
-- An invented season: six players in Division 1, one in Division 2 and one
-- who withdrew; semi-finals with no players yet and a Division 1/2 match,
-- laid out as Season 7 is (rows 138, 139 and 142).
-- ---------------------------------------------------------------------------

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000d001', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000d002', '10000000-0000-4000-8000-000000000002');

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('superleague', 'placement-test', 'Placement test', 9001, 'published') RETURNING id
)
INSERT INTO test_ids SELECT 'edition', id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (pg_temp.tid('edition'), 'regular', 'Regular season', 'round_robin', 4, '{"match_scoring": "games"}'),
         (pg_temp.tid('edition'), 'playoffs', 'Playoffs', 'bracket', 5,
          '{"diff_cap": -5, "blank_score": "zero", "game_winner": "lower", "pending_rule": "first_blank", "match_scoring": "games"}')
  RETURNING stage_key, id
)
INSERT INTO test_ids SELECT 'stage-' || stage_key, id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_entrants (edition_id, name_key, display_name)
  SELECT pg_temp.tid('edition'), player, initcap(player)
  FROM unnest(ARRAY['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'quit']) AS player
  RETURNING name_key, id
)
INSERT INTO test_ids SELECT name_key, id FROM inserted;
INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, group_key, slot, withdrawn)
SELECT pg_temp.tid('edition'), pg_temp.tid('stage-regular'), player, pg_temp.tid(player),
       CASE WHEN player = 'seven' THEN '2' ELSE '1' END, ordinality, player = 'quit'
FROM unnest(ARRAY['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'quit']) WITH ORDINALITY AS player;
WITH inserted AS (
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, match_number, b_entrant_id, details)
  VALUES (pg_temp.tid('edition'), pg_temp.tid('stage-playoffs'), 'p1', 138, 1, NULL, '{"a_seed": 1, "b_seed": 4}'),
         (pg_temp.tid('edition'), pg_temp.tid('stage-playoffs'), 'p2', 139, 2, NULL, '{"a_seed": 2, "b_seed": 3}'),
         (pg_temp.tid('edition'), pg_temp.tid('stage-playoffs'), 'p3', 142, 3, pg_temp.tid('seven'), '{"a_seed": 5, "b_seed": 2}')
  RETURNING match_key, id
)
INSERT INTO test_ids SELECT match_key, id FROM inserted;

-- ---------------------------------------------------------------------------
-- 1. The final and 3rd place are linked to the semi-finals once
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  final public.results_matches%ROWTYPE;
  third public.results_matches%ROWTYPE;
BEGIN
  IF has_function_privilege('authenticated', 'private.results_link_superleague_playoff_finals(bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION 'the playoff link helper is callable by clients';
  END IF;
  IF private.results_link_superleague_playoff_finals(pg_temp.tid('stage-playoffs')) <> 2 THEN
    RAISE EXCEPTION 'expected two linked matches';
  END IF;
  SELECT * INTO final FROM public.results_matches WHERE stage_id = pg_temp.tid('stage-playoffs') AND match_key = 'final';
  SELECT * INTO third FROM public.results_matches WHERE stage_id = pg_temp.tid('stage-playoffs') AND match_key = 'third-place';
  IF final.sort_order <> 140 OR final.a_from_match_id <> pg_temp.tid('p1') OR final.a_from_outcome <> 'winner'
    OR final.b_from_match_id <> pg_temp.tid('p2') OR final.b_from_outcome <> 'winner'
    OR num_nonnulls(final.a_entrant_id, final.b_entrant_id) <> 0 THEN
    RAISE EXCEPTION 'the final is not fed by the semi-final winners';
  END IF;
  IF third.sort_order <> 141 OR third.a_from_match_id <> pg_temp.tid('p1') OR third.a_from_outcome <> 'loser'
    OR third.b_from_match_id <> pg_temp.tid('p2') OR third.b_from_outcome <> 'loser' THEN
    RAISE EXCEPTION '3rd place is not fed by the semi-final losers';
  END IF;
  INSERT INTO test_ids VALUES ('final', final.id), ('third', third.id);

  -- Linking again, or a season whose playoff rows were typed in full, changes nothing.
  IF private.results_link_superleague_playoff_finals(pg_temp.tid('stage-playoffs')) <> 0
    OR private.results_link_superleague_playoff_finals(pg_temp.tid('stage-regular')) <> 0
    OR private.results_link_superleague_playoff_finals((
      SELECT stage.id FROM public.results_stages AS stage
      JOIN public.results_editions AS edition ON edition.id = stage.edition_id
      WHERE edition.competition_key = 'superleague' AND edition.edition_key = '3' AND stage.stage_key = 'playoffs')) <> 0
  THEN
    RAISE EXCEPTION 'linking changed a stage it should leave alone';
  END IF;
END;
$$;
\echo ok 1 - the final and 3rd place are linked to the semi-finals once, and typed seasons are left alone

-- ---------------------------------------------------------------------------
-- 2. Grants and admin only
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.results_admin_set_match_player(bigint, bigint, text, bigint)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.results_admin_set_match_player(bigint, bigint, text, bigint)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'private.results_admin_set_match_player(bigint, bigint, text, bigint)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'results_admin_set_match_player grants are wrong';
  END IF;
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000d002');
  PERFORM pg_temp.refused(pg_temp.place('p1', 'a', 'one'), '42501', 'non-admin');
  IF (SELECT a_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p1')) IS NOT NULL THEN
    RAISE EXCEPTION 'a non-admin placed a player';
  END IF;
END;
$$;
\echo ok 2 - only an admin can place a playoff player

-- ---------------------------------------------------------------------------
-- 3. Placing players, logged, and the places and players that are refused
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  log private.results_admin_action_logs%ROWTYPE;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000d001');

  saved := pg_temp.call(pg_temp.place('p1', 'a', 'one'));
  IF (SELECT a_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p1')) <> pg_temp.tid('one')
    OR (saved->>'row_version')::bigint <> pg_temp.version(pg_temp.tid('p1')) THEN
    RAISE EXCEPTION 'the player was not placed';
  END IF;
  SELECT * INTO log FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log.action_type <> 'match_player' OR log.changes->0->'before'->>'a_entrant_id' IS NOT NULL
    OR (log.changes->0->'after'->>'a_entrant_id')::bigint <> pg_temp.tid('one')
    OR log.summary <> 'Playoffs · One v TBD' THEN
    RAISE EXCEPTION 'the placement was not logged with the match before and after: %', log.summary;
  END IF;
  PERFORM pg_temp.call(pg_temp.place('p1', 'b', 'four'));
  PERFORM pg_temp.call(pg_temp.place('p2', 'a', 'two'));
  PERFORM pg_temp.call(pg_temp.place('p2', 'b', 'six'));
  PERFORM pg_temp.call(pg_temp.place('p2', 'b', 'three'));
  PERFORM pg_temp.call(pg_temp.place('p3', 'a', 'five'));

  PERFORM pg_temp.refused(pg_temp.place('p2', 'b', 'three'), 'PT422', 'no change', 'no changes');
  PERFORM pg_temp.refused(pg_temp.place('p2', 'b', 'one'), 'PT422', 'player placed elsewhere', 'One already has a place in the playoffs');
  PERFORM pg_temp.refused(pg_temp.place('p2', 'b', 'two'), 'PT422', 'player on the other side', 'Two already has a place');
  PERFORM pg_temp.refused(pg_temp.place('p2', 'b', 'quit'), 'PT422', 'withdrawn player', 'Quit withdrew');
  PERFORM pg_temp.refused(pg_temp.place('final', 'a', 'six'), 'PT422', 'final side', 'earlier match');
  PERFORM pg_temp.refused(pg_temp.place('third', 'b', 'six'), 'PT422', '3rd-place side', 'earlier match');
  PERFORM pg_temp.refused(pg_temp.place('p2', 'c', 'six'), '22023', 'unknown side');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_player(%s, %s, %L, %s)',
    pg_temp.tid('p2'), pg_temp.version(pg_temp.tid('p2')) - 1, 'b', pg_temp.tid('six')), 'PT409', 'stale version');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_player(%s, %s, %L, %s)',
    pg_temp.tid('p2'), pg_temp.version(pg_temp.tid('p2')), 'b',
    (SELECT id FROM public.results_entrants WHERE edition_id <> pg_temp.tid('edition') LIMIT 1)),
    '22023', 'player of another season');
  -- A Super League match outside the playoffs, and a playoff match of another competition.
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, group_key, week, a_entrant_id, b_entrant_id)
  VALUES (pg_temp.tid('edition'), pg_temp.tid('stage-regular'), 'w1', 1, '1', 1, pg_temp.tid('one'), pg_temp.tid('two'));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_player(%s, %s, %L, %s)',
    (SELECT id FROM public.results_matches WHERE stage_id = pg_temp.tid('stage-regular') AND match_key = 'w1'),
    (SELECT row_version FROM public.results_matches WHERE stage_id = pg_temp.tid('stage-regular') AND match_key = 'w1'),
    'b', pg_temp.tid('six')), '22023', 'regular-season match', 'Super League playoff');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_player(%s, %s, %L, NULL)',
    match.id, match.row_version, 'a'), '22023', 'another competition', 'Super League playoff')
  FROM public.results_matches AS match
  JOIN public.results_stages AS stage ON stage.id = match.stage_id AND stage.format = 'bracket'
  JOIN public.results_editions AS edition ON edition.id = match.edition_id AND edition.competition_key = 'masters'
  WHERE match.a_entrant_id IS NOT NULL
  LIMIT 1;
END;
$$;
\echo ok 3 - an admin places semi-final and Division 1/2 players, logged; taken, withdrawn and linked places are refused

-- ---------------------------------------------------------------------------
-- 4. The semi-final results send their winners to the final and their losers
--    to 3rd place; a scored semi-final keeps its players
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  final_sides text;
  third_sides text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000d001');
  final_sides := pg_temp.state('final');
  IF final_sides IS DISTINCT FROM '-,-' THEN
    RAISE EXCEPTION 'the final has players before the semi-finals are played';
  END IF;

  -- Lower is better: Four wins semi-final 1, Two wins semi-final 2.
  INSERT INTO public.results_match_games (match_id, game_number, score_a, score_b)
  VALUES (pg_temp.tid('p1'), 1, -1, -3), (pg_temp.tid('p1'), 2, 0, -2), (pg_temp.tid('p1'), 3, -4, -1),
         (pg_temp.tid('p2'), 1, -5, -2), (pg_temp.tid('p2'), 2, -3, -4), (pg_temp.tid('p2'), 3, -2, 0);

  final_sides := pg_temp.state('final');
  third_sides := pg_temp.state('third');
  IF final_sides IS DISTINCT FROM pg_temp.tid('four') || ',' || pg_temp.tid('two') THEN
    RAISE EXCEPTION 'the semi-final winners did not reach the final: %', final_sides;
  END IF;
  IF third_sides IS DISTINCT FROM pg_temp.tid('one') || ',' || pg_temp.tid('three') THEN
    RAISE EXCEPTION 'the semi-final losers did not reach 3rd place: %', third_sides;
  END IF;

  PERFORM pg_temp.refused(pg_temp.place('p1', 'a', 'six'), 'PT422', 'scored semi-final', 'Clear this match');

  -- The final decides the champion: Two wins it.
  INSERT INTO public.results_match_games (match_id, game_number, score_a, score_b)
  VALUES (pg_temp.tid('final'), 1, 0, -1), (pg_temp.tid('final'), 2, -1, -3), (pg_temp.tid('final'), 3, -2, -1);
  IF (SELECT winner_entrant_id FROM public.results_bracket_state(pg_temp.tid('edition')) WHERE match_id = pg_temp.tid('final'))
     IS DISTINCT FROM pg_temp.tid('two') THEN
    RAISE EXCEPTION 'the winner of the final is not the champion';
  END IF;
  DELETE FROM public.results_match_games WHERE match_id IN (pg_temp.tid('p1'), pg_temp.tid('p2'), pg_temp.tid('final'));
END;
$$;
\echo ok 4 - semi-final winners reach the final, losers play for 3rd place, and the final decides the champion

-- ---------------------------------------------------------------------------
-- 5. Anyone reads the linked final through the published read
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  result jsonb;
BEGIN
  SET LOCAL ROLE anon;
  result := public.published_tournament_results('superleague', 'placement-test');
  RESET ROLE;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(result->'matches') AS match
    WHERE (match->>'id')::bigint = pg_temp.tid('final')
      AND (match->>'a_from_match_id')::bigint = pg_temp.tid('p1') AND match->>'b_from_outcome' = 'winner'
  ) OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(result->'bracket_state') AS state
    WHERE (state->>'match_id')::bigint = pg_temp.tid('final') AND (state->>'a_pending_match_id')::bigint = pg_temp.tid('p1')
  ) THEN
    RAISE EXCEPTION 'the published read does not carry the linked final';
  END IF;
END;
$$;
\echo ok 5 - the published read carries the final and its links to the semi-finals

-- ---------------------------------------------------------------------------
-- 6. Emptying a place and undo
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  emptied uuid;
  withdrawal uuid;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000d001');
  emptied := (pg_temp.call(pg_temp.place('p2', 'b', NULL))->>'action_id')::uuid;
  IF (SELECT b_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p2')) IS NOT NULL THEN
    RAISE EXCEPTION 'the place was not emptied';
  END IF;
  SELECT (pg_temp.call(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, true)',
    entry.id, entry.row_version))->>'action_id')::uuid INTO STRICT withdrawal
  FROM public.results_stage_entries AS entry
  WHERE entry.stage_id = pg_temp.tid('stage-regular') AND entry.entrant_id = pg_temp.tid('three');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', emptied),
    '55000', 'restoring a withdrawn player', 'no longer active in the regular season');
  IF (SELECT b_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p2')) IS NOT NULL
    OR (SELECT undone_at FROM private.results_admin_action_logs WHERE id = emptied) IS NOT NULL THEN
    RAISE EXCEPTION 'the refused undo changed the slot or marked the action undone';
  END IF;
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', withdrawal));
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', emptied));
  IF (SELECT b_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p2')) <> pg_temp.tid('three') THEN
    RAISE EXCEPTION 'undo did not put the player back';
  END IF;
  IF (SELECT a_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p2')) <> pg_temp.tid('two') THEN
    RAISE EXCEPTION 'undo changed the other side';
  END IF;

  -- Empty it again, give Three another place, and undo is refused.
  emptied := (pg_temp.call(pg_temp.place('p2', 'b', NULL))->>'action_id')::uuid;
  PERFORM pg_temp.call(pg_temp.place('p3', 'a', 'three'));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', emptied), '55000', 'undo placing a player twice');
  IF (SELECT b_entrant_id FROM public.results_matches WHERE id = pg_temp.tid('p2')) IS NOT NULL THEN
    RAISE EXCEPTION 'a refused undo changed the place';
  END IF;
END;
$$;
\echo ok 6 - undo restores only an eligible player without another place

-- Season 3 stores t_hassy directly in both a semifinal and the third-place match.
-- Even after clearing the semifinal score, an admin cannot clear its saved player.
DO $$
DECLARE
  semifinal public.results_matches%ROWTYPE;
BEGIN
  SELECT match.* INTO STRICT semifinal
  FROM public.results_matches AS match
  JOIN public.results_stages AS stage ON stage.id = match.stage_id
  JOIN public.results_editions AS edition ON edition.id = match.edition_id
  WHERE edition.competition_key = 'superleague' AND edition.edition_key = '3'
    AND stage.stage_key = 'playoffs' AND match.match_key = 'p1';
  DELETE FROM public.results_match_games WHERE match_id = semifinal.id;
  UPDATE public.results_matches SET score_a = NULL, score_b = NULL, score_a_text = NULL,
    score_b_text = NULL, winner_override = NULL, outcome = 'normal', forfeit_side = NULL
  WHERE id = semifinal.id;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_player(%s, %s, %L, NULL)',
    semifinal.id, pg_temp.version(semifinal.id), 'a'), 'PT422', 'typed historical playoff', 'linked final');
  IF (SELECT a_entrant_id FROM public.results_matches WHERE id = semifinal.id) IS DISTINCT FROM semifinal.a_entrant_id THEN
    RAISE EXCEPTION 'historical player assignment changed';
  END IF;
END;
$$;
\echo ok 7 - historical direct assignments stay intact when the result is cleared

ROLLBACK;
