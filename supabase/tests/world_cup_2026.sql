\set ON_ERROR_STOP on
\echo 1..6

-- World Cup 2026: the published edition loaded by its migration, and the
-- admin action that fills an open bracket slot. The slot checks run on an
-- invented bracket (competition slot-test); the signed-in users are the
-- local fixture users created by npm run dev:reset (Avery Admin holds the
-- Discord administrator role, Parker Player does not). The whole file runs in
-- one transaction that is rolled back.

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

CREATE FUNCTION pg_temp.set_team(p_match text, p_side text, p_team text) RETURNS text LANGUAGE sql
RETURN format('SELECT public.results_admin_set_match_team(%s, %s, %L, %s)',
  pg_temp.tid(p_match), pg_temp.version(pg_temp.tid(p_match)), p_side,
  COALESCE(pg_temp.tid(p_team)::text, 'NULL'));

-- ---------------------------------------------------------------------------
-- 1. The 2026 edition as the migration loaded it
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  edition public.results_editions%ROWTYPE;
  groups_stage public.results_stages%ROWTYPE;
  finals_stage public.results_stages%ROWTYPE;
BEGIN
  SELECT * INTO edition FROM public.results_editions WHERE competition_key = 'worldcup' AND edition_key = '2026';
  IF edition.status IS DISTINCT FROM 'published' OR edition.ordinal <> 2026 THEN
    RAISE EXCEPTION 'World Cup 2026 is not a published edition';
  END IF;
  SELECT * INTO groups_stage FROM public.results_stages WHERE edition_id = edition.id AND stage_key = 'groups';
  SELECT * INTO finals_stage FROM public.results_stages WHERE edition_id = edition.id AND stage_key = 'finals';
  IF groups_stage.format <> 'round_robin' OR groups_stage.rules->>'standings' <> 'typed'
    OR finals_stage.format <> 'bracket' THEN
    RAISE EXCEPTION 'World Cup 2026 stages are not a typed group stage and a bracket';
  END IF;

  IF (SELECT count(*) FROM public.results_teams WHERE edition_id = edition.id) <> 24 THEN
    RAISE EXCEPTION 'expected 24 teams';
  END IF;
  -- Two players per team, every one linked to a Discord account.
  IF EXISTS (
    SELECT 1 FROM public.results_teams AS team
    WHERE team.edition_id = edition.id
      AND (SELECT count(*) FROM public.results_entrants AS entrant
           WHERE entrant.team_id = team.id AND entrant.discord_user_id ~ '^[0-9]{17,20}$') <> 2
  ) OR (SELECT count(*) FROM public.results_entrants WHERE edition_id = edition.id) <> 48 THEN
    RAISE EXCEPTION 'expected two Discord-linked players on each team';
  END IF;

  -- Six groups of four, ranked 1 to 4, with typed standings.
  IF (SELECT array_agg(group_key ORDER BY group_key) FROM (
        SELECT group_key FROM public.results_stage_entries WHERE stage_id = groups_stage.id
        GROUP BY group_key HAVING count(*) = 4 AND array_agg(slot ORDER BY slot) = '{1,2,3,4}'
          AND bool_and(typed_points IS NOT NULL AND typed_diff IS NOT NULL AND typed_record ~ '^\d-\d-\d$')
      ) AS grouped) IS DISTINCT FROM '{A,B,C,D,E,F}'::text[] THEN
    RAISE EXCEPTION 'expected groups A to F of four typed standings';
  END IF;
END;
$$;
\echo ok 1 - World Cup 2026 has 24 two-player teams in six typed groups

-- ---------------------------------------------------------------------------
-- 2. Group matches and the knockout bracket
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_edition bigint := (SELECT id FROM public.results_editions WHERE competition_key = 'worldcup' AND edition_key = '2026');
  groups_id bigint := (SELECT id FROM public.results_stages WHERE edition_id = v_edition AND stage_key = 'groups');
  finals_id bigint := (SELECT id FROM public.results_stages WHERE edition_id = v_edition AND stage_key = 'finals');
