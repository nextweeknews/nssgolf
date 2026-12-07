\set ON_ERROR_STOP on
\echo 1..5

-- The site-wide Action Logs list (public.list_admin_actions): who may read it,
-- what a Results Editor row carries, which rows offer an undo, that the rows
-- of the older logs are unchanged, and paging. Every row here is invented and
-- dated in the year 2999 so it sorts ahead of anything already in the local
-- database. The signed-in users are the local fixture users created by
-- `npm run dev:reset` (Avery Admin is a Discord administrator in the seeded
-- scan; Parker Player is not). The whole file runs in one transaction that is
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
CREATE TEMPORARY TABLE test_actions (name text PRIMARY KEY, id uuid NOT NULL);

CREATE FUNCTION pg_temp.tid(p_name text) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT id FROM test_ids WHERE name = p_name);

CREATE FUNCTION pg_temp.aid(p_name text) RETURNS uuid LANGUAGE sql STABLE
RETURN (SELECT id FROM test_actions WHERE name = p_name);

-- Claims for one of the fixture users (or a session that does not exist).
CREATE FUNCTION pg_temp.login(p_user uuid, p_session uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claim.session_id', p_session::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'session_id', p_session, 'role', 'authenticated')::text, true);
END;
$$;

CREATE FUNCTION pg_temp.login_admin() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ac01');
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
CREATE FUNCTION pg_temp.refused(p_sql text, p_state text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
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
END;
$$;

-- The list as the signed-in user sees it, newest first, one object per row.
CREATE FUNCTION pg_temp.listed(p_arguments text) RETURNS jsonb LANGUAGE sql
RETURN pg_temp.call(format(
  $q$SELECT COALESCE(jsonb_agg(to_jsonb(action) ORDER BY action.created_at DESC, action.action_id DESC), '[]'::jsonb)
     FROM public.list_admin_actions(%s) AS action$q$, p_arguments));

CREATE FUNCTION pg_temp.listed_row(p_list jsonb, p_action text) RETURNS jsonb LANGUAGE sql STABLE
RETURN (SELECT item FROM jsonb_array_elements(p_list) AS item WHERE item->>'action_id' = pg_temp.aid(p_action)::text);

-- ---------------------------------------------------------------------------
-- Invented rows: one published and one locked edition, six Results Editor
-- actions, one Google Sheet editor save and one visibility change
-- ---------------------------------------------------------------------------

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000ac01', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000ac02', '10000000-0000-4000-8000-000000000002');

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('log-test', 'Log test league', 'league');

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('log-test', '1', 'Season 1', 1, 'published'),
         ('log-test', '0', 'Season 0', 0, 'locked')
  RETURNING edition_key, id
)
INSERT INTO test_ids SELECT 'edition-' || edition_key, id FROM inserted;

