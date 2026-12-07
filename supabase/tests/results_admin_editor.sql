\set ON_ERROR_STOP on
\echo 1..18

-- Results database admin editor: authorization, validation, concurrent-change
-- refusal, audit rows and undo. Every results row here is invented. The
-- signed-in users are the local fixture users created by `npm run dev:reset`
-- (Avery Admin holds the Discord administrator role in the seeded scan;
-- Parker Player does not). The whole file runs in one transaction that is
-- rolled back.
--
-- Privileges are checked from the catalog: on the local Postgres image an API
-- role that calls a function it cannot EXECUTE crashes the server, so no call
-- here is made by a role that lacks EXECUTE.

BEGIN;

-- ---------------------------------------------------------------------------
-- Test helpers (temporary, owned by the test runner)
-- ---------------------------------------------------------------------------

CREATE TEMPORARY TABLE test_ids (name text PRIMARY KEY, id bigint NOT NULL);

CREATE FUNCTION pg_temp.tid(p_name text) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT id FROM test_ids WHERE name = p_name);

-- Claims for one of the fixture users (or a session that does not exist).
CREATE FUNCTION pg_temp.login(p_user uuid, p_session uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claim.session_id', p_session::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'session_id', p_session, 'role', 'authenticated')::text, true);
END;
$$;

-- Runs one statement as authenticated and returns its jsonb result.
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

-- Runs one statement as authenticated and requires it to fail with p_state.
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

CREATE FUNCTION pg_temp.games(p_match bigint) RETURNS jsonb LANGUAGE sql STABLE
RETURN COALESCE((
  SELECT jsonb_agg(jsonb_build_array(game.game_number, game.score_a, game.score_b) ORDER BY game.kind, game.game_number)
  FROM public.results_match_games AS game WHERE game.match_id = p_match
), '[]'::jsonb);

CREATE FUNCTION pg_temp.version(p_table text, p_id bigint) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE
  result bigint;
BEGIN
  EXECUTE format('SELECT row_version FROM public.%I WHERE id = $1', p_table) INTO result USING p_id;
  RETURN result;
END;
$$;

CREATE FUNCTION pg_temp.latest_action() RETURNS uuid LANGUAGE sql STABLE
RETURN (SELECT id FROM private.results_admin_action_logs ORDER BY created_at DESC, id DESC LIMIT 1);

-- ---------------------------------------------------------------------------
-- Invented results: one published season, one locked archive edition
-- ---------------------------------------------------------------------------

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000ad01', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000ad02', '10000000-0000-4000-8000-000000000002');

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('editor-test', 'Editor test league', 'league');

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('editor-test', '1', 'Season 1', 1, 'published'),
         ('editor-test', '0', 'Season 0', 0, 'locked')
  RETURNING edition_key, id
)
INSERT INTO test_ids SELECT 'edition-' || edition_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES
    (pg_temp.tid('edition-1'), 'regular', 'Regular Season', 'round_robin', 1,
     '{"diff_cap": -5, "blank_score": "zero", "game_winner": "lower", "pending_rule": "first_blank", "match_scoring": "games"}'),
    (pg_temp.tid('edition-1'), 'qualifier', 'Qualifier', 'bracket', 2,
     '{"tie_winner": "b", "score_required": "both"}'),
    (pg_temp.tid('edition-1'), 'stage-1', 'Stage 1', 'stroke', 3,
     '{"counting_rounds": 1, "blank_unplayed_total": true}'),
    (pg_temp.tid('edition-0'), 'regular', 'Regular Season', 'round_robin', 1,
     '{"game_winner": "lower", "pending_rule": "first_blank", "match_scoring": "games"}')
  RETURNING edition_id, stage_key, id
)
INSERT INTO test_ids
SELECT CASE WHEN edition_id = pg_temp.tid('edition-0') THEN 'locked-' ELSE '' END || 'stage-' || stage_key, id
FROM inserted;

INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
VALUES (pg_temp.tid('stage-stage-1'), '1-1', 'week-1', 1, '1-1'),
       (pg_temp.tid('stage-stage-1'), '1-2', 'week-1', 2, '1-2');

WITH inserted AS (
  INSERT INTO public.results_entrants (edition_id, name_key, display_name, sort_order)
  VALUES (pg_temp.tid('edition-1'), 'ava alpha', 'Ava Alpha', 1),
         (pg_temp.tid('edition-1'), 'blake bravo', 'Blake Bravo', 2),
         (pg_temp.tid('edition-1'), 'casey charlie', 'Casey Charlie', 3),
         (pg_temp.tid('edition-1'), 'drew delta', 'Drew Delta', 4),
         (pg_temp.tid('edition-0'), 'ava alpha', 'Ava Alpha', 1),
         (pg_temp.tid('edition-0'), 'blake bravo', 'Blake Bravo', 2)
  RETURNING edition_id, name_key, id
)
INSERT INTO test_ids
SELECT CASE WHEN edition_id = pg_temp.tid('edition-0') THEN 'locked-' ELSE '' END || split_part(name_key, ' ', 1), id
FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, group_key, slot)
  VALUES
    (pg_temp.tid('edition-1'), pg_temp.tid('stage-regular'), 'ava', pg_temp.tid('ava'), 'division-1', 1),
    (pg_temp.tid('edition-1'), pg_temp.tid('stage-regular'), 'blake', pg_temp.tid('blake'), 'division-1', 2),
    (pg_temp.tid('edition-1'), pg_temp.tid('stage-regular'), 'casey', pg_temp.tid('casey'), 'division-1', 3),
    (pg_temp.tid('edition-1'), pg_temp.tid('stage-regular'), 'drew', pg_temp.tid('drew'), 'division-1', 4),
    (pg_temp.tid('edition-1'), pg_temp.tid('stage-stage-1'), 'ava', pg_temp.tid('ava'), NULL, 1),
    (pg_temp.tid('edition-1'), pg_temp.tid('stage-stage-1'), 'blake', pg_temp.tid('blake'), NULL, 2)
  RETURNING stage_id, entry_key, id
)
INSERT INTO test_ids
SELECT 'entry-' || CASE WHEN stage_id = pg_temp.tid('stage-regular') THEN 'regular-' ELSE 'stroke-' END || entry_key, id
FROM inserted;

WITH pairs(match_key, sort_order, round_code, a_name, b_name) AS (VALUES
  ('ab', 1, NULL, 'ava', 'blake'), ('cd', 2, NULL, 'casey', 'drew'),
  ('ac', 3, NULL, 'ava', 'casey'), ('bd', 4, NULL, 'blake', 'drew'),
  ('ad', 5, NULL, 'ava', 'drew'), ('bc', 6, NULL, 'blake', 'casey'),
  ('tb', 7, 'tiebreak', 'ava', 'blake')
),
inserted AS (
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, round_code, group_key, a_entrant_id, b_entrant_id)
  SELECT pg_temp.tid('edition-1'), pg_temp.tid('stage-regular'), pairs.match_key, pairs.sort_order, pairs.round_code,
         CASE WHEN pairs.round_code IS NULL THEN 'division-1' END, pg_temp.tid(pairs.a_name), pg_temp.tid(pairs.b_name)
  FROM pairs
  RETURNING match_key, id
)
INSERT INTO test_ids SELECT 'match-' || match_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, round_code, a_entrant_id, b_entrant_id)
  VALUES (pg_temp.tid('edition-1'), pg_temp.tid('stage-qualifier'), 'q1', 1, 'R1', pg_temp.tid('ava'), pg_temp.tid('blake')),
         (pg_temp.tid('edition-0'), pg_temp.tid('locked-stage-regular'), 'x1', 1, NULL, pg_temp.tid('locked-ava'), pg_temp.tid('locked-blake'))
  RETURNING match_key, id
)
INSERT INTO test_ids SELECT 'match-' || match_key, id FROM inserted;

-- Ava beat Blake 2-1 before the tests start; Casey and Drew have one round.
INSERT INTO public.results_match_games (match_id, kind, game_number, score_a, score_b) VALUES
  (pg_temp.tid('match-ab'), 'round', 1, -3, -1),
  (pg_temp.tid('match-ab'), 'round', 2, -2, -4),
  (pg_temp.tid('match-ab'), 'round', 3, 0, 1),
  (pg_temp.tid('match-cd'), 'round', 1, -1, 2),
  (pg_temp.tid('match-bd'), 'round', 1, -2, 0),
  (pg_temp.tid('match-bd'), 'round', 2, -1, 0);

INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
VALUES (pg_temp.tid('edition-1'), pg_temp.tid('stage-stage-1'), pg_temp.tid('ava'), '1-1', -4);