BEGIN
  -- Each group plays three rounds of two; all but one match have scores.
  IF (SELECT count(*) FROM public.results_matches WHERE stage_id = groups_id) <> 36
    OR EXISTS (SELECT 1 FROM public.results_matches WHERE stage_id = groups_id GROUP BY group_key, week HAVING count(*) <> 2)
    OR (SELECT count(*) FROM public.results_matches WHERE stage_id = groups_id AND score_a IS NULL) <> 1
    OR (SELECT match_key FROM public.results_matches WHERE stage_id = groups_id AND score_a IS NULL) <> 'b-md3-1'
  THEN
    RAISE EXCEPTION 'expected 36 group matches with only Group B round 3 match 1 unplayed';
  END IF;

  -- Typed points agree with the scores: three for a win.
  IF EXISTS (
    SELECT 1
    FROM public.results_stage_entries AS entry
    WHERE entry.stage_id = groups_id
      AND entry.typed_points <> 3 * (
        SELECT count(*) FROM public.results_matches AS game
        WHERE game.stage_id = groups_id AND game.score_a IS NOT NULL
          AND ((game.a_team_id = entry.team_id AND game.score_a > game.score_b)
            OR (game.b_team_id = entry.team_id AND game.score_b > game.score_a)))
  ) THEN
    RAISE EXCEPTION 'typed points disagree with the group results';
  END IF;

  -- Sixteen teams: eight round-one matches, four with an open wildcard slot,
  -- then quarterfinals, semifinals and a final fed by the winners.
  IF (SELECT count(*) FROM public.results_matches WHERE stage_id = finals_id) <> 15
    OR (SELECT array_agg(details->>'b_label' ORDER BY details->>'b_label') FROM public.results_matches
        WHERE stage_id = finals_id AND b_team_id IS NULL AND round_code = 'R16')
       IS DISTINCT FROM '{"Wildcard 1","Wildcard 2","Wildcard 3","Wildcard 4"}'::text[]
    OR (SELECT count(*) FROM public.results_matches WHERE stage_id = finals_id AND round_code = 'R16' AND a_team_id IS NOT NULL) <> 8
    OR EXISTS (SELECT 1 FROM public.results_matches WHERE stage_id = finals_id AND round_code <> 'R16'
               AND (a_from_outcome IS DISTINCT FROM 'winner' OR b_from_outcome IS DISTINCT FROM 'winner'))
    OR (SELECT string_agg(round_code, ',' ORDER BY match_number) FROM public.results_matches WHERE stage_id = finals_id)
       <> 'R16,R16,R16,R16,R16,R16,R16,R16,QF,QF,QF,QF,SF,SF,F'
  THEN
    RAISE EXCEPTION 'unexpected 2026 knockout bracket';
  END IF;
END;
$$;
\echo ok 2 - group matches and a 16-team bracket with four open wildcard slots

-- ---------------------------------------------------------------------------
-- 3. Anyone reads it through the published read
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  result jsonb;
BEGIN
  SET LOCAL ROLE anon;
  result := public.published_tournament_results('worldcup', '2026');
  RESET ROLE;
  IF jsonb_array_length(result->'teams') <> 24 OR jsonb_array_length(result->'entrants') <> 48
    OR jsonb_array_length(result->'matches') <> 51 OR jsonb_array_length(result->'bracket_state') <> 51
    OR jsonb_array_length(result->'stage_entries') <> 24
  THEN
    RAISE EXCEPTION 'published read is incomplete: %', result->'edition';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(result->'matches') AS match
                 WHERE match->'details'->>'b_label' = 'Wildcard 4') THEN
    RAISE EXCEPTION 'published read does not label the open wildcard slots';
  END IF;
END;
$$;
\echo ok 3 - the published read returns the whole 2026 edition with slot labels