CREATE FUNCTION pg_temp.results_action(
  p_name text, p_second integer, p_type text, p_edition text, p_summary text, p_changes jsonb, p_target text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  new_id uuid;
BEGIN
  INSERT INTO private.results_admin_action_logs (
    action_type, edition_id, competition_key, edition_key, summary,
    actor_user_id, actor_discord_user_id, actor_username, changes, target_action_id, created_at
  )
  VALUES (
    p_type, pg_temp.tid('edition-' || p_edition), 'log-test', p_edition, p_summary,
    '10000000-0000-4000-8000-000000000001', '990000000000000001', 'Avery Admin', p_changes, pg_temp.aid(p_target),
    '2999-01-01 00:00:00+00'::timestamptz + make_interval(secs => p_second)
  )
  RETURNING id INTO new_id;
  INSERT INTO test_actions VALUES (p_name, new_id);
END;
$$;

SELECT pg_temp.results_action('result', 1, 'match_result', '1', 'Ava Alpha beat Blake Bravo 2-1',
  '[{"table": "results_matches", "id": 11, "before": {"id": 11, "status": "pending"}, "after": {"id": 11, "status": "played"}}]');
SELECT pg_temp.results_action('long', 2, 'stroke_rounds', '1', 'Saved 30 round scores', (
  SELECT jsonb_agg(jsonb_build_object('table', 'results_stroke_rounds', 'id', n, 'before', NULL, 'after', jsonb_build_object('id', n, 'score', -n)) ORDER BY n)
  FROM generate_series(1, 30) AS n
));
SELECT pg_temp.results_action('games', 3, 'match_games', '1', 'Casey Charlie v Drew Delta: 2 games',
  '[{"table": "results_match_games", "id": 21, "before": null, "after": {"id": 21, "score_a": -1, "score_b": 2}}]');
SELECT pg_temp.results_action('undo', 4, 'undo', '1', 'Undid: Casey Charlie v Drew Delta: 2 games',
  '[{"table": "results_match_games", "id": 21, "before": {"id": 21, "score_a": -1, "score_b": 2}, "after": null}]', 'games');
UPDATE private.results_admin_action_logs
SET undone_by_action_id = pg_temp.aid('undo'), undone_at = '2999-01-01 00:00:04+00'
WHERE id = pg_temp.aid('games');
SELECT pg_temp.results_action('locked-result', 5, 'match_result', '0', 'Ava Alpha beat Blake Bravo 2-0',
  '[{"table": "results_matches", "id": 31, "before": {"id": 31, "status": "pending"}, "after": {"id": 31, "status": "played"}}]');
SELECT pg_temp.results_action('locked-status', 6, 'edition_status', '0', 'Season 0 locked',
  '[{"table": "results_editions", "id": 41, "before": {"id": 41, "status": "published"}, "after": {"id": 41, "status": "locked"}}]');

WITH inserted AS (
  INSERT INTO private.tournament_result_action_logs (
    action_type, status, event_key, event_display_name, route_path,
    actor_user_id, actor_discord_user_id, actor_username, changes, created_at, completed_at
  )
  SELECT 'edit', 'succeeded', event.event_key, 'Sheet test event', '/sheet-test.html',
         '10000000-0000-4000-8000-000000000001', '990000000000000001', 'Avery Admin',
         '[{"range": "Results!C4", "before": [["1"]], "after": [["2"]], "playerName": "Ava Alpha", "headers": ["R1"]}]',
         '2999-01-01 00:00:07+00', '2999-01-01 00:00:07+00'
  FROM (SELECT event_key FROM public.tournament_admin_events ORDER BY event_key LIMIT 1) AS event
  RETURNING id
)
INSERT INTO test_actions SELECT 'sheet', id FROM inserted;

WITH inserted AS (
  INSERT INTO private.admin_visibility_action_logs (
    action_type, surface_key, surface_display_name, route_path,
    actor_user_id, actor_discord_user_id, actor_username,
    target_key, player_name, field_label, before_hidden, after_hidden, created_at, completed_at
  )
  VALUES ('visibility', 'gpi', 'GPI', '/gpi.html',
          '10000000-0000-4000-8000-000000000001', '990000000000000001', 'Avery Admin',
          '900000000000000002', 'Parker Player', 'GPI ranking', false, true,
          '2999-01-01 00:00:08+00', '2999-01-01 00:00:08+00')
  RETURNING id
)
INSERT INTO test_actions SELECT 'visibility', id FROM inserted;

DO $$
BEGIN
  IF (SELECT count(*) FROM test_actions) <> 8 THEN
    RAISE EXCEPTION 'expected 8 invented actions, found %', (SELECT count(*) FROM test_actions);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Grants: authenticated may call, anon may not; the older list is intact
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.list_admin_actions(integer,timestamp with time zone,uuid)',
    'public.list_admin_action_logs(integer,timestamp with time zone,uuid)'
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

  IF has_table_privilege('authenticated', 'private.results_admin_action_logs', 'SELECT')
    OR has_table_privilege('anon', 'private.results_admin_action_logs', 'SELECT') THEN
    RAISE EXCEPTION 'an API role can read the results admin log directly';
  END IF;
END;
$$;
\echo ok 1 - only authenticated may call the list; the log tables stay closed and the older list is kept

-- ---------------------------------------------------------------------------
-- 2. Only an admin with a live session reads it; bad paging is refused
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000ac02');
  PERFORM pg_temp.refused('SELECT count(*) FROM public.list_admin_actions(10)', '42501', 'signed-in non-admin');

  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000ffff');
  PERFORM pg_temp.refused('SELECT count(*) FROM public.list_admin_actions(10)', '42501', 'admin without a live session');

  PERFORM pg_temp.login_admin();
  PERFORM pg_temp.refused('SELECT count(*) FROM public.list_admin_actions(0)', '22023', 'limit of zero');
  PERFORM pg_temp.refused('SELECT count(*) FROM public.list_admin_actions(201)', '22023', 'limit above 200');
  PERFORM pg_temp.refused('SELECT count(*) FROM public.list_admin_actions(NULL)', '22023', 'no limit');
  PERFORM pg_temp.refused($q$SELECT count(*) FROM public.list_admin_actions(10, '2999-01-01 00:00:05+00', NULL)$q$,
    '22023', 'cursor without an action');
  PERFORM pg_temp.refused('SELECT count(*) FROM public.list_admin_actions(10, NULL, gen_random_uuid())',
    '22023', 'cursor without a time');
END;
$$;
\echo ok 2 - a non-admin and a dead session are refused; a bad limit or half a cursor is refused

-- ---------------------------------------------------------------------------
-- 3. Results Editor rows: what they carry and which can be undone
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  list jsonb;
  item jsonb;
BEGIN
  PERFORM pg_temp.login_admin();
  list := pg_temp.listed('8');
  IF jsonb_array_length(list) <> 8 THEN
    RAISE EXCEPTION 'expected the 8 invented actions first, got %', jsonb_array_length(list);
  END IF;

  item := pg_temp.listed_row(list, 'result');
  IF item IS NULL
    OR item->>'source' <> 'results'
    OR item->>'action_type' <> 'match_result'
    OR item->>'status' <> 'succeeded'
    OR item->>'event_key' <> 'log-test'
    OR item->>'event_display_name' <> 'Log test league'
    OR item->>'edition_label' <> 'Season 1'
    OR item->>'summary' <> 'Ava Alpha beat Blake Bravo 2-1'
    OR item->>'actor_discord_user_id' <> '990000000000000001'
    OR item->>'actor_username' <> 'Avery Admin'
    OR (item->>'change_count')::integer <> 1
    OR item->'changes' <> '[{"table": "results_matches", "id": 11, "before": {"id": 11, "status": "pending"}, "after": {"id": 11, "status": "played"}}]'::jsonb
    OR item->'error_message' <> 'null'::jsonb
    OR (item->>'can_undo')::boolean IS NOT TRUE
  THEN
    RAISE EXCEPTION 'a results action is listed wrongly: %', item;
  END IF;

  -- A long save lists its first 25 rows, in order, and counts them all.
  item := pg_temp.listed_row(list, 'long');
  IF (item->>'change_count')::integer <> 30
    OR jsonb_array_length(item->'changes') <> 25
    OR (item->'changes'->0->>'id')::integer <> 1
    OR (item->'changes'->24->>'id')::integer <> 25
    OR (item->>'can_undo')::boolean IS NOT TRUE
  THEN
    RAISE EXCEPTION 'a long results save is listed wrongly: count %, listed %',
      item->>'change_count', jsonb_array_length(item->'changes');
  END IF;

  -- An undone action and the undo itself offer no further undo.
  item := pg_temp.listed_row(list, 'games');
  IF (item->>'can_undo')::boolean
    OR item->>'undone_by_action_id' <> pg_temp.aid('undo')::text
    OR item->>'undone_at' IS NULL
  THEN
    RAISE EXCEPTION 'an undone results action is listed wrongly: %', item;
  END IF;
  item := pg_temp.listed_row(list, 'undo');
  IF (item->>'can_undo')::boolean OR item->>'target_action_id' <> pg_temp.aid('games')::text THEN
    RAISE EXCEPTION 'a results undo is listed wrongly: %', item;
  END IF;

  -- In a locked edition only the status change itself can be undone.
  IF (pg_temp.listed_row(list, 'locked-result')->>'can_undo')::boolean THEN
    RAISE EXCEPTION 'a result in a locked edition is offered an undo';
  END IF;
  item := pg_temp.listed_row(list, 'locked-status');
  IF (item->>'can_undo')::boolean IS NOT TRUE OR item->>'edition_label' <> 'Season 0' THEN
    RAISE EXCEPTION 'the status change of a locked edition is listed wrongly: %', item;
  END IF;
END;
$$;
\echo ok 3 - results actions carry their summary, edition and rows; undo follows the rule of the Results Editor

-- ---------------------------------------------------------------------------
-- 4. Older logs: sheet saves are history only; the rest match the older list
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  list jsonb;
  older jsonb;
  item jsonb;
  match jsonb;
BEGIN
  PERFORM pg_temp.login_admin();
  list := pg_temp.listed('200');
  older := pg_temp.call(
    $q$SELECT COALESCE(jsonb_agg(to_jsonb(action)), '[]'::jsonb) FROM public.list_admin_action_logs(200) AS action$q$);

  item := pg_temp.listed_row(list, 'sheet');
  IF item IS NULL
    OR item->>'source' <> 'sheet'
    OR item->>'event_display_name' <> 'Sheet test event'
    OR item->'summary' <> 'null'::jsonb
    OR item->'edition_label' <> 'null'::jsonb
    OR item->'change_count' <> 'null'::jsonb
    OR item->'changes'->0->>'range' <> 'Results!C4'
    OR (item->>'can_undo')::boolean
  THEN
    RAISE EXCEPTION 'a Google Sheet editor save is listed wrongly: %', item;
  END IF;
  IF NOT (SELECT (row->>'can_undo')::boolean FROM jsonb_array_elements(older) AS row
          WHERE row->>'action_id' = pg_temp.aid('sheet')::text) THEN
    RAISE EXCEPTION 'the older list no longer offers the sheet undo the deployed page relies on';
  END IF;

  item := pg_temp.listed_row(list, 'visibility');
  IF item IS NULL
    OR item->>'source' <> 'visibility'
    OR item->>'event_key' <> 'gpi'
    OR item->'changes'->0->>'playerName' <> 'Parker Player'
    OR item->'changes'->0->'after' <> '[["Hidden"]]'::jsonb
    OR (item->>'can_undo')::boolean IS NOT TRUE
  THEN
    RAISE EXCEPTION 'a visibility change is listed wrongly: %', item;
  END IF;

  -- Every row that is not a Results Editor action is the older list's row,
  -- except that a sheet save can no longer be undone.
  FOR item IN SELECT row FROM jsonb_array_elements(list) AS row WHERE row->>'source' <> 'results' LOOP
    SELECT row INTO match FROM jsonb_array_elements(older) AS row WHERE row->>'action_id' = item->>'action_id';
    IF match IS NULL THEN
      RAISE EXCEPTION 'action % is not in the older list', item->>'action_id';
    END IF;
    IF (item - 'source' - 'edition_label' - 'summary' - 'change_count' - 'can_undo')
         <> (match - 'route_path' - 'actor_user_id' - 'completed_at' - 'can_undo')
      OR (item->>'source' <> 'sheet' AND item->'can_undo' <> match->'can_undo')
      OR (item->>'source' = 'sheet' AND (item->>'can_undo')::boolean)
    THEN
      RAISE EXCEPTION 'action % differs from the older list: % against %', item->>'action_id', item, match;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(older) AS row
             WHERE row->>'action_id' IN (SELECT id::text FROM test_actions WHERE name NOT IN ('sheet', 'visibility'))) THEN
    RAISE EXCEPTION 'the older list shows a Results Editor action';
  END IF;