-- ---------------------------------------------------------------------------
-- 1. Grants: authenticated may call, anon may not, the log stays private
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  signature text;
  api_role text;
  privilege_name text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.results_admin_editions(text)',
    'public.results_admin_edition(text,text)',
    'public.results_admin_actions(bigint,integer)',
    'public.results_admin_set_match_result(bigint,bigint,text,integer,integer,text,text,text,text)',
    'public.results_admin_set_match_games(bigint,bigint,jsonb)',
    'public.results_admin_set_stroke_rounds(bigint,jsonb)',
    'public.results_admin_set_entry_withdrawn(bigint,bigint,boolean)',
    'public.results_admin_set_entry_standings(bigint,bigint,integer,integer,text)',
    'public.results_admin_add_stroke_player(bigint,text)',
    'public.results_admin_set_edition_status(bigint,bigint,text)',
    'public.results_admin_set_edition_complete(bigint,bigint,boolean)',
    'public.results_admin_undo(uuid)'
  ] LOOP
    IF has_function_privilege('anon', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon can execute %', signature;
    END IF;
    IF NOT has_function_privilege('authenticated', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated cannot execute %', signature;
    END IF;
    IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=""']
            FROM pg_proc WHERE oid = signature::regprocedure) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER with an empty search path', signature;
    END IF;
  END LOOP;

  FOREACH signature IN ARRAY ARRAY[
    'private.results_set_row_version()',
    'private.results_touch_match_for_game()',
    'private.results_row_values(jsonb)',
    'private.results_json_integer(jsonb,text,bigint,bigint)',
    'private.results_clean_score_text(text,text)',
    'private.results_admin_edition_for_edit(bigint)',
    'private.results_match_side_name(public.results_matches,text)',
    'private.results_match_summary(public.results_matches)',
    'private.results_match_has_withdrawn_side(public.results_matches)',
    'private.results_validate_undo_match_state()',
    'private.results_guard_bracket_undo()',
    'private.results_scored_bracket_pairings(bigint)',
    'private.results_lock_bracket_pairings(bigint,bigint)',
    'private.results_check_scored_bracket_pairings(bigint,jsonb)',
    'private.results_admin_set_match_result(bigint,bigint,text,integer,integer,text,text,text,text)',
    'private.results_admin_set_match_games(bigint,bigint,jsonb)',
    'private.results_admin_set_entry_withdrawn(bigint,bigint,boolean)',
    'private.results_admin_undo(uuid)',
    'private.results_touch_bracket_dependents()',
    'private.results_admin_log(text,public.results_editions,text,uuid,text,text,jsonb,uuid)',
    'private.results_change(text,bigint,jsonb,jsonb)',
    'private.results_edition_completion(bigint)'
  ] LOOP
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(api_role, signature, 'EXECUTE') THEN
        RAISE EXCEPTION '% can execute the private helper %', api_role, signature;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
      IF has_table_privilege(api_role, 'private.results_admin_action_logs', privilege_name) THEN
        RAISE EXCEPTION '% holds % on the results admin log', api_role, privilege_name;
      END IF;
    END LOOP;
    IF has_sequence_privilege(api_role, 'private.results_row_version_seq', 'USAGE') THEN
      RAISE EXCEPTION '% can use the row version sequence', api_role;
    END IF;
    -- The new functions are the only write path: the tables stay closed.
    IF has_table_privilege(api_role, 'public.results_matches', 'UPDATE')
      OR has_table_privilege(api_role, 'public.results_stroke_rounds', 'INSERT') THEN
      RAISE EXCEPTION '% can write a results table directly', api_role;
    END IF;
  END LOOP;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'private.results_admin_action_logs'::regclass) THEN
    RAISE EXCEPTION 'row security is not enabled on the results admin log';
  END IF;
END;
$$;
\echo ok 1 - only authenticated may call the admin functions; helpers, log and tables stay closed

-- ---------------------------------------------------------------------------
-- 2. A signed-in non-admin, and an admin without a live session, are refused
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  statement text;
  before_count bigint := (SELECT count(*) FROM private.results_admin_action_logs);
  before_games jsonb := pg_temp.games(pg_temp.tid('match-ab'));
  session_user_id uuid;
  session_id uuid;
BEGIN
  FOR session_user_id, session_id IN VALUES
    ('10000000-0000-4000-8000-000000000002'::uuid, 'a0000000-0000-4000-8000-00000000ad02'::uuid),
    ('10000000-0000-4000-8000-000000000001'::uuid, 'a0000000-0000-4000-8000-00000000ffff'::uuid)
  LOOP
    PERFORM pg_temp.login(session_user_id, session_id);
    FOREACH statement IN ARRAY ARRAY[
      $q$SELECT public.results_admin_editions('editor-test')$q$,
      $q$SELECT public.results_admin_edition('editor-test', '1')$q$,
      format('SELECT public.results_admin_actions(%s, 10)', pg_temp.tid('edition-1')),
      format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void')$q$,
        pg_temp.tid('match-q1'), pg_temp.version('results_matches', pg_temp.tid('match-q1'))),
      format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$,
        pg_temp.tid('match-ab'), pg_temp.version('results_matches', pg_temp.tid('match-ab'))),
      format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "1-2", "expected_version": null, "score": 1}]')$q$,
        pg_temp.tid('stage-stage-1'), pg_temp.tid('ava')),
      format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, true)',
        pg_temp.tid('entry-regular-drew'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-drew'))),
      format('SELECT public.results_admin_set_entry_standings(%s, %s, 3, 1, NULL)',
        pg_temp.tid('entry-regular-drew'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-drew'))),
      format($q$SELECT public.results_admin_add_stroke_player(%s, 'Nobody New')$q$, pg_temp.tid('stage-stage-1')),
      format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'draft')$q$,
        pg_temp.tid('edition-1'), pg_temp.version('results_editions', pg_temp.tid('edition-1'))),
      format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
        pg_temp.tid('edition-1'), pg_temp.version('results_editions', pg_temp.tid('edition-1'))),
      $q$SELECT public.results_admin_undo(gen_random_uuid())$q$
    ] LOOP
      PERFORM pg_temp.refused(statement, '42501', 'non-admin or dead session: ' || left(statement, 60));
    END LOOP;
  END LOOP;

  -- The player's mutable profile claiming the admin's Discord ID changes nothing.
  UPDATE public.profiles SET discord_user_id = '990000000000000001'
  WHERE user_id = '10000000-0000-4000-8000-000000000002';
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000ad02');
  PERFORM pg_temp.refused($q$SELECT public.results_admin_edition('editor-test', '1')$q$, '42501',
    'spoofed profile Discord ID');

  IF (SELECT count(*) FROM private.results_admin_action_logs) <> before_count
    OR pg_temp.games(pg_temp.tid('match-ab')) <> before_games
    OR (SELECT status FROM public.results_editions WHERE id = pg_temp.tid('edition-1')) <> 'published'
  THEN
    RAISE EXCEPTION 'a refused call changed results or wrote a log row';
  END IF;
END;
$$;
\echo ok 2 - a signed-in non-admin, a spoofed profile and a dead session are refused and change nothing

-- ---------------------------------------------------------------------------
-- 3. Admin read: any status, full editor rows; the public read is unchanged
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  payload jsonb;
  editions jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  editions := pg_temp.call($q$SELECT public.results_admin_editions('editor-test')$q$);
  IF jsonb_array_length(editions) <> 2 OR editions->0->>'edition_key' <> '1' OR editions->1->>'status' <> 'locked' THEN
    RAISE EXCEPTION 'admin edition list is wrong: %', editions;
  END IF;

  payload := pg_temp.call($q$SELECT public.results_admin_edition('editor-test', '0')$q$);
  IF payload->'edition'->>'status' <> 'locked' OR (payload->'edition'->>'can_edit')::boolean
    OR jsonb_array_length(payload->'matches') <> 1 THEN
    RAISE EXCEPTION 'admin read of a locked edition is wrong: %', payload->'edition';
  END IF;
  IF public.published_tournament_results('editor-test', '0') IS NOT NULL THEN
    RAISE EXCEPTION 'the public read now shows a locked edition';
  END IF;

  payload := pg_temp.call($q$SELECT public.results_admin_edition('editor-test', '1')$q$);
  IF jsonb_array_length(payload->'matches') <> 8
    OR jsonb_array_length(payload->'match_games') <> 6
    OR jsonb_array_length(payload->'stage_entries') <> 6
    OR jsonb_array_length(payload->'stage_rounds') <> 2
    OR jsonb_array_length(payload->'stroke_rounds') <> 1
    OR jsonb_array_length(payload->'round_robin_standings') <> 4
    OR (payload->'matches'->0->>'row_version') IS NULL
    OR (payload->'stroke_rounds'->0->>'row_version') IS NULL
    OR (payload->'stage_entries'->0->>'row_version') IS NULL
  THEN
    RAISE EXCEPTION 'admin read is missing editor rows';
  END IF;
  IF pg_temp.call($q$SELECT public.results_admin_edition('editor-test', 'missing')$q$) IS NOT NULL THEN
    RAISE EXCEPTION 'admin read of a missing edition is not null';
  END IF;
END;
$$;
\echo ok 3 - the admin read returns any edition with row versions; the public read still hides locked editions