-- ---------------------------------------------------------------------------
-- An invented bracket: four teams, a semifinal with an open slot
-- ---------------------------------------------------------------------------

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000c001', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000c002', '10000000-0000-4000-8000-000000000002');

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('slot-test', 'Slot test cup', 'tournament');
WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('slot-test', '2026', '2026', 2026, 'published') RETURNING id
)
INSERT INTO test_ids SELECT 'edition', id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (pg_temp.tid('edition'), 'groups', 'Group stage', 'round_robin', 1, '{"standings": "typed"}'),
         (pg_temp.tid('edition'), 'finals', 'Final stage', 'bracket', 2, '{"score_required": "both"}')
  RETURNING stage_key, id
)
INSERT INTO test_ids SELECT 'stage-' || stage_key, id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
  VALUES (pg_temp.tid('edition'), 'alpha 1', 'Alpha 1', 1), (pg_temp.tid('edition'), 'bravo 1', 'Bravo 1', 2),
         (pg_temp.tid('edition'), 'charlie 1', 'Charlie 1', 3), (pg_temp.tid('edition'), 'delta 1', 'Delta 1', 4)
  RETURNING team_key, id
)
INSERT INTO test_ids SELECT split_part(team_key, ' ', 1), id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, match_number, round_code, a_team_id, b_team_id, details)
  VALUES (pg_temp.tid('edition'), pg_temp.tid('stage-finals'), '1', 1, 1, 'SF', pg_temp.tid('alpha'), NULL, '{"b_label": "Wildcard 1"}'),
         (pg_temp.tid('edition'), pg_temp.tid('stage-finals'), '2', 2, 2, 'SF', pg_temp.tid('bravo'), pg_temp.tid('charlie'), '{}')
  RETURNING match_key, id
)
INSERT INTO test_ids SELECT 'sf' || match_key, id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, match_number, round_code,
    a_from_match_id, a_from_outcome, b_from_match_id, b_from_outcome)
  VALUES (pg_temp.tid('edition'), pg_temp.tid('stage-finals'), '3', 3, 3, 'F',
          pg_temp.tid('sf1'), 'winner', pg_temp.tid('sf2'), 'winner')
  RETURNING id
)
INSERT INTO test_ids SELECT 'final', id FROM inserted;
WITH inserted AS (
  INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order, round_code, group_key, week, a_team_id, b_team_id)
  VALUES (pg_temp.tid('edition'), pg_temp.tid('stage-groups'), 'a-md1-1', 1, 'MD1', 'A', 1, pg_temp.tid('alpha'), pg_temp.tid('delta'))
  RETURNING id
)
INSERT INTO test_ids SELECT 'group', id FROM inserted;

-- ---------------------------------------------------------------------------
-- 4. Grants and admin only
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.results_admin_set_match_team(bigint, bigint, text, bigint)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.results_admin_set_match_team(bigint, bigint, text, bigint)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'private.results_admin_set_match_team(bigint, bigint, text, bigint)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'results_admin_set_match_team grants are wrong';
  END IF;
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000c002');
  PERFORM pg_temp.refused(pg_temp.set_team('sf1', 'b', 'delta'), '42501', 'non-admin');
  IF (SELECT b_team_id FROM public.results_matches WHERE id = pg_temp.tid('sf1')) IS NOT NULL THEN
    RAISE EXCEPTION 'a non-admin filled the slot';
  END IF;
END;
$$;
\echo ok 4 - only an admin can fill a bracket slot