END;
$$;
\echo ok 4 - sheet saves are listed without an undo; visibility and configuration rows match the older list

-- ---------------------------------------------------------------------------
-- 5. Newest first across the logs, and the cursor continues without overlap
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  first_page jsonb;
  second_page jsonb;
  last_row jsonb;
  expected_first text[] := ARRAY[pg_temp.aid('visibility'), pg_temp.aid('sheet'), pg_temp.aid('locked-status')]::text[];
  expected_second text[] := ARRAY[
    pg_temp.aid('locked-result'), pg_temp.aid('undo'), pg_temp.aid('games'), pg_temp.aid('long'), pg_temp.aid('result')
  ]::text[];
BEGIN
  PERFORM pg_temp.login_admin();
  first_page := pg_temp.listed('3');
  IF ARRAY(SELECT row->>'action_id' FROM jsonb_array_elements(first_page) WITH ORDINALITY AS item(row, position) ORDER BY position)
       IS DISTINCT FROM expected_first THEN
    RAISE EXCEPTION 'the first page is not the three newest actions: %', first_page;
  END IF;

  last_row := first_page->2;
  second_page := pg_temp.listed(format('5, %L, %L', last_row->>'created_at', last_row->>'action_id'));
  IF ARRAY(SELECT row->>'action_id' FROM jsonb_array_elements(second_page) WITH ORDINALITY AS item(row, position) ORDER BY position)
       IS DISTINCT FROM expected_second THEN
    RAISE EXCEPTION 'the second page does not continue after the cursor: %', second_page;
  END IF;
END;
$$;
\echo ok 5 - actions from every log are listed newest first and the cursor continues without overlap

ROLLBACK;