-- ---------------------------------------------------------------------------
-- 4. Games of a games-scored match: save, validate, refuse a stale version
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  match_id bigint := pg_temp.tid('match-ac');
  v0 bigint := pg_temp.version('results_matches', pg_temp.tid('match-ac'));
  saved jsonb;
  result record;
  log_row record;
  statement text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  -- Validation is refused before anything is written.
  FOREACH statement IN ARRAY ARRAY[
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '{"kind": "round"}')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": 1, "bogus": 1}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": 1.5}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": "3"}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 0, "score_a": 1}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": 1}, {"game_number": 1, "score_b": 2}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"kind": "hole", "game_number": 1, "score_a": 1}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": 5000}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a_text": 7}]')$q$, match_id, v0),
    format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a_text": "far too long for one cell"}]')$q$, match_id, v0)
  ] LOOP
    PERFORM pg_temp.refused(statement, '22023', 'invalid games: ' || right(statement, 70));
  END LOOP;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$, match_id, v0),
    '55000', 'clearing a match that has no games');

  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": -4, "score_b": -2}, {"game_number": 2, "score_a": -1, "score_b": -3},
      {"game_number": 3, "score_a": -2, "score_b": 0}]')$q$, match_id, v0));
  IF (saved->>'row_version')::bigint = v0 OR (saved->>'row_version')::bigint <> pg_temp.version('results_matches', match_id) THEN
    RAISE EXCEPTION 'saving games did not move the match version: %', saved;
  END IF;

  SELECT * INTO result FROM public.results_match_game_results WHERE results_match_game_results.match_id = pg_temp.tid('match-ac');
  IF result.games_won_a <> 2 OR result.games_won_b <> 1 OR result.result_a <> 'W' OR result.diff_a <> -2 OR result.is_pending THEN
    RAISE EXCEPTION 'saved games do not calculate: % % % %', result.games_won_a, result.games_won_b, result.result_a, result.diff_a;
  END IF;

  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.action_type <> 'match_games'
    OR log_row.actor_user_id <> '10000000-0000-4000-8000-000000000001'
    OR log_row.actor_discord_user_id <> '990000000000000001'
    OR log_row.actor_username <> 'Avery Admin'
    OR log_row.summary NOT LIKE 'Regular Season%Ava Alpha v Casey Charlie'
    OR jsonb_array_length(log_row.changes) <> 3
    OR log_row.changes->0->>'table' <> 'results_match_games'
    OR jsonb_typeof(log_row.changes->0->'before') <> 'null'
    OR (log_row.changes->0->'after'->>'score_a')::integer <> -4
  THEN
    RAISE EXCEPTION 'games audit row is wrong: % %', log_row.summary, log_row.changes;
  END IF;

  -- The edition is published: the public read shows the save at once.
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(public.published_tournament_results('editor-test', '1')->'match_game_results') AS item
    WHERE (item->>'match_id')::bigint = match_id AND (item->>'games_won_a')::integer = 2
  ) THEN
    RAISE EXCEPTION 'the published read does not show the saved games';
  END IF;

  -- A second editor still holding v0 is refused, and nothing changes.
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": 9, "score_b": 9}]')$q$, match_id, v0), 'PT409', 'stale games save');
  IF pg_temp.games(match_id) <> '[[1, -4, -2], [2, -1, -3], [3, -2, 0]]'::jsonb THEN
    RAISE EXCEPTION 'a stale games save changed the games: %', pg_temp.games(match_id);
  END IF;
  -- A write to a game by anyone else (the importer, say) also moves the match version.
  UPDATE public.results_match_games SET score_b = -3
  WHERE results_match_games.match_id = pg_temp.tid('match-ac') AND game_number = 1;
  IF pg_temp.version('results_matches', match_id) = (saved->>'row_version')::bigint THEN
    RAISE EXCEPTION 'a direct game write did not move the match version';
  END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$,
    match_id, saved->>'row_version'), 'PT409', 'save after another writer changed a game');

  -- Change one game, drop one, keep one; then clear the match.
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": -4, "score_b": -3}, {"game_number": 2, "score_a": 0, "score_b": -3}]')$q$,
    match_id, pg_temp.version('results_matches', match_id)));
  IF pg_temp.games(match_id) <> '[[1, -4, -3], [2, 0, -3]]'::jsonb
    OR (SELECT jsonb_array_length(changes) FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid) <> 2
  THEN
    RAISE EXCEPTION 'game update/delete did not apply or log exactly the changed rows';
  END IF;
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$,
    match_id, saved->>'row_version'));
  IF pg_temp.games(match_id) <> '[]'::jsonb
    OR NOT (SELECT is_pending FROM public.results_match_game_results WHERE results_match_game_results.match_id = pg_temp.tid('match-ac'))
  THEN
    RAISE EXCEPTION 'clearing the games did not make the match pending';
  END IF;

  -- The tiebreak match counts in wins and losses only.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": 2, "score_b": -1}]')$q$,
    pg_temp.tid('match-tb'), pg_temp.version('results_matches', pg_temp.tid('match-tb'))));
  IF (SELECT row(match_wins, match_losses, games_won, games_lost)::text FROM public.results_round_robin_standings
      WHERE stage_entry_id = pg_temp.tid('entry-regular-blake')) <> '(2,1,3,2)' THEN
    RAISE EXCEPTION 'tiebreak games counted wrongly for Blake: %', (
      SELECT row(match_wins, match_losses, games_won, games_lost)::text FROM public.results_round_robin_standings
      WHERE stage_entry_id = pg_temp.tid('entry-regular-blake'));
  END IF;
END;
$$;
\echo ok 4 - games save, validate, calculate, show on the published page, and refuse a stale version

-- ---------------------------------------------------------------------------
-- 5. Match result fields, and void with its games removed
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  q1 bigint := pg_temp.tid('match-q1');
  ab bigint := pg_temp.tid('match-ab');
  saved jsonb;
  state record;
  statement text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  FOREACH statement IN ARRAY ARRAY[
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'won')$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'forfeit')$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 1, 0, NULL, NULL, 'a')$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 1, 0, NULL, NULL, NULL, 'c')$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 1000, 0)$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void', 1, 0)$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', NULL, NULL, 'way too long for a score cell')$q$, q1, pg_temp.version('results_matches', q1)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 2, 1)$q$, ab, pg_temp.version('results_matches', ab)),
    format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal')$q$, -1, 1)
  ] LOOP
    PERFORM pg_temp.refused(statement, '22023', 'invalid match result: ' || right(statement, 60));
  END LOOP;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal')$q$,
    q1, pg_temp.version('results_matches', q1)), '55000', 'a match result with no change');

  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 3, 1)$q$,
    q1, pg_temp.version('results_matches', q1)));
  SELECT * INTO state FROM public.results_bracket_state(pg_temp.tid('edition-1')) WHERE match_id = q1;
  IF state.status <> 'played' OR state.winner_side <> 'a' THEN
    RAISE EXCEPTION 'recorded bracket score did not decide the match: % %', state.status, state.winner_side;
  END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 0, 3)$q$,
    q1, (saved->>'row_version')::bigint - 1), 'PT409', 'stale match result');

  -- Forfeit with typed text and a winner override, then clear everything.
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'forfeit', NULL, NULL, ' F ', 'W', 'a', 'b')$q$,
    q1, saved->>'row_version'));
  IF (SELECT row(outcome, forfeit_side, winner_override, score_a, score_a_text, score_b_text)::text
      FROM public.results_matches WHERE id = q1) <> '(forfeit,a,b,,F,W)' THEN
    RAISE EXCEPTION 'forfeit fields were not stored as given';
  END IF;
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal')$q$, q1, saved->>'row_version'));
  SELECT * INTO state FROM public.results_bracket_state(pg_temp.tid('edition-1')) WHERE match_id = q1;
  IF state.status <> 'pending' THEN
    RAISE EXCEPTION 'clearing the match result did not make it pending: %', state.status;
  END IF;

  -- Voiding a games-scored match removes its games in the same action.
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void')$q$,
    ab, pg_temp.version('results_matches', ab)));
  IF pg_temp.games(ab) <> '[]'::jsonb
    OR NOT (SELECT is_void FROM public.results_match_game_results WHERE match_id = ab)
    OR (SELECT jsonb_array_length(changes) FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid) <> 4
  THEN
    RAISE EXCEPTION 'void did not remove and log the games';
  END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": 1}]')$q$,
    ab, saved->>'row_version'), '55000', 'games on a void match');

  -- Undo brings back the outcome and all three games with their ids.
  saved := pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF pg_temp.games(ab) <> '[[1, -3, -1], [2, -2, -4], [3, 0, 1]]'::jsonb
    OR (SELECT outcome FROM public.results_matches WHERE id = ab) <> 'normal'
    OR (SELECT result_a FROM public.results_match_game_results WHERE match_id = ab) <> 'W'
  THEN
    RAISE EXCEPTION 'undo of a void did not restore the match: %', pg_temp.games(ab);
  END IF;
END;
$$;

SAVEPOINT undo_match_state;
DO $$
DECLARE
  ab bigint := pg_temp.tid('match-ab');
  ava bigint := pg_temp.tid('entry-regular-ava');
  original_games jsonb := pg_temp.games(ab);
  void_action uuid;
  withdrawal_action uuid;
  clear_action uuid;
BEGIN
  IF jsonb_array_length(original_games) = 0 THEN RAISE EXCEPTION 'expected a scored match'; END IF;

  -- The withdrawal skips a match that is already void. Its earlier action
  -- still matches the recorded rows but can no longer safely restore them.
  void_action := (pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void')$q$,
    ab, pg_temp.version('results_matches', ab)))->>'action_id')::uuid;
  withdrawal_action := (pg_temp.call(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, true)',
    ava, pg_temp.version('results_stage_entries', ava)))->>'action_id')::uuid;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', void_action), '55000', 'undo void after withdrawal');
  IF pg_temp.games(ab) <> '[]'::jsonb OR (SELECT outcome FROM public.results_matches WHERE id = ab) <> 'void'
    OR NOT (SELECT withdrawn FROM public.results_stage_entries WHERE id = ava)
    OR EXISTS (SELECT 1 FROM private.results_admin_action_logs WHERE target_action_id = void_action)
  THEN RAISE EXCEPTION 'refused void undo changed the match, withdrawal or audit history'; END IF;

  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', withdrawal_action));
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', void_action));
  IF pg_temp.games(ab) <> original_games THEN RAISE EXCEPTION 'expected the scored match back'; END IF;

  -- Undoing a clearance changes only game rows. Its parent may since have been voided.
  clear_action := (pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$,
    ab, pg_temp.version('results_matches', ab)))->>'action_id')::uuid;
  void_action := (pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void')$q$,
    ab, pg_temp.version('results_matches', ab)))->>'action_id')::uuid;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', clear_action), '55000', 'undo game clearance after void');
  IF pg_temp.games(ab) <> '[]'::jsonb OR (SELECT outcome FROM public.results_matches WHERE id = ab) <> 'void'
    OR EXISTS (SELECT 1 FROM private.results_admin_action_logs WHERE target_action_id = clear_action)
  THEN RAISE EXCEPTION 'refused game undo changed the match or audit history'; END IF;

  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', void_action));
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', clear_action));
  IF pg_temp.games(ab) <> original_games THEN RAISE EXCEPTION 'expected the cleared games back'; END IF;
END;
$$;
ROLLBACK TO SAVEPOINT undo_match_state;

SAVEPOINT bracket_edit_versions;
DO $$
DECLARE
  qualifier bigint := pg_temp.tid('match-q1');
  game_feeder bigint := pg_temp.tid('match-ab');
  semifinal bigint;
  final_match bigint;
  first_version bigint;
  final_version bigint;
  unrelated_version bigint := pg_temp.version('results_matches', pg_temp.tid('match-cd'));