-- ---------------------------------------------------------------------------
-- 5. Filling a slot, and the sides and states that are refused
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  log private.results_admin_action_logs%ROWTYPE;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');

  PERFORM pg_temp.refused(pg_temp.set_team('sf1', 'b', 'bravo'), 'PT422', 'team already placed', 'Bravo 1 already has a place');
  PERFORM pg_temp.refused(pg_temp.set_team('sf1', 'b', 'alpha'), 'PT422', 'team on the other side', 'Alpha 1 already has a place');
  PERFORM pg_temp.refused(pg_temp.set_team('final', 'a', 'delta'), 'PT422', 'feeder side', 'earlier match');
  PERFORM pg_temp.refused(pg_temp.set_team('group', 'a', 'bravo'), '22023', 'group match', 'bracket match');
  PERFORM pg_temp.refused(pg_temp.set_team('sf1', 'c', 'delta'), '22023', 'unknown side');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_team(%s, %s, %L, %s)',
    pg_temp.tid('sf1'), pg_temp.version(pg_temp.tid('sf1')) - 1, 'b', pg_temp.tid('delta')), 'PT409', 'stale version');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_match_team(%s, %s, %L, %s)',
    pg_temp.tid('sf1'), pg_temp.version(pg_temp.tid('sf1')), 'b',
    (SELECT id FROM public.results_teams WHERE team_key = 'usa 1' AND edition_id <> pg_temp.tid('edition') LIMIT 1)),
    '22023', 'team of another edition');

  saved := pg_temp.call(pg_temp.set_team('sf1', 'b', 'delta'));
  IF (SELECT b_team_id FROM public.results_matches WHERE id = pg_temp.tid('sf1')) <> pg_temp.tid('delta')
    OR (saved->>'row_version')::bigint <> pg_temp.version(pg_temp.tid('sf1')) THEN
    RAISE EXCEPTION 'the slot was not filled';
  END IF;
  SELECT * INTO log FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log.action_type <> 'match_team' OR log.changes->0->'before'->>'b_team_id' IS NOT NULL
    OR (log.changes->0->'after'->>'b_team_id')::bigint <> pg_temp.tid('delta') THEN
    RAISE EXCEPTION 'the slot edit was not logged with the match before and after';
  END IF;
  -- The final now reads Delta 1 as a possible finalist once the semifinal is played.
  IF NOT EXISTS (SELECT 1 FROM public.results_bracket_state(pg_temp.tid('edition')) WHERE match_id = pg_temp.tid('sf1') AND b_team_id = pg_temp.tid('delta')) THEN
    RAISE EXCEPTION 'bracket state does not see the filled slot';
  END IF;
  PERFORM pg_temp.refused(pg_temp.set_team('sf1', 'b', 'delta'), 'PT422', 'no change', 'no changes');

  -- A saved result fixes the pairing.
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_result(%s, %s, %L, 2, 1)',
    pg_temp.tid('sf1'), pg_temp.version(pg_temp.tid('sf1')), 'normal'));
  PERFORM pg_temp.refused(pg_temp.set_team('sf1', 'b', NULL), 'PT422', 'scored match', 'Clear this match');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', saved->>'action_id'), '55000', 'undo after a score');
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_match_result(%s, %s, %L)',
    pg_temp.tid('sf1'), pg_temp.version(pg_temp.tid('sf1')), 'normal'));
END;
$$;
\echo ok 5 - an admin fills an open slot, logged; taken teams, fixed sides and scored matches are refused

-- ---------------------------------------------------------------------------
-- 6. Emptying a slot and undo
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  emptied jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');
  emptied := pg_temp.call(pg_temp.set_team('sf1', 'b', NULL));
  IF (SELECT b_team_id FROM public.results_matches WHERE id = pg_temp.tid('sf1')) IS NOT NULL THEN
    RAISE EXCEPTION 'the slot was not emptied';
  END IF;
END;
$$;

DO $$
DECLARE
  emptied uuid := (SELECT id FROM private.results_admin_action_logs WHERE action_type = 'match_team'
                   AND edition_id = pg_temp.tid('edition') ORDER BY created_at DESC, id DESC LIMIT 1);
  undone jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');
  undone := pg_temp.call(format('SELECT public.results_admin_undo(%L)', emptied));
  IF (SELECT b_team_id FROM public.results_matches WHERE id = pg_temp.tid('sf1')) <> pg_temp.tid('delta') THEN
    RAISE EXCEPTION 'undo did not put the team back';
  END IF;
  -- Scores were untouched by the slot edit and its undo.
  IF (SELECT num_nonnulls(score_a, score_b) FROM public.results_matches WHERE id = pg_temp.tid('sf1')) <> 0 THEN
    RAISE EXCEPTION 'undo changed the scores';
  END IF;

  -- Empty it again, give Delta 1 a place elsewhere, and undo is refused.
  PERFORM pg_temp.call(pg_temp.set_team('sf1', 'b', NULL));
  emptied := (SELECT id FROM private.results_admin_action_logs WHERE action_type = 'match_team'
              AND edition_id = pg_temp.tid('edition') ORDER BY created_at DESC, id DESC LIMIT 1);
  UPDATE public.results_matches SET b_team_id = pg_temp.tid('delta'), details = '{"b_label": "Moved"}'
  WHERE id = pg_temp.tid('sf2');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', emptied), '55000', 'undo placing a team twice');
  IF (SELECT b_team_id FROM public.results_matches WHERE id = pg_temp.tid('sf1')) IS NOT NULL THEN
    RAISE EXCEPTION 'a refused undo changed the slot';
  END IF;
END;
$$;
\echo ok 6 - emptying a slot is undone while the team has no other place

ROLLBACK;