BEGIN
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 3, 1)$q$,
    qualifier, pg_temp.version('results_matches', qualifier)));
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order,
    a_from_match_id, a_from_outcome, b_from_match_id, b_from_outcome)
  VALUES (pg_temp.tid('edition-1'), pg_temp.tid('stage-qualifier'), 'semi', 2,
    qualifier, 'winner', game_feeder, 'loser')
  RETURNING id, row_version INTO semifinal, first_version;
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order,
    a_from_match_id, a_from_outcome, b_from_match_id, b_from_outcome)
  VALUES (pg_temp.tid('edition-1'), pg_temp.tid('stage-qualifier'), 'final', 3,
    semifinal, 'winner', qualifier, 'loser')
  RETURNING id, row_version INTO final_match, final_version;
  IF (SELECT b_entrant_id FROM public.results_bracket_state(pg_temp.tid('edition-1')) WHERE match_id = final_match)
    IS DISTINCT FROM pg_temp.tid('blake') THEN RAISE EXCEPTION 'expected Blake in the final'; END IF;

  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 1, 3)$q$,
    qualifier, pg_temp.version('results_matches', qualifier)));
  IF (SELECT b_entrant_id FROM public.results_bracket_state(pg_temp.tid('edition-1')) WHERE match_id = final_match)
    IS DISTINCT FROM pg_temp.tid('ava') THEN RAISE EXCEPTION 'feeder did not change the finalist'; END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 3, 0)$q$,
    semifinal, first_version), 'PT409', 'stale semifinal score after a feeder change');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number":1,"score_a":1,"score_b":2}]')$q$,
    final_match, final_version), 'PT409', 'stale final games after an indirect feeder change');
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 3, 0)$q$,
    final_match, pg_temp.version('results_matches', final_match)));

  -- Game edits also change a feeder version even without writing its outcome.
  first_version := pg_temp.version('results_matches', semifinal);
  final_version := pg_temp.version('results_matches', final_match);
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$,
    game_feeder, pg_temp.version('results_matches', game_feeder)));
  IF pg_temp.version('results_matches', semifinal) = first_version
    OR pg_temp.version('results_matches', final_match) = final_version
    OR pg_temp.version('results_matches', pg_temp.tid('match-cd')) <> unrelated_version
  THEN RAISE EXCEPTION 'game edit did not invalidate exactly its dependent bracket'; END IF;
END;
$$;
ROLLBACK TO SAVEPOINT bracket_edit_versions;
\echo ok 5 - match results validate, decide the bracket, refuse a stale version, and void removes games undoably

-- ---------------------------------------------------------------------------
-- 6. Stroke rounds: enter, change, clear, all-or-nothing
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  stage_id bigint := pg_temp.tid('stage-stage-1');
  ava bigint := pg_temp.tid('ava');
  blake bigint := pg_temp.tid('blake');
  ava_round bigint := (SELECT id FROM public.results_stroke_rounds WHERE entrant_id = pg_temp.tid('ava') AND round_key = '1-1');
  ava_version bigint;
  saved jsonb;
  statement text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');
  ava_version := pg_temp.version('results_stroke_rounds', ava_round);

  FOREACH statement IN ARRAY ARRAY[
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[]')$q$, stage_id),
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "9-9", "expected_version": null, "score": 1}]')$q$, stage_id, blake),
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": 1}]')$q$, stage_id, pg_temp.tid('casey')),
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": 500}]')$q$, stage_id, blake),
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": 1, "note": "x"}]')$q$, stage_id, blake),
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": 1}, {"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": 2}]')$q$, stage_id, blake, blake),
    format($q$SELECT public.results_admin_set_stroke_rounds(%s, '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": 1}]')$q$, pg_temp.tid('stage-regular'), blake)
  ] LOOP
    PERFORM pg_temp.refused(statement, '22023', 'invalid stroke change: ' || right(statement, 70));
  END LOOP;

  -- One stale cell refuses the whole save: Blake's valid cell is not written either.
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": -2},
      {"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": -6}]')$q$, stage_id, blake, ava),
    'PT409', 'a blank cell that is no longer blank');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "1-1", "expected_version": %s, "score": -6}]')$q$, stage_id, ava, ava_version - 1),
    'PT409', 'a stale round version');
  IF EXISTS (SELECT 1 FROM public.results_stroke_rounds WHERE entrant_id = blake) THEN
    RAISE EXCEPTION 'a refused stroke save wrote a round';
  END IF;

  saved := pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": -2},
      {"entrant_id": %s, "round_key": "1-2", "expected_version": null, "score": 0},
      {"entrant_id": %s, "round_key": "1-1", "expected_version": %s, "score": -6}]')$q$,
    stage_id, blake, blake, ava, ava_version));
  IF jsonb_array_length(saved->'cells') <> 3
    OR (SELECT total FROM public.results_stroke_player_totals WHERE entrant_id = blake AND results_stroke_player_totals.stage_id = pg_temp.tid('stage-stage-1')) <> -2
    OR (SELECT total FROM public.results_stroke_player_totals WHERE entrant_id = ava AND results_stroke_player_totals.stage_id = pg_temp.tid('stage-stage-1')) <> -6
    OR (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
      <> 'Stage 1 · 3 round scores (Ava Alpha, Blake Bravo)'
  THEN
    RAISE EXCEPTION 'stroke save did not apply: % %', saved, (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid);
  END IF;

  -- Clear Blake's 1-2 (an even-par 0 is a real round until cleared).
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "1-2", "expected_version": %s, "score": null}]')$q$,
    stage_id, blake, saved->'cells'->1->>'row_version'));
  IF EXISTS (SELECT 1 FROM public.results_stroke_rounds WHERE entrant_id = blake AND round_key = '1-2') THEN
    RAISE EXCEPTION 'clearing a round left a row';
  END IF;

  -- Undo restores the cleared round with its original id.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF (SELECT score FROM public.results_stroke_rounds WHERE entrant_id = blake AND round_key = '1-2') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'undo did not restore the cleared round';
  END IF;
END;
$$;
\echo ok 6 - stroke rounds enter, change and clear together, and one stale cell refuses the whole save

-- ---------------------------------------------------------------------------
-- 7. Withdraw and reinstate (decision 7)
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  withdraw_blake uuid;
  withdraw_drew uuid;
  standing record;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, true)',
    pg_temp.tid('entry-stroke-ava'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-stroke-ava'))),
    '22023', 'withdrawal outside a games round robin');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, false)',
    pg_temp.tid('entry-regular-drew'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-drew'))),
    '55000', 'reinstating an active player');

  -- Drew withdraws first (voiding Blake v Drew), then Blake, who has played Ava twice (a 2-1 loss and the
  -- tiebreak win).
  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, true)',
    pg_temp.tid('entry-regular-drew'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-drew'))));
  withdraw_drew := (saved->>'action_id')::uuid;
  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, true)',
    pg_temp.tid('entry-regular-blake'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-blake'))));
  withdraw_blake := (saved->>'action_id')::uuid;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', withdraw_drew),
    '55000', 'restoring a match while its other player is withdrawn');
  IF (SELECT outcome FROM public.results_matches WHERE id = pg_temp.tid('match-bd')) <> 'void' THEN
    RAISE EXCEPTION 'refused undo restored a match with a withdrawn player';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, false)',
    pg_temp.tid('entry-regular-blake'), (saved->>'row_version')::bigint - 1), 'PT409', 'stale withdrawal');

  IF EXISTS (
    SELECT 1 FROM public.results_matches
    WHERE stage_id = pg_temp.tid('stage-regular')
      AND pg_temp.tid('blake') IN (a_entrant_id, b_entrant_id)
      AND (outcome <> 'void' OR winner_override IS NOT NULL OR num_nonnulls(score_a, score_b) > 0)
  ) OR EXISTS (
    SELECT 1 FROM public.results_match_games AS game JOIN public.results_matches AS match ON match.id = game.match_id
    WHERE pg_temp.tid('blake') IN (match.a_entrant_id, match.b_entrant_id)
  ) THEN
    RAISE EXCEPTION 'a withdrawn player kept a match that is not void, or a game row';
  END IF;
  SELECT * INTO standing FROM public.results_round_robin_standings WHERE stage_entry_id = pg_temp.tid('entry-regular-blake');
  IF NOT standing.withdrawn OR standing.matches_played <> 0 OR standing.games_won <> 0 THEN
    RAISE EXCEPTION 'withdrawn standings row counts something';
  END IF;
  SELECT * INTO standing FROM public.results_round_robin_standings WHERE stage_entry_id = pg_temp.tid('entry-regular-ava');
  IF standing.matches_played <> 0 OR standing.match_wins <> 0 THEN
    RAISE EXCEPTION 'Ava still counts a match against a withdrawn player: % played', standing.matches_played;
  END IF;
  IF (saved->>'matches_changed')::integer <> 3 THEN
    RAISE EXCEPTION 'Blake''s withdrawal changed % matches, expected 3 (ab, bc, tb; bd was already void)', saved->>'matches_changed';
  END IF;

  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[{"game_number": 1, "score_a": 1}]')$q$,
    pg_temp.tid('match-bc'), pg_temp.version('results_matches', pg_temp.tid('match-bc'))), '55000', 'games for a withdrawn player');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal')$q$,
    pg_temp.tid('match-bc'), pg_temp.version('results_matches', pg_temp.tid('match-bc'))), '55000', 'un-voiding a withdrawn player''s match');

  -- Reinstating Blake reopens the matches against active players; Blake v Drew stays void.
  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_withdrawn(%s, %s, false)',
    pg_temp.tid('entry-regular-blake'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-blake'))));
  IF (SELECT string_agg(match_key || ':' || outcome, ',' ORDER BY sort_order) FROM public.results_matches
      WHERE stage_id = pg_temp.tid('stage-regular') AND pg_temp.tid('blake') IN (a_entrant_id, b_entrant_id))
    <> 'ab:normal,bd:void,bc:normal,tb:normal'
    OR NOT (SELECT is_pending FROM public.results_match_game_results WHERE match_id = pg_temp.tid('match-ab'))
  THEN
    RAISE EXCEPTION 'reinstatement left the wrong outcomes';
  END IF;

  -- The withdrawal cannot be undone now: its rows have moved on.
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_undo(%L)$q$, withdraw_blake), '55000',
    'undo of a withdrawal whose rows changed');
  -- Undo the reinstatement, then the withdrawal: Blake's games come back.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, withdraw_blake));
  IF pg_temp.games(pg_temp.tid('match-ab')) <> '[[1, -3, -1], [2, -2, -4], [3, 0, 1]]'::jsonb
    OR pg_temp.games(pg_temp.tid('match-tb')) <> '[[1, 2, -1]]'::jsonb
    OR pg_temp.games(pg_temp.tid('match-bd')) <> '[]'::jsonb
    OR (SELECT withdrawn FROM public.results_stage_entries WHERE id = pg_temp.tid('entry-regular-blake'))
    OR (SELECT outcome FROM public.results_matches WHERE id = pg_temp.tid('match-bd')) <> 'void'
  THEN
    RAISE EXCEPTION 'undoing the withdrawal did not restore Blake''s results';
  END IF;
END;
$$;
\echo ok 7 - withdrawal voids every match with no games, blocks edits, reinstates, and undoes in order

-- ---------------------------------------------------------------------------
-- 8. Edition status, locked editions and the undo rules
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  edition_id bigint := pg_temp.tid('edition-1');
  archive_id bigint := pg_temp.tid('edition-0');
  v0 bigint := pg_temp.version('results_editions', pg_temp.tid('edition-1'));
  saved jsonb;
  draft_action uuid;
  games_action uuid;
  undo_action uuid;
  actions jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  -- A games action to undo later (Ava v Casey; both still active).
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": -1, "score_b": 0}]')$q$,
    pg_temp.tid('match-ac'), pg_temp.version('results_matches', pg_temp.tid('match-ac'))));
  games_action := (saved->>'action_id')::uuid;

  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'archived')$q$, edition_id, v0),
    '22023', 'unknown status');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'locked')$q$, edition_id, v0),
    '22023', 'editions are no longer locked');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'published')$q$, edition_id, v0),
    '55000', 'status unchanged');
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'draft')$q$, edition_id, v0));
  draft_action := (saved->>'action_id')::uuid;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'published')$q$, edition_id, v0),
    'PT409', 'stale status change');

  -- Draft: the admin read still returns it, the public read does not, and it stays editable.
  IF public.published_tournament_results('editor-test', '1') IS NOT NULL
    OR pg_temp.call($q$SELECT public.results_admin_edition('editor-test', '1')$q$)->'edition'->>'status' <> 'draft'
    OR NOT (pg_temp.call($q$SELECT public.results_admin_edition('editor-test', '1')$q$)->'edition'->>'can_edit')::boolean
  THEN
    RAISE EXCEPTION 'draft visibility is wrong';
  END IF;

  -- An edition locked before locking was retired still refuses edits until it is published again.
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void')$q$,
    pg_temp.tid('match-x1'), pg_temp.version('results_matches', pg_temp.tid('match-x1'))), '55000', 'edit in the locked archive');
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_edition_status(%s, %s, 'published')$q$,
    archive_id, pg_temp.version('results_editions', archive_id)));
  actions := pg_temp.call(format('SELECT public.results_admin_actions(%s, 50)', archive_id));
  IF actions->0->>'action_type' <> 'edition_status' OR NOT (actions->0->>'can_undo')::boolean THEN
    RAISE EXCEPTION 'unlocking the archive is not offered for undo: %', actions->0;
  END IF;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'void')$q$,
    pg_temp.tid('match-x1'), pg_temp.version('results_matches', pg_temp.tid('match-x1'))));

  -- Undo the draft change, then the games action; neither undo can itself be undone, and each runs once.
  undo_action := (pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, draft_action))->>'action_id')::uuid;
  IF (SELECT status FROM public.results_editions WHERE id = edition_id) <> 'published' THEN
    RAISE EXCEPTION 'undo of the draft change did not publish the edition again';
  END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_undo(%L)$q$, draft_action), '55000', 'second undo');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_undo(%L)$q$, undo_action), '55000', 'undo of an undo');
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, games_action));
  IF pg_temp.games(pg_temp.tid('match-ac')) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'undo of the games action did not restore the cleared match: %', pg_temp.games(pg_temp.tid('match-ac'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS log
    WHERE log.id = draft_action AND log.undone_by_action_id = undo_action AND log.undone_at IS NOT NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS log
    WHERE log.id = undo_action AND log.action_type = 'undo' AND log.target_action_id = draft_action
      AND log.actor_discord_user_id = '990000000000000001'
      AND log.changes->0->'before'->>'status' = 'draft' AND log.changes->0->'after'->>'status' = 'published'
  ) THEN
    RAISE EXCEPTION 'undo audit rows are incomplete';
  END IF;
END;
$$;
\echo ok 8 - status changes are versioned; locking is refused; a locked archive edits only once published; undo runs once and is audited

-- ---------------------------------------------------------------------------
-- 9. Undo refuses rows that changed after the action, and restores nothing
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  first_action uuid;
  match_id bigint := pg_temp.tid('match-bc');
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  first_action := (pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": -2, "score_b": 1}, {"game_number": 2, "score_a": -3, "score_b": 0}]')$q$,
    match_id, pg_temp.version('results_matches', match_id)))->>'action_id')::uuid;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": -2, "score_b": 1}, {"game_number": 2, "score_a": -3, "score_b": 4}]')$q$,
    match_id, pg_temp.version('results_matches', match_id)));

  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_undo(%L)$q$, first_action), '55000',
    'undo after a later edit to the same game');
  IF pg_temp.games(match_id) <> '[[1, -2, 1], [2, -3, 4]]'::jsonb
    OR (SELECT undone_at FROM private.results_admin_action_logs WHERE id = first_action) IS NOT NULL
  THEN
    RAISE EXCEPTION 'a refused undo restored or marked something';
  END IF;
  PERFORM pg_temp.refused($q$SELECT public.results_admin_undo('00000000-0000-4000-8000-000000000000')$q$, '55000',
    'undo of an unknown action');
END;
$$;
\echo ok 9 - undo applies only while the rows still hold the logged values

-- ---------------------------------------------------------------------------
-- 10. Marking a stroke-play event complete
-- ---------------------------------------------------------------------------

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('editor-stroke', 'Editor test stroke event', 'tournament');

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('editor-stroke', '2026', 'Stroke 2026', 2026, 'published')
  RETURNING id
)
INSERT INTO test_ids SELECT 'stroke-edition', id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (pg_temp.tid('stroke-edition'), 'opening', 'Opening', 'stroke', 1, '{"counting_rounds": 1}'),
         (pg_temp.tid('stroke-edition'), 'final', 'Final', 'stroke', 2, '{"counting_rounds": 2}')
  RETURNING stage_key, id
)
INSERT INTO test_ids SELECT 'stroke-stage-' || stage_key, id FROM inserted;

INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
VALUES (pg_temp.tid('stroke-stage-opening'), 'o1', NULL, 1, 'O1'),
       (pg_temp.tid('stroke-stage-final'), 'f1', NULL, 1, 'F1'),
       (pg_temp.tid('stroke-stage-final'), 'f2', NULL, 2, 'F2');

WITH inserted AS (
  INSERT INTO public.results_entrants (edition_id, name_key, display_name, sort_order)
  VALUES (pg_temp.tid('stroke-edition'), 'ellis echo', 'Ellis Echo', 1),
         (pg_temp.tid('stroke-edition'), 'finley foxtrot', 'Finley Foxtrot', 2)
  RETURNING name_key, id
)
INSERT INTO test_ids SELECT 'stroke-' || split_part(name_key, ' ', 1), id FROM inserted;

INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, slot)
SELECT pg_temp.tid('stroke-edition'), pg_temp.tid('stroke-stage-' || stage_key), player, pg_temp.tid('stroke-' || player), slot
FROM (VALUES ('opening', 'ellis', 1), ('opening', 'finley', 2), ('final', 'ellis', 1), ('final', 'finley', 2))
  AS entry(stage_key, player, slot);

DO $$
DECLARE
  edition_id bigint := pg_temp.tid('stroke-edition');
  ellis bigint := pg_temp.tid('stroke-ellis');
  opening bigint := pg_temp.tid('stroke-stage-opening');
  final_stage bigint := pg_temp.tid('stroke-stage-final');
  saved jsonb;
  payload jsonb;
  mark_action uuid;
  log_row record;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  -- An edition with matches is finished by its matches, not by a mark.
  payload := pg_temp.call($q$SELECT public.results_admin_edition('editor-test', '1')$q$);
  IF (payload->'edition'->'completion'->>'eligible')::boolean THEN
    RAISE EXCEPTION 'a match edition is offered completion: %', payload->'edition'->'completion';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    pg_temp.tid('edition-1'), pg_temp.version('results_editions', pg_temp.tid('edition-1'))), '55000', 'mark a match edition');

  -- Not ready until every stage has a score and the last round of the last stage has one.
  payload := pg_temp.call($q$SELECT public.results_admin_edition('editor-stroke', '2026')$q$);
  IF payload->'edition'->'completion' <> '{"eligible": true, "ready": false, "reason": "Opening has no scores yet."}'::jsonb
    OR payload->'edition'->>'completed_at' IS NOT NULL
  THEN
    RAISE EXCEPTION 'empty stroke event readiness is wrong: %', payload->'edition';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    edition_id, pg_temp.version('results_editions', edition_id)), '55000', 'mark an event with no scores');

  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "o1", "expected_version": null, "score": -2}]')$q$, opening, ellis));
  IF pg_temp.call($q$SELECT public.results_admin_edition('editor-stroke', '2026')$q$)->'edition'->'completion'->>'reason'
    <> 'Final has no scores yet.' THEN
    RAISE EXCEPTION 'readiness ignores the empty final stage';
  END IF;

  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "f1", "expected_version": null, "score": -3}]')$q$, final_stage, ellis));
  IF pg_temp.call($q$SELECT public.results_admin_edition('editor-stroke', '2026')$q$)->'edition'->'completion'->>'reason'
    <> 'No one has a score in the last round of Final (F2) yet.' THEN
    RAISE EXCEPTION 'readiness ignores the unplayed last round';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    edition_id, pg_temp.version('results_editions', edition_id)), '55000', 'mark before the last round');

  -- One score in the last round is enough; Finley's blanks do not block it.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "f2", "expected_version": null, "score": -1}]')$q$, final_stage, ellis));
  IF NOT (pg_temp.call($q$SELECT public.results_admin_edition('editor-stroke', '2026')$q$)->'edition'->'completion'->>'ready')::boolean THEN
    RAISE EXCEPTION 'a played-out event is not ready';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    edition_id, pg_temp.version('results_editions', edition_id) - 1), 'PT409', 'stale completion');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_edition_complete(%s, %s, false)',
    edition_id, pg_temp.version('results_editions', edition_id)), '55000', 'reopen an open event');

  saved := pg_temp.call(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    edition_id, pg_temp.version('results_editions', edition_id)));
  mark_action := (saved->>'action_id')::uuid;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = mark_action;
  IF saved->>'completed_at' IS NULL
    OR (SELECT completed_at FROM public.results_editions WHERE id = edition_id) IS NULL
    OR (saved->>'row_version')::bigint <> pg_temp.version('results_editions', edition_id)
    OR log_row.action_type <> 'edition_completion' OR log_row.summary <> 'Stroke 2026 · marked complete'
    OR log_row.actor_discord_user_id <> '990000000000000001'
    OR log_row.changes->0->'before'->>'completed_at' IS NOT NULL
    OR log_row.changes->0->'after'->>'completed_at' IS NULL
  THEN
    RAISE EXCEPTION 'marking complete is wrong: % / %', saved, to_jsonb(log_row);
  END IF;
  IF pg_temp.call($q$SELECT public.results_admin_editions('editor-stroke')$q$)->0->>'completed_at' IS NULL THEN
    RAISE EXCEPTION 'the edition list does not show completion';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    edition_id, pg_temp.version('results_editions', edition_id)), '55000', 'mark twice');

  -- Completion locks nothing: a score can still be corrected.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "o1", "expected_version": %s, "score": -1}]')$q$, opening, ellis,
    (SELECT row_version FROM public.results_stroke_rounds WHERE stage_id = opening AND entrant_id = ellis AND round_key = 'o1')));

  -- Undo reopens it; marking again and reopening by hand both work and are logged.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, mark_action));
  IF (SELECT completed_at FROM public.results_editions WHERE id = edition_id) IS NOT NULL THEN
    RAISE EXCEPTION 'undo did not reopen the event';
  END IF;
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_edition_complete(%s, %s, true)',
    edition_id, pg_temp.version('results_editions', edition_id)));
  saved := pg_temp.call(format('SELECT public.results_admin_set_edition_complete(%s, %s, false)',
    edition_id, pg_temp.version('results_editions', edition_id)));
  IF saved->>'completed_at' IS NOT NULL
    OR (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid) <> 'Stroke 2026 · reopened'
  THEN
    RAISE EXCEPTION 'reopening is wrong: %', saved;
  END IF;
END;
$$;
\echo ok 10 - a stroke event is marked complete only once its last round has a score; completion locks nothing and undoes

-- ---------------------------------------------------------------------------
-- 11. Games kept beside a match score (Masters, Championship, Lightning Cup)
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  q1 bigint := pg_temp.tid('match-q1');
  before_match public.results_matches%ROWTYPE;
  saved jsonb;
  games_action uuid;
  payload jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');
  SELECT * INTO before_match FROM public.results_matches WHERE id = q1;

  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 2, 1)$q$,
    q1, before_match.row_version));

  -- The games are detail: a typed "-" round and a sudden death are kept as given.
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"game_number": 1, "score_a": -3, "score_b": -2}]')$q$, q1, before_match.row_version), 'PT409', 'stale games beside a score');
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s,
    '[{"kind": "round", "game_number": 1, "score_a": -3, "score_b": -2},
      {"kind": "round", "game_number": 2, "score_a": null, "score_b": null, "score_a_text": " - ", "score_b_text": "-"},
      {"kind": "sudden_death", "game_number": 1, "score_a": 4, "score_b": 3}]')$q$, q1, saved->>'row_version'));
  games_action := (saved->>'action_id')::uuid;

  IF (SELECT count(*) FROM public.results_match_games WHERE match_id = q1) <> 3
    OR (SELECT score_a_text || score_b_text FROM public.results_match_games
        WHERE match_id = q1 AND kind = 'round' AND game_number = 2) <> '--'
    OR (SELECT (score_a, score_b) FROM public.results_matches WHERE id = q1) <> (2, 1)
    OR (saved->>'row_version')::bigint <> pg_temp.version('results_matches', q1)
    OR (SELECT winner_side FROM public.results_bracket_state(pg_temp.tid('edition-1')) WHERE match_id = q1) <> 'a'
    OR (SELECT action_type FROM private.results_admin_action_logs WHERE id = games_action) <> 'match_games'
  THEN
    RAISE EXCEPTION 'games beside a match score did not save as detail: %', saved;
  END IF;

  -- The published page receives them with the score it already showed.
  payload := public.published_tournament_results('editor-test', '1');
  IF (SELECT count(*) FROM jsonb_array_elements(payload->'match_games') AS game
      WHERE (game->>'match_id')::bigint = q1) <> 3 THEN
    RAISE EXCEPTION 'the published read does not carry the games of a scored match';
  END IF;

  -- Undo removes the games and leaves the score; undoing puts the match back.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, games_action));
  IF (SELECT count(*) FROM public.results_match_games WHERE match_id = q1) <> 0
    OR (SELECT (score_a, score_b) FROM public.results_matches WHERE id = q1) <> (2, 1)
  THEN
    RAISE EXCEPTION 'undo of the games changed more than the games';
  END IF;
  PERFORM pg_temp.call(format(
    'SELECT public.results_admin_set_match_result(%s, %s, %L, %L, %L, %L, %L, %L, %L)',
    q1, pg_temp.version('results_matches', q1), before_match.outcome, before_match.score_a, before_match.score_b,
    before_match.score_a_text, before_match.score_b_text, before_match.forfeit_side, before_match.winner_override));
END;
$$;
\echo ok 11 - games save beside a match score as detail, keep typed text, reach the published page, and undo

-- ---------------------------------------------------------------------------
-- 12. Typed group standings (World Cup groups)
-- ---------------------------------------------------------------------------

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('editor-cup', 'Editor test cup', 'tournament');

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('editor-cup', '2026', 'Cup 2026', 2026, 'published')
  RETURNING id
)
INSERT INTO test_ids SELECT 'cup-edition', id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (pg_temp.tid('cup-edition'), 'groups', 'Group stage', 'round_robin', 1, '{"standings": "typed"}')
  RETURNING id
)
INSERT INTO test_ids SELECT 'cup-stage-groups', id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
  VALUES (pg_temp.tid('cup-edition'), 'kestrels', 'Kestrels', 1),
         (pg_temp.tid('cup-edition'), 'herons', 'Herons', 2)
  RETURNING team_key, id
)
INSERT INTO test_ids SELECT 'cup-team-' || team_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, team_id, group_key, slot)
  VALUES (pg_temp.tid('cup-edition'), pg_temp.tid('cup-stage-groups'), 'kestrels', pg_temp.tid('cup-team-kestrels'), 'A', 1),
         (pg_temp.tid('cup-edition'), pg_temp.tid('cup-stage-groups'), 'herons', pg_temp.tid('cup-team-herons'), 'A', 2)
  RETURNING entry_key, id
)
INSERT INTO test_ids SELECT 'cup-entry-' || entry_key, id FROM inserted;

DO $$
DECLARE
  entry_id bigint := pg_temp.tid('cup-entry-kestrels');
  v0 bigint := pg_temp.version('results_stage_entries', pg_temp.tid('cup-entry-kestrels'));
  saved jsonb;
  payload jsonb;
  log_row record;
  statement text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  FOREACH statement IN ARRAY ARRAY[
    format('SELECT public.results_admin_set_entry_standings(%s, %s, 10000, 0, NULL)', entry_id, v0),
    format('SELECT public.results_admin_set_entry_standings(%s, %s, 3, -10000, NULL)', entry_id, v0),
    format($q$SELECT public.results_admin_set_entry_standings(%s, %s, 3, 1, 'a record far too long to be one')$q$, entry_id, v0),
    format('SELECT public.results_admin_set_entry_standings(%s, NULL, 3, 1, NULL)', entry_id),
    format('SELECT public.results_admin_set_entry_standings(-1, %s, 3, 1, NULL)', v0),
    -- Standings calculated from matches are not typed over.
    format('SELECT public.results_admin_set_entry_standings(%s, %s, 3, 1, NULL)',
      pg_temp.tid('entry-regular-drew'), pg_temp.version('results_stage_entries', pg_temp.tid('entry-regular-drew')))
  ] LOOP
    PERFORM pg_temp.refused(statement, '22023', 'invalid standings: ' || right(statement, 70));
  END LOOP;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_standings(%s, %s, NULL, NULL, NULL)', entry_id, v0),
    '55000', 'standings with nothing to change');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_standings(%s, %s, 6, 4, NULL)', entry_id, v0 - 1),
    'PT409', 'stale standings');

  saved := pg_temp.call(format($q$SELECT public.results_admin_set_entry_standings(%s, %s, 6, 4, ' 2-0-0 ')$q$, entry_id, v0));
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF (SELECT (typed_points, typed_diff, typed_record) FROM public.results_stage_entries WHERE id = entry_id) <> (6, 4, '2-0-0'::text)
    OR (saved->>'row_version')::bigint <> pg_temp.version('results_stage_entries', entry_id)
    OR (saved->>'row_version')::bigint = v0
    OR log_row.action_type <> 'entry_standings' OR log_row.summary <> 'Group stage · A · Kestrels standings'
    OR log_row.changes->0->'before'->>'typed_points' IS NOT NULL
    OR log_row.changes->0->'after'->>'typed_record' <> '2-0-0'
  THEN
    RAISE EXCEPTION 'typed standings did not save: % / %', saved, to_jsonb(log_row);
  END IF;

  -- The editor and the published page both read the typed values.
  payload := pg_temp.call($q$SELECT public.results_admin_edition('editor-cup', '2026')$q$);
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(payload->'stage_entries') AS entry
    WHERE (entry->>'id')::bigint = entry_id AND entry->>'typed_points' = '6'
      AND entry->>'typed_diff' = '4' AND entry->>'typed_record' = '2-0-0'
  ) THEN
    RAISE EXCEPTION 'the admin read does not return typed standings: %', payload->'stage_entries';
  END IF;
  IF public.published_tournament_results('editor-cup', '2026')::text NOT LIKE '%2-0-0%' THEN
    RAISE EXCEPTION 'the published read does not carry the typed record';
  END IF;

  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_standings(%s, %s, 9, 9, NULL)', entry_id, v0),
    'PT409', 'the version read before the save');
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF (SELECT num_nonnulls(typed_points, typed_diff, typed_record) FROM public.results_stage_entries WHERE id = entry_id) <> 0 THEN
    RAISE EXCEPTION 'undo did not clear the typed standings';
  END IF;
END;
$$;
\echo ok 12 - typed group standings validate, save for a team, refuse calculated stages and stale versions, and undo

-- ---------------------------------------------------------------------------
-- 13. Adding a player to a stroke stage
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  stroke_stage bigint := pg_temp.tid('stage-stage-1');
  casey bigint := pg_temp.tid('casey');
  entrants_before bigint := (SELECT count(*) FROM public.results_entrants WHERE edition_id = pg_temp.tid('edition-1'));
  saved jsonb;
  added jsonb;
  new_entrant bigint;
  log_row record;
  statement text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');

  FOREACH statement IN ARRAY ARRAY[
    format($q$SELECT public.results_admin_add_stroke_player(%s, '   ')$q$, stroke_stage),
    format($q$SELECT public.results_admin_add_stroke_player(%s, NULL)$q$, stroke_stage),
    format($q$SELECT public.results_admin_add_stroke_player(%s, %L)$q$, stroke_stage, repeat('x', 65)),
    -- A control character that is not white space (white space is collapsed).
    format($q$SELECT public.results_admin_add_stroke_player(%s, E'Bell\x07Name')$q$, stroke_stage),
    $q$SELECT public.results_admin_add_stroke_player(NULL, 'Gray Golf')$q$,
    $q$SELECT public.results_admin_add_stroke_player(-1, 'Gray Golf')$q$,
    -- Players join a match stage through its bracket or schedule, not here.
    format($q$SELECT public.results_admin_add_stroke_player(%s, 'Gray Golf')$q$, pg_temp.tid('stage-regular'))
  ] LOOP
    PERFORM pg_temp.refused(statement, '22023', 'invalid add: ' || right(statement, 60));
  END LOOP;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_add_stroke_player(%s, ' ava   ALPHA ')$q$, stroke_stage),
    '55000', 'a player already entered');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_add_stroke_player(%s, 'Gray Golf')$q$,
    (SELECT id FROM public.results_stages WHERE edition_id = pg_temp.tid('edition-0') LIMIT 1)), '22023', 'a stage of a locked edition');

  -- A player already known in the season is entered as the same entrant.
  saved := pg_temp.call(format($q$SELECT public.results_admin_add_stroke_player(%s, 'casey  charlie')$q$, stroke_stage));
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF (saved->>'entrant_id')::bigint <> casey OR saved->>'display_name' <> 'Casey Charlie'
    OR (SELECT count(*) FROM public.results_entrants WHERE edition_id = pg_temp.tid('edition-1')) <> entrants_before
    OR (SELECT (slot, team_id IS NULL, entry_key) FROM public.results_stage_entries WHERE id = (saved->>'stage_entry_id')::bigint)
       <> (3, true, 'entrant:casey charlie'::text)
    OR log_row.action_type <> 'stage_entry_added' OR log_row.summary <> 'Stage 1 · Casey Charlie added'
    OR jsonb_array_length(log_row.changes) <> 1
  THEN
    RAISE EXCEPTION 'adding a known player is wrong: % / %', saved, to_jsonb(log_row);
  END IF;

  -- Their rounds can now be scored; the add cannot be undone while they have a score.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key": "1-1", "expected_version": null, "score": -2}]')$q$, stroke_stage, casey));
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'), '55000',
    'undo an add with a round score');
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, pg_temp.latest_action()));
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF EXISTS (SELECT 1 FROM public.results_stage_entries WHERE stage_id = stroke_stage AND entrant_id = casey)
    OR NOT EXISTS (SELECT 1 FROM public.results_entrants WHERE id = casey)
  THEN
    RAISE EXCEPTION 'undo of a known player''s add removed the wrong rows';
  END IF;

  -- A new name makes an entrant, listed last, and undo removes both rows.
  added := pg_temp.call(format($q$SELECT public.results_admin_add_stroke_player(%s, '  Gray   Golf ')$q$, stroke_stage));
  new_entrant := (added->>'entrant_id')::bigint;
  IF added->>'display_name' <> 'Gray Golf'
    OR (SELECT (name_key, display_name) FROM public.results_entrants WHERE id = new_entrant) <> ('gray golf'::text, 'Gray Golf'::text)
    OR (SELECT slot FROM public.results_stage_entries WHERE id = (added->>'stage_entry_id')::bigint) <> 3
    OR (SELECT jsonb_array_length(changes) FROM private.results_admin_action_logs WHERE id = (added->>'action_id')::uuid) <> 2
    OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(
        pg_temp.call($q$SELECT public.results_admin_edition('editor-test', '1')$q$)->'stage_entries') AS entry
      WHERE (entry->>'id')::bigint = (added->>'stage_entry_id')::bigint)
  THEN
    RAISE EXCEPTION 'adding a new player is wrong: %', added;
  END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_add_stroke_player(%s, 'GRAY GOLF')$q$, stroke_stage),
    '55000', 'the same new player twice');
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, added->>'action_id'));
  IF EXISTS (SELECT 1 FROM public.results_entrants WHERE id = new_entrant)
    OR EXISTS (SELECT 1 FROM public.results_stage_entries WHERE id = (added->>'stage_entry_id')::bigint)
    OR (SELECT count(*) FROM public.results_entrants WHERE edition_id = pg_temp.tid('edition-1')) <> entrants_before
  THEN
    RAISE EXCEPTION 'undo of a new player''s add left rows behind';
  END IF;
END;
$$;
\echo ok 13 - a stroke stage takes a new or known player once, lists them last, and the add undoes while they have no scores

-- Run the match-score and individual-game regressions separately. Reuse the
-- qualifier fixture, with each test getting a new final and its own audit log.
CREATE FUNCTION pg_temp.check_bracket_undo(p_edit text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  qualifier bigint := pg_temp.tid('match-q1');
  final_match bigint;
  saved uuid;
  feeder_change uuid;
  snapshot jsonb;
  edited_games jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 4, 1)$q$,
    qualifier, pg_temp.version('results_matches', qualifier)));
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, a_from_match_id, a_from_outcome,
    b_entrant_id, b_from_match_id, b_from_outcome, score_a, score_b)
  VALUES (pg_temp.tid('edition-1'), pg_temp.tid('stage-qualifier'), 'undo-final', 2, qualifier, 'winner',
    CASE WHEN p_edit = 'match_result' THEN pg_temp.tid('casey') END,
    CASE WHEN p_edit = 'match_games' THEN qualifier END, CASE WHEN p_edit = 'match_games' THEN 'loser' END,
    CASE WHEN p_edit = 'match_result' THEN 2 END, CASE WHEN p_edit = 'match_result' THEN 1 END)
  RETURNING id INTO final_match;

  IF p_edit = 'match_result' THEN
    saved := (pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', NULL, NULL)$q$,
      final_match, pg_temp.version('results_matches', final_match)))->>'action_id')::uuid;
  ELSE
    INSERT INTO public.results_match_games (match_id, kind, game_number, score_a, score_b)
    VALUES (final_match, 'round', 1, 4, 1);
    -- A clearance stores the match ID only in the deleted game's before image.
    saved := (pg_temp.call(format($q$SELECT public.results_admin_set_match_games(%s, %s, '[]')$q$,
      final_match, pg_temp.version('results_matches', final_match)))->>'action_id')::uuid;
  END IF;
  edited_games := pg_temp.games(final_match);
  feeder_change := (pg_temp.call(format($q$SELECT public.results_admin_set_match_result(%s, %s, 'normal', 1, 4)$q$,
    qualifier, pg_temp.version('results_matches', qualifier)))->>'action_id')::uuid;

  IF (SELECT a_entrant_id FROM public.results_bracket_state(pg_temp.tid('edition-1')) WHERE match_id = final_match)
    IS DISTINCT FROM pg_temp.tid('blake') THEN RAISE EXCEPTION 'fixture did not change the finalist'; END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', saved), '55000', p_edit || ' undo with changed pairing');
  IF pg_temp.games(final_match) <> edited_games
    OR (SELECT ARRAY[score_a, score_b] FROM public.results_matches WHERE id = final_match) IS DISTINCT FROM
      ARRAY[NULL,NULL]::integer[]
    OR EXISTS (SELECT 1 FROM private.results_admin_action_logs WHERE target_action_id = saved OR (id = saved AND undone_at IS NOT NULL))
  THEN RAISE EXCEPTION 'refused % undo changed the result or its audit history', p_edit; END IF;

  -- The original action remains usable once the original pairing returns.
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', feeder_change));
  -- A pre-migration action has no trustworthy record of either side.
  SELECT bracket_pairing INTO STRICT snapshot FROM private.results_admin_action_logs WHERE id = saved;
  UPDATE private.results_admin_action_logs SET bracket_pairing = NULL WHERE id = saved;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', saved), '55000', 'unrecorded historical bracket pairing');
  UPDATE private.results_admin_action_logs SET bracket_pairing = snapshot WHERE id = saved;
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', saved));
  IF (SELECT ARRAY[score_a, score_b] FROM public.results_matches WHERE id = final_match) IS DISTINCT FROM
      (CASE WHEN p_edit = 'match_result' THEN ARRAY[2,1] ELSE ARRAY[NULL,NULL]::integer[] END)
    OR pg_temp.games(final_match) <> (CASE WHEN p_edit = 'match_games' THEN '[[1,4,1]]' ELSE '[]' END)::jsonb
  THEN RAISE EXCEPTION 'undo failed to restore % for the original pairing', p_edit; END IF;
END;
$$;

SAVEPOINT bracket_undo_fixture;
SELECT pg_temp.check_bracket_undo('match_result');
\echo ok 14 - undo cannot restore a match score for a different finalist
ROLLBACK TO SAVEPOINT bracket_undo_fixture;
SELECT pg_temp.check_bracket_undo('match_games');
\echo ok 15 - undo cannot restore an individual game after the winner and loser swap sides
ROLLBACK TO SAVEPOINT bracket_undo_fixture;

-- Casey already plays elsewhere in the edition. Clearing two scores together
-- must undo atomically, even if only one player's stage entry disappeared.
DO $$
DECLARE
  stage bigint := pg_temp.tid('stage-stage-1');
  casey bigint := pg_temp.tid('casey');
  ava bigint := pg_temp.tid('ava');
  added uuid;
  cleared uuid;
  changes jsonb;
  previous_score integer;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');
  added := (pg_temp.call(format('SELECT public.results_admin_add_stroke_player(%s, %L)', stage, 'Casey Charlie'))->>'action_id')::uuid;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_stroke_rounds(%s,
    '[{"entrant_id": %s, "round_key":"1-1", "expected_version":null, "score":-2}]')$q$, stage, casey));
  SELECT score INTO STRICT previous_score FROM public.results_stroke_rounds
    WHERE stage_id = stage AND entrant_id = ava AND round_key = '1-1';
  SELECT jsonb_agg(jsonb_build_object('entrant_id', entrant_id, 'round_key', round_key,
    'expected_version', row_version, 'score', NULL) ORDER BY entrant_id)
    INTO changes FROM public.results_stroke_rounds
    WHERE stage_id = stage AND entrant_id IN (casey, ava) AND round_key = '1-1';
  cleared := (pg_temp.call(format('SELECT public.results_admin_set_stroke_rounds(%s, %L)', stage, changes))->>'action_id')::uuid;
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', added));

  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', cleared), '55000', 'restore scores after a stage entry was removed');
  IF EXISTS (SELECT 1 FROM public.results_stroke_rounds WHERE stage_id = stage AND entrant_id IN (casey, ava) AND round_key = '1-1')
    OR EXISTS (SELECT 1 FROM private.results_admin_action_logs WHERE target_action_id = cleared OR (id = cleared AND undone_at IS NOT NULL))
  THEN RAISE EXCEPTION 'refused undo partially restored scores or consumed the action'; END IF;

  PERFORM pg_temp.call(format('SELECT public.results_admin_add_stroke_player(%s, %L)', stage, 'Casey Charlie'));
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', cleared));
  IF (SELECT score FROM public.results_stroke_rounds WHERE stage_id = stage AND entrant_id = casey AND round_key = '1-1') IS DISTINCT FROM -2
    OR (SELECT score FROM public.results_stroke_rounds WHERE stage_id = stage AND entrant_id = ava AND round_key = '1-1') IS DISTINCT FROM previous_score
  THEN RAISE EXCEPTION 'undo did not restore both scores after the stage entry returned'; END IF;
END;
$$;
\echo ok 16 - undo restores cleared stroke scores only when all players still have entries in that stage

-- A correction must leave every previously saved result attached to the
-- same ordered participants, even across multiple rounds or loser feeders.
SAVEPOINT scored_descendants;
DO $$
DECLARE
  edition bigint := pg_temp.tid('edition-1');
  stage bigint := pg_temp.tid('stage-qualifier');
  feeder bigint := pg_temp.tid('match-q1');
  semi bigint;
  final bigint;
  version_before bigint;
  final_before bigint;
  logs_before bigint;
  earlier uuid;
  flip text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');
  earlier := (pg_temp.call(format('SELECT public.results_admin_set_match_result(%s,%s,%L,3,1)',
    feeder, pg_temp.version('results_matches',feeder), 'normal'))->>'action_id')::uuid;
  INSERT INTO public.results_matches (edition_id,stage_id,match_key,sort_order,round_code,a_from_match_id,a_from_outcome,b_entrant_id,score_a,score_b)
  VALUES (edition,stage,'semi',2,'Semifinal',feeder,'winner',pg_temp.tid('casey'),2,0) RETURNING id INTO semi;
  INSERT INTO public.results_matches (edition_id,stage_id,match_key,sort_order,round_code,a_from_match_id,a_from_outcome,b_from_match_id,b_from_outcome,score_a,score_b)
  VALUES (edition,stage,'title',3,'Final',semi,'winner',feeder,'loser',1,0) RETURNING id INTO final;
  -- Undoing the original feeder result would also change the pairing.
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)',earlier), 'PT422', 'undo of scored feeder',
    'Clear the saved result for Qualifier · Final · title · Ava Alpha v Blake Bravo first');
  -- Same winner, different score: both saved downstream results stay valid.
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_result(%s,%s,%L,4,1)',feeder,pg_temp.version('results_matches',feeder),'normal'));
  version_before := pg_temp.version('results_matches',feeder);
  final_before := pg_temp.version('results_matches',final);
  SELECT count(*) INTO logs_before FROM private.results_admin_action_logs;
  flip := format('SELECT public.results_admin_set_match_result(%s,%s,%L,1,4)',feeder,version_before,'normal');
  PERFORM pg_temp.refused(flip,'PT422','participant swap with scored descendants',
    'Clear the saved result for Qualifier · Final · title · Ava Alpha v Blake Bravo first');
  IF pg_temp.version('results_matches',feeder) <> version_before OR pg_temp.version('results_matches',final) <> final_before
    OR (SELECT count(*) FROM private.results_admin_action_logs) <> logs_before
    OR NOT EXISTS (SELECT 1 FROM public.results_bracket_state(edition) WHERE match_id=final
      AND a_entrant_id=pg_temp.tid('ava') AND b_entrant_id=pg_temp.tid('blake') AND status='played')
  THEN RAISE EXCEPTION 'refused correction changed the published pairing, versions or history'; END IF;
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_result(%s,%s,%L)',final,final_before,'normal'));
  PERFORM pg_temp.refused(flip,'PT422','next scored descendant', 'Qualifier · Semifinal · semi · Ava Alpha v Casey Charlie');
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_result(%s,%s,%L)',semi,pg_temp.version('results_matches',semi),'normal'));
  PERFORM pg_temp.call(flip);
  IF NOT EXISTS (SELECT 1 FROM public.results_bracket_state(edition) WHERE match_id=semi AND a_entrant_id=pg_temp.tid('blake'))
  THEN RAISE EXCEPTION 'correction did not advance new winner after clearing saved results'; END IF;
END;
$$;
\echo ok 17 - block a scored final or semifinal reassignment, name the last result to clear, and allow same-winner corrections
ROLLBACK TO SAVEPOINT scored_descendants;

DO $$
DECLARE
  edition bigint := pg_temp.tid('edition-1');
  feeder bigint := pg_temp.tid('match-ab');
  final bigint;
  game_version bigint;
  replace_games text;
  reversed jsonb := '[{"game_number":1,"score_a":3,"score_b":1}]';
  result_kind text;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ad01');
  INSERT INTO public.results_matches (edition_id,stage_id,match_key,sort_order,round_code,a_from_match_id,a_from_outcome,b_entrant_id)
  VALUES (edition,pg_temp.tid('stage-qualifier'),'games-title',2,'Final',feeder,'winner',pg_temp.tid('casey')) RETURNING id INTO final;
  INSERT INTO public.results_match_games (match_id,kind,game_number,score_a_text)
  VALUES (final,'sudden_death',1,'E');
  -- Swapping the winners of games one and two temporarily gives Blake the
  -- majority. Ava still wins the complete game save two games to one.
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_games(%s,%s,%L)',feeder,pg_temp.version('results_matches',feeder),
    '[{"game_number":1,"score_a":3,"score_b":1},{"game_number":2,"score_a":-4,"score_b":-1},{"game_number":3,"score_a":0,"score_b":1}]'));
  game_version := pg_temp.version('results_matches',feeder);
  replace_games := format('SELECT public.results_admin_set_match_games(%s,%s,%L)',feeder,game_version,reversed);
  PERFORM pg_temp.refused(replace_games,'PT422','sudden-death only final', 'Qualifier · Final · games-title · Ava Alpha v Casey Charlie');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_withdrawn(%s,%s,true)',
    pg_temp.tid('entry-regular-ava'),pg_temp.version('results_stage_entries',pg_temp.tid('entry-regular-ava'))),
    'PT422','withdrawal that changes a scored final', 'games-title');
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_games(%s,%s,%L)',final,pg_temp.version('results_matches',final),'[]'));
  FOREACH result_kind IN ARRAY ARRAY['text','override','forfeit'] LOOP
    UPDATE public.results_matches SET score_a_text=CASE WHEN result_kind='text' THEN 'E' END,
      winner_override=CASE WHEN result_kind='override' THEN 'b' END,
      outcome=CASE WHEN result_kind='forfeit' THEN 'forfeit' ELSE 'normal' END,
      forfeit_side=CASE WHEN result_kind='forfeit' THEN 'a' END WHERE id=final;
    PERFORM pg_temp.refused(replace_games,'PT422',result_kind || ' only final','games-title');
  END LOOP;
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_result(%s,%s,%L)',final,pg_temp.version('results_matches',final),'normal'));
  PERFORM pg_temp.call(replace_games);
  IF NOT EXISTS (SELECT 1 FROM public.results_bracket_state(edition) WHERE match_id=final AND a_entrant_id=pg_temp.tid('blake'))
  THEN RAISE EXCEPTION 'unscored final did not receive new game winner'; END IF;
END;
$$;
\echo ok 18 - protect game-only, text, override and forfeit results against game edits and withdrawals

ROLLBACK;
