\set ON_ERROR_STOP on
\echo 1..10

-- Results database, phase one. Every row here is invented and the whole file
-- runs inside one transaction that is rolled back.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Row security and grants
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  relation_name text;
  api_role text;
  privilege_name text;
  results_tables text[] := ARRAY[
    'results_competitions', 'results_editions', 'results_stages', 'results_stage_rounds',
    'results_teams', 'results_entrants', 'results_matches', 'results_match_games',
    'results_stage_entries', 'results_stroke_rounds', 'results_archived_rankings', 'results_team_brands'
  ];
  results_views text[] := ARRAY[
    'results_stroke_player_totals', 'results_stroke_player_group_totals',
    'results_stroke_team_totals', 'results_stroke_team_group_totals',
    'results_match_game_results', 'results_round_robin_standings', 'results_entrant_seed_points'
  ];
  results_functions text[] := ARRAY[
    'public.results_bracket_state(bigint)', 'public.results_stage_placements(bigint)',
    'private.results_bracket_side(jsonb, bigint, bigint, boolean, bigint, text)',
    'private.results_set_updated_at()'
  ];
BEGIN
  IF (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace
        AND relname LIKE 'results\_%' AND relkind = 'r') <> cardinality(results_tables) THEN
    RAISE EXCEPTION 'the list of results tables in this test is out of date';
  END IF;
  IF (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace
        AND relname LIKE 'results\_%' AND relkind = 'v') <> cardinality(results_views) THEN
    RAISE EXCEPTION 'the list of results views in this test is out of date';
  END IF;

  FOREACH relation_name IN ARRAY results_tables LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', relation_name)::regclass) THEN
      RAISE EXCEPTION 'row security is not enabled on %', relation_name;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = relation_name) THEN
      RAISE EXCEPTION '% has a policy: phase one is service-role only', relation_name;
    END IF;
    FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF has_table_privilege(api_role, format('public.%I', relation_name), privilege_name) THEN
          RAISE EXCEPTION '% holds % on %', api_role, privilege_name, relation_name;
        END IF;
      END LOOP;
    END LOOP;
    FOREACH privilege_name IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
      IF NOT has_table_privilege('service_role', format('public.%I', relation_name), privilege_name) THEN
        RAISE EXCEPTION 'service_role lacks % on %', privilege_name, relation_name;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH relation_name IN ARRAY results_views LOOP
    IF NOT COALESCE(
      (SELECT reloptions @> ARRAY['security_invoker=true'] FROM pg_class
       WHERE oid = format('public.%I', relation_name)::regclass),
      false
    ) THEN
      RAISE EXCEPTION '% is not a security-invoker view', relation_name;
    END IF;
    IF has_table_privilege('anon', format('public.%I', relation_name), 'SELECT')
      OR has_table_privilege('authenticated', format('public.%I', relation_name), 'SELECT') THEN
      RAISE EXCEPTION 'an API role can read %', relation_name;
    END IF;
    IF NOT has_table_privilege('service_role', format('public.%I', relation_name), 'SELECT') THEN
      RAISE EXCEPTION 'service_role cannot read %', relation_name;
    END IF;
  END LOOP;

  FOREACH relation_name IN ARRAY results_functions LOOP
    IF has_function_privilege('anon', relation_name, 'EXECUTE')
      OR has_function_privilege('authenticated', relation_name, 'EXECUTE') THEN
      RAISE EXCEPTION 'an API role can execute %', relation_name;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.results_bracket_state(bigint)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.results_stage_placements(bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role cannot execute the bracket functions';
  END IF;
END;
$$;

\echo ok 1 - results tables views and functions are service-role only

-- ---------------------------------------------------------------------------
-- Fixtures, written as the service role
-- ---------------------------------------------------------------------------

SET LOCAL ROLE service_role;

INSERT INTO public.results_competitions (competition_key, display_name, kind, route_path, sort_order)
VALUES ('test-results', 'Test Results', 'league', '/test-results.html', 900);

INSERT INTO public.results_editions (id, competition_key, edition_key, label, ordinal, settings)
OVERRIDING SYSTEM VALUE
VALUES
  (910001, 'test-results', 'stroke', 'Stroke', 1, '{}'),
  (910002, 'test-results', 'games', 'Games', 2, '{"global_rating_scale":{"Gold":100,"Silver":50}}'),
  (910003, 'test-results', 'bracket', 'Bracket', 3, '{}');

INSERT INTO public.results_stages (id, edition_id, stage_key, label, format, sort_order, rules)
OVERRIDING SYSTEM VALUE
VALUES
  (920001, 910001, 'season', 'Season', 'stroke', 1,
    '{"counting_rounds":3,"blank_unplayed_total":true,"group_scoring":"sum"}'),
  (920002, 910001, 'all-stars', 'All-Stars', 'stroke', 2,
    '{"counting_rounds":2,"require_counting_rounds":true}'),
  (920003, 910001, 'championship', 'Championship', 'stroke', 3,
    '{"group_scoring":"min","total_scoring":"none","blank_unplayed_team_group":true}'),
  (920004, 910001, 'levels', 'Levels', 'stroke', 4, '{"group_scoring":"sum"}'),
  (920011, 910002, 'regular', 'Regular Season', 'round_robin', 1,
    '{"match_scoring":"games","game_winner":"lower","diff_cap":-5,"pending_rule":"all_blank"}'),
  (920012, 910002, 'playoffs', 'Playoffs', 'bracket', 2,
    '{"match_scoring":"games","game_winner":"higher","pending_rule":"first_blank"}'),
  (920013, 910002, 'promotions', 'Promotions', 'round_robin', 3,
    '{"match_scoring":"games","game_winner":"lower","diff_cap":-5,"blank_score":"high"}'),
  (920021, 910003, 'winners', 'Winners Bracket', 'bracket', 1, '{"score_required":"both","tie_winner":"b"}'),
  (920022, 910003, 'losers', 'Losers Bracket', 'bracket', 2, '{"score_required":"either"}'),
  (920023, 910003, 'divisions', 'Divisions', 'field', 3, '{}');

INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
VALUES
  (920001, '1-1', 'w1', 1, '1-1'), (920001, '1-2', 'w1', 2, '1-2'),
  (920001, '1-3', 'w1', 3, '1-3'), (920001, '1-4', 'w1', 4, '1-4'),
  (920001, '2-1', 'w2', 5, '2-1'), (920001, '2-2', 'w2', 6, '2-2'),
  (920002, 'a1', NULL, 1, 'Round 1'), (920002, 'a2', NULL, 2, 'Round 2'),
  (920002, 'a3', NULL, 3, 'Round 3'), (920002, 'a4', NULL, 4, 'Round 4'),
  (920003, 'sf-1', 'sf', 1, 'Semifinal 1'), (920003, 'sf-2', 'sf', 2, 'Semifinal 2'),
  (920003, 'f-1', 'f', 3, 'Final 1'), (920003, 'f-2', 'f', 4, 'Final 2'),
  (920004, 'l1-r1', 'level-1', 1, 'Level 1 Round 1'), (920004, 'l1-r2', 'level-1', 2, 'Level 1 Round 2'),
  (920004, 'l2-r1', 'level-2', 3, 'Level 2 Round 1');

INSERT INTO public.results_teams (id, edition_id, team_key, name, sort_order)
OVERRIDING SYSTEM VALUE
VALUES
  (930001, 910001, 'alpha', 'Alpha', 1),
  (930002, 910001, 'beta', 'Beta', 2),
  (930003, 910001, 'gamma', 'Gamma', 3),
  (930021, 910003, 'north', 'North', 1),
  (930022, 910003, 'south', 'South', 2);

INSERT INTO public.results_entrants (id, edition_id, name_key, display_name, sort_order, details)
OVERRIDING SYSTEM VALUE
VALUES
  (940001, 910001, 'stroke one', 'Stroke One', 1, '{}'),
  (940002, 910001, 'stroke two', 'Stroke Two', 2, '{}'),
  (940003, 910001, 'stroke three', 'Stroke Three', 3, '{}'),
  (940004, 910001, 'stroke four', 'Stroke Four', 4, '{}'),
  (940005, 910001, 'stroke five', 'Stroke Five', 5, '{}'),
  (940006, 910001, 'stroke six', 'Stroke Six', 6, '{}'),
  (940011, 910002, 'games a', 'Games A', 1,
    '{"signup":{"nine_hole_best":-10,"eighteen_hole_best":-20,"best_rating":1500,"peak_rank":"Gold"}}'),
  (940012, 910002, 'games b', 'Games B', 2,
    '{"signup":{"nine_hole_best":-12,"eighteen_hole_best":-18,"best_rating":1500,"peak_rank":"Gold"}}'),
  (940013, 910002, 'games c', 'Games C', 3,
    '{"signup":{"best_rating":1400,"peak_rank":"Silver"}}'),
  (940014, 910002, 'games d', 'Games D', 4,
    '{"signup":{"nine_hole_best":-30,"eighteen_hole_best":-40,"best_rating":1900,"peak_rank":"Unlisted"}}'),
  (940015, 910002, 'games e', 'Games E', 5, '{}'),
  (940021, 910003, 'bracket 1', 'Bracket 1', 1, '{}'),
  (940022, 910003, 'bracket 2', 'Bracket 2', 2, '{}'),
  (940023, 910003, 'bracket 3', 'Bracket 3', 3, '{}'),
  (940024, 910003, 'bracket 4', 'Bracket 4', 4, '{}'),
  (940025, 910003, 'bracket 5', 'Bracket 5', 5, '{}'),
  (940026, 910003, 'bracket 6', 'Bracket 6', 6, '{}'),
  (940027, 910003, 'bracket 7', 'Bracket 7', 7, '{}'),
  (940028, 910003, 'bracket 8', 'Bracket 8', 8, '{}');

-- Stroke stages: players (with the team they play for in that stage) and teams.
INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id, slot)
VALUES
  (910001, 920001, 'player:1', 940001, 930001, 1),
  (910001, 920001, 'player:2', 940002, 930001, 2),
  (910001, 920001, 'player:3', 940003, 930002, 3),
  (910001, 920001, 'player:4', 940004, 930002, 4),
  (910001, 920001, 'player:5', 940005, 930003, 5),
  (910001, 920001, 'player:6', 940006, NULL, 6),
  (910001, 920001, 'team:alpha', NULL, 930001, 1),
  (910001, 920001, 'team:beta', NULL, 930002, 2),
  (910001, 920001, 'team:gamma', NULL, 930003, 3),
  (910001, 920002, 'player:1', 940001, NULL, 1),
  (910001, 920002, 'player:2', 940002, NULL, 2),
  (910001, 920002, 'player:3', 940003, NULL, 3),
  (910001, 920003, 'player:1', 940001, 930001, 1),
  (910001, 920003, 'player:2', 940002, 930001, 2),
  (910001, 920003, 'player:3', 940003, 930002, 3),
  (910001, 920003, 'player:4', 940004, 930002, 4),
  (910001, 920003, 'team:alpha', NULL, 930001, 1),
  (910001, 920003, 'team:beta', NULL, 930002, 2),
  (910001, 920004, 'player:1', 940001, NULL, 1),
  (910001, 920004, 'player:2', 940002, NULL, 2);

-- A short-handed team's ruling: this player gives the team their four lowest
-- rounds, while their own score stays the best three.
UPDATE public.results_stage_entries
SET details = '{"team_counting_rounds":4}'
WHERE stage_id = 920001 AND entry_key = 'player:1';

INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
VALUES
  -- Season: best three of the rounds played.
  (910001, 920001, 940001, '1-1', -5), (910001, 920001, 940001, '1-2', -7),
  (910001, 920001, 940001, '1-3', -3), (910001, 920001, 940001, '1-4', -6),
  (910001, 920001, 940001, '2-1', -8),
  (910001, 920001, 940002, '1-1', -4), (910001, 920001, 940002, '1-2', -2),
  (910001, 920001, 940003, '1-1', -9), (910001, 920001, 940003, '2-1', -9),
  (910001, 920001, 940003, '2-2', -3),
  (910001, 920001, 940004, '1-1', 0),
  (910001, 920001, 940006, '1-1', -1),
  -- All-Stars: best two of four, nothing until two rounds are in.
  (910001, 920002, 940001, 'a1', -5), (910001, 920002, 940001, 'a2', -3),
  (910001, 920002, 940001, 'a3', -9),
  (910001, 920002, 940002, 'a1', -4),
  -- Championship: the better of two rounds in each of semifinal and final.
  (910001, 920003, 940001, 'sf-1', -6), (910001, 920003, 940001, 'sf-2', -8),
  (910001, 920003, 940001, 'f-1', -4),
  (910001, 920003, 940002, 'sf-1', -5),
  -- An even-par round: the team's phase total is a real 0, not a blank.
  (910001, 920003, 940003, 'sf-1', 0),
  -- Levels: every round counts.
  (910001, 920004, 940001, 'l1-r1', -3), (910001, 920004, 940001, 'l1-r2', -4),
  (910001, 920004, 940001, 'l2-r1', -5),
  (910001, 920004, 940002, 'l1-r1', 2);

-- Games stages.
INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, group_key, slot)
VALUES
  (910002, 920011, 'player:a', 940011, 'division-1', 1),
  (910002, 920011, 'player:b', 940012, 'division-1', 2),
  (910002, 920011, 'player:c', 940013, 'division-1', 3),
  (910002, 920011, 'player:d', 940014, 'division-1', 4),
  (910002, 920011, 'player:e', 940015, 'division-1', 5);

-- Games E withdrew: the entry is flagged and each of their matches is void.
UPDATE public.results_stage_entries SET withdrawn = true WHERE stage_id = 920011 AND entry_key = 'player:e';

INSERT INTO public.results_matches
  (id, edition_id, stage_id, match_key, sort_order, week, group_key, a_entrant_id, b_entrant_id)
OVERRIDING SYSTEM VALUE
VALUES
  (950011, 910002, 920011, 'w1-1-2', 1, 1, 'division-1', 940011, 940012),
  (950012, 910002, 920011, 'w1-1-3', 2, 1, 'division-1', 940011, 940013),
  (950013, 910002, 920011, 'w2-2-3', 3, 2, 'division-1', 940012, 940013),
  (950014, 910002, 920011, 'w2-3-4', 4, 2, 'division-1', 940013, 940014),
  (950015, 910002, 920012, 'p1', 1, NULL, NULL, 940011, 940012),
  (950016, 910002, 920012, 'p2', 2, NULL, NULL, 940013, 940014),
  (950017, 910002, 920013, 'w1-1-2', 1, 1, NULL, 940011, 940012),
  (950018, 910002, 920011, 'tiebreak-1', 5, NULL, NULL, 940012, 940014),
  (950019, 910002, 920011, 'w3-1-5', 6, 3, 'division-1', 940011, 940015),
  (950020, 910002, 920011, 'w3-5-3', 7, 3, 'division-1', 940015, 940013);

UPDATE public.results_matches SET outcome = 'void' WHERE id IN (950019, 950020);

-- A tiebreak counts in the win-loss record only.
UPDATE public.results_matches SET round_code = 'tiebreak' WHERE id = 950018;

INSERT INTO public.results_match_games (match_id, kind, game_number, score_a, score_b)
VALUES
  -- Level on games: a loss for both. Round 1 difference is capped at -5.
  (950011, 'round', 1, 60, 66), (950011, 'round', 2, 70, 68), (950011, 'round', 3, 65, 65),
  (950012, 'round', 1, 60, 61), (950012, 'round', 2, 62, 70), (950012, 'round', 3, 66, 64),
  -- 950013 has no games: pending.
  -- A blank against a filled score counts as 0.
  (950014, 'round', 1, NULL, 70),
  -- Pending until side A's first round is entered.
  (950015, 'round', 1, NULL, 3),
  -- Higher score wins the game; no cap; sudden death is not a round.
  (950016, 'round', 1, 5, 3), (950016, 'round', 2, 2, 4), (950016, 'round', 3, 6, 1),
  (950016, 'sudden_death', 1, 1, 9),
  -- A blank ranks above every number here, so the 0 beside it takes round 3,
  -- while the difference still reads the blank as 0.
  (950017, 'round', 1, -1, 0), (950017, 'round', 2, -1, 0), (950017, 'round', 3, NULL, 0),
  (950018, 'round', 1, -12, -10), (950018, 'round', 2, -12, -11),
  -- Scores left on a void match are not results.
  (950019, 'round', 1, -1, 0), (950019, 'round', 2, -1, 0);

-- Brackets.
INSERT INTO public.results_matches
  (id, edition_id, stage_id, match_key, sort_order,
   a_entrant_id, a_team_id, a_from_match_id, a_from_outcome, a_is_bye,
   b_entrant_id, b_team_id, b_from_match_id, b_from_outcome, b_is_bye,
   score_a, score_b, outcome, forfeit_side, winner_override)
OVERRIDING SYSTEM VALUE
VALUES
  (950021, 910003, 920021, '1', 1, 940021, NULL, NULL, NULL, false, NULL, NULL, NULL, NULL, true,
    NULL, NULL, 'normal', NULL, NULL),
  (950022, 910003, 920021, '2', 2, 940022, NULL, NULL, NULL, false, 940023, NULL, NULL, NULL, false,
    3, 1, 'normal', NULL, NULL),
  (950023, 910003, 920021, '3', 3, 940024, NULL, NULL, NULL, false, 940025, NULL, NULL, NULL, false,
    2, 2, 'normal', NULL, NULL),
  (950024, 910003, 920021, '4', 4, 940026, NULL, NULL, NULL, false, 940027, NULL, NULL, NULL, false,
    NULL, NULL, 'forfeit', 'a', NULL),
  (950025, 910003, 920021, '5', 5, NULL, NULL, 950021, 'winner', false, NULL, NULL, 950022, 'winner', false,
    1, 4, 'normal', NULL, NULL),
  (950026, 910003, 920021, '6', 6, NULL, NULL, 950023, 'winner', false, NULL, NULL, 950024, 'winner', false,
    5, NULL, 'normal', NULL, NULL),
  (950027, 910003, 920021, '7', 7, NULL, NULL, 950025, 'winner', false, NULL, NULL, 950026, 'winner', false,
    NULL, NULL, 'normal', NULL, NULL),
  (950028, 910003, 920021, '8', 8, 940028, NULL, NULL, NULL, false, 940026, NULL, NULL, NULL, false,
    1, 5, 'normal', NULL, 'a'),
  (950029, 910003, 920021, '9', 9, 940023, NULL, NULL, NULL, false, 940024, NULL, NULL, NULL, false,
    NULL, NULL, 'void', NULL, NULL),
  (950030, 910003, 920021, '10', 10, NULL, 930021, NULL, NULL, false, NULL, 930022, NULL, NULL, false,
    3, 1, 'normal', NULL, NULL),
  (950031, 910003, 920022, '1', 1, NULL, NULL, 950022, 'loser', false, NULL, NULL, 950023, 'loser', false,
    2, NULL, 'normal', NULL, NULL),
  (950032, 910003, 920022, '2', 2, NULL, NULL, 950021, 'loser', false, NULL, NULL, 950024, 'loser', false,
    NULL, NULL, 'normal', NULL, NULL),
  (950033, 910003, 920022, '3', 3, NULL, NULL, 950031, 'winner', false, NULL, NULL, 950029, 'loser', false,
    NULL, NULL, 'normal', NULL, NULL),
  (950034, 910003, 920022, '4', 4, 940027, NULL, NULL, NULL, false, 940028, NULL, NULL, NULL, false,
    2, 2, 'normal', NULL, NULL);

INSERT INTO public.results_stage_entries
  (id, edition_id, stage_id, entry_key, from_match_id, from_outcome, group_key, slot)
OVERRIDING SYSTEM VALUE
VALUES
  (960021, 910003, 920023, 'division-1:1', 950025, 'winner', 'division-1', 1),
  (960022, 910003, 920023, 'division-1:2', 950025, 'loser', 'division-1', 2),
  (960023, 910003, 920023, 'division-2:1', 950021, 'loser', 'division-2', 1),
  (960024, 910003, 920023, 'division-2:2', 950027, 'winner', 'division-2', 2),
  (960025, 910003, 920023, 'division-3:1', 950030, 'winner', 'division-3', 1);

INSERT INTO public.results_archived_rankings
  (competition_key, season, "position", rank, discord_user_id, player_name, rating)
VALUES
  ('test-results', 1, 1, 1, '900000000000000001', 'Archive One', 1712.5),
  ('test-results', 1, 2, 1, NULL, 'Archive Two', 1712.5);

RESET ROLE;

-- ---------------------------------------------------------------------------
-- 2. API roles can neither read nor write, even with rows present
-- ---------------------------------------------------------------------------

-- The statements every API role must be refused, kept in a transaction-local
-- setting so each role's block reads the same list.
--
-- The two bracket functions are deliberately not called here. In the pinned
-- local Postgres image, a function call that is refused for anon or
-- authenticated ends the server process (a segmentation fault while the
-- permission error is reported), which would take the shared local stack
-- down with it. Step 1 checks their EXECUTE privilege from the catalog.
SELECT set_config('results_test.refused_statements', array_to_string(ARRAY[
  $sql$SELECT count(*) FROM public.results_competitions$sql$,
  $sql$SELECT count(*) FROM public.results_editions$sql$,
  $sql$SELECT count(*) FROM public.results_stages$sql$,
  $sql$SELECT count(*) FROM public.results_stage_rounds$sql$,
  $sql$SELECT count(*) FROM public.results_teams$sql$,
  $sql$SELECT count(*) FROM public.results_entrants$sql$,
  $sql$SELECT count(*) FROM public.results_matches$sql$,
  $sql$SELECT count(*) FROM public.results_match_games$sql$,
  $sql$SELECT count(*) FROM public.results_stage_entries$sql$,
  $sql$SELECT count(*) FROM public.results_stroke_rounds$sql$,
  $sql$SELECT count(*) FROM public.results_archived_rankings$sql$,
  $sql$INSERT INTO public.results_competitions (competition_key, display_name, kind) VALUES ('intruder', 'Intruder', 'league')$sql$,
  $sql$UPDATE public.results_stroke_rounds SET score = -99$sql$,
  $sql$UPDATE public.results_matches SET winner_override = 'a'$sql$,
  $sql$DELETE FROM public.results_entrants$sql$,
  $sql$SELECT count(*) FROM public.results_stroke_player_totals$sql$,
  $sql$SELECT count(*) FROM public.results_stroke_player_group_totals$sql$,
  $sql$SELECT count(*) FROM public.results_stroke_team_totals$sql$,
  $sql$SELECT count(*) FROM public.results_stroke_team_group_totals$sql$,
  $sql$SELECT count(*) FROM public.results_match_game_results$sql$,
  $sql$SELECT count(*) FROM public.results_round_robin_standings$sql$,
  $sql$SELECT count(*) FROM public.results_entrant_seed_points$sql$
], E'\n'), true) IS NOT NULL AS refused_statements_ready;

SET LOCAL ROLE anon;

DO $$
DECLARE
  statement text;
  allowed boolean;
BEGIN
  FOREACH statement IN ARRAY string_to_array(current_setting('results_test.refused_statements'), E'\n') LOOP
    allowed := true;
    BEGIN
      EXECUTE statement;
    EXCEPTION
      WHEN insufficient_privilege THEN allowed := false;
    END;
    IF allowed THEN
      RAISE EXCEPTION 'anon was allowed to run: %', statement;
    END IF;
  END LOOP;
END;
$$;

RESET ROLE;
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  statement text;
  allowed boolean;
BEGIN
  FOREACH statement IN ARRAY string_to_array(current_setting('results_test.refused_statements'), E'\n') LOOP
    allowed := true;
    BEGIN
      EXECUTE statement;
    EXCEPTION
      WHEN insufficient_privilege THEN allowed := false;
    END;
    IF allowed THEN
      RAISE EXCEPTION 'authenticated was allowed to run: %', statement;
    END IF;
  END LOOP;
END;
$$;

RESET ROLE;


\echo ok 2 - anon and authenticated cannot read or write results data

-- ---------------------------------------------------------------------------
-- 3. Keys and constraints
-- ---------------------------------------------------------------------------

SET LOCAL ROLE service_role;

DO $$
DECLARE
  check_case record;
  raised text;
  before_update timestamp with time zone;
BEGIN
  FOR check_case IN
    SELECT * FROM (VALUES
      ('duplicate edition key', 'unique_violation',
        $sql$INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal)
             VALUES ('test-results', 'stroke', 'Again', 9)$sql$),
      ('duplicate stage key', 'unique_violation',
        $sql$INSERT INTO public.results_stages (edition_id, stage_key, label, format)
             VALUES (910001, 'season', 'Again', 'stroke')$sql$),
      ('duplicate round order', 'unique_violation',
        $sql$INSERT INTO public.results_stage_rounds (stage_id, round_key, round_order, label)
             VALUES (920001, 'extra', 1, 'Extra')$sql$),
      ('duplicate entrant name', 'unique_violation',
        $sql$INSERT INTO public.results_entrants (edition_id, name_key, display_name)
             VALUES (910001, 'stroke one', 'Stroke One Again')$sql$),
      ('duplicate match key', 'unique_violation',
        $sql$INSERT INTO public.results_matches (edition_id, stage_id, match_key, sort_order)
             VALUES (910003, 920021, '1', 99)$sql$),
      ('duplicate game', 'unique_violation',
        $sql$INSERT INTO public.results_match_games (match_id, kind, game_number, score_a)
             VALUES (950011, 'round', 1, 61)$sql$),
      ('entrant entered twice in a stage', 'unique_violation',
        $sql$INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id)
             VALUES (910001, 920001, 'player:1-again', 940001)$sql$),
      ('team entered twice in a stage', 'unique_violation',
        $sql$INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, team_id)
             VALUES (910001, 920001, 'team:alpha-again', 930001)$sql$),
      ('duplicate stroke round', 'unique_violation',
        $sql$INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
             VALUES (910001, 920001, 940001, '1-1', -1)$sql$),
      ('duplicate archive position', 'unique_violation',
        $sql$INSERT INTO public.results_archived_rankings (competition_key, season, "position", player_name)
             VALUES ('test-results', 1, 1, 'Archive Again')$sql$),
      ('competition key format', 'check_violation',
        $sql$INSERT INTO public.results_competitions (competition_key, display_name, kind)
             VALUES ('Bad Key', 'Bad', 'league')$sql$),
      ('competition kind', 'check_violation',
        $sql$INSERT INTO public.results_competitions (competition_key, display_name, kind)
             VALUES ('bad-kind', 'Bad', 'cup')$sql$),
      ('edition status', 'check_violation',
        $sql$UPDATE public.results_editions SET status = 'open' WHERE id = 910001$sql$),
      ('edition settings must be an object', 'check_violation',
        $sql$UPDATE public.results_editions SET settings = '[]' WHERE id = 910001$sql$),
      ('stage format', 'check_violation',
        $sql$UPDATE public.results_stages SET format = 'ladder' WHERE id = 920001$sql$),
      ('Discord ID format', 'check_violation',
        $sql$UPDATE public.results_entrants SET discord_user_id = 'someone#1234' WHERE id = 940001$sql$),
      ('seed must be positive', 'check_violation',
        $sql$UPDATE public.results_entrants SET seed = 0 WHERE id = 940001$sql$),
      ('a side is one thing only', 'check_violation',
        $sql$UPDATE public.results_matches SET a_is_bye = true WHERE id = 950022$sql$),
      ('feeder needs an outcome', 'check_violation',
        $sql$UPDATE public.results_matches SET a_from_outcome = NULL WHERE id = 950025$sql$),
      ('feeder outcome value', 'check_violation',
        $sql$UPDATE public.results_matches SET a_from_outcome = 'draw' WHERE id = 950025$sql$),
      ('a match cannot feed itself', 'check_violation',
        $sql$UPDATE public.results_matches SET a_from_match_id = 950025 WHERE id = 950025$sql$),
      ('forfeit names a side', 'check_violation',
        $sql$UPDATE public.results_matches SET outcome = 'forfeit' WHERE id = 950022$sql$),
      ('forfeit side needs a forfeit', 'check_violation',
        $sql$UPDATE public.results_matches SET forfeit_side = 'b' WHERE id = 950022$sql$),
      ('winner override value', 'check_violation',
        $sql$UPDATE public.results_matches SET winner_override = 'c' WHERE id = 950022$sql$),
      ('match outcome value', 'check_violation',
        $sql$UPDATE public.results_matches SET outcome = 'abandoned' WHERE id = 950022$sql$),
      ('game kind', 'check_violation',
        $sql$INSERT INTO public.results_match_games (match_id, kind, game_number, score_a)
             VALUES (950011, 'playoff', 1, 1)$sql$),
      ('game needs a value', 'check_violation',
        $sql$INSERT INTO public.results_match_games (match_id, kind, game_number)
             VALUES (950011, 'round', 9)$sql$),
      ('stage entry needs a subject', 'check_violation',
        $sql$INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key)
             VALUES (910001, 920001, 'nobody')$sql$),
      ('stage entry is a player or a match result', 'check_violation',
        $sql$INSERT INTO public.results_stage_entries
               (edition_id, stage_id, entry_key, entrant_id, from_match_id, from_outcome)
             VALUES (910003, 920023, 'both', 940021, 950022, 'winner')$sql$),
      ('a match-result entry cannot be withdrawn', 'check_violation',
        $sql$UPDATE public.results_stage_entries SET withdrawn = true WHERE id = 960021$sql$),
      ('the old no-contest outcome is gone', 'check_violation',
        $sql$UPDATE public.results_matches SET outcome = 'no_contest' WHERE id = 950022$sql$),
      ('archive position must be positive', 'check_violation',
        $sql$INSERT INTO public.results_archived_rankings (competition_key, season, "position", player_name)
             VALUES ('test-results', 1, 0, 'Archive Zero')$sql$),
      ('stroke score is required', 'not_null_violation',
        $sql$INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
             VALUES (910001, 920001, 940005, '1-1', NULL)$sql$),
      ('entrant from another edition in a match', 'foreign_key_violation',
        $sql$UPDATE public.results_matches SET a_entrant_id = 940011 WHERE id = 950022$sql$),
      ('feeder from another edition', 'foreign_key_violation',
        $sql$UPDATE public.results_matches SET a_from_match_id = 950011 WHERE id = 950025$sql$),
      ('team from another edition', 'foreign_key_violation',
        $sql$UPDATE public.results_entrants SET team_id = 930021 WHERE id = 940001$sql$),
      ('stage from another edition', 'foreign_key_violation',
        $sql$INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id)
             VALUES (910001, 920011, 'wrong-stage', 940006)$sql$),
      ('stroke round the stage does not have', 'foreign_key_violation',
        $sql$INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
             VALUES (910001, 920001, 940005, '9-9', -1)$sql$),
      ('entrant still used by a match', 'foreign_key_violation',
        $sql$DELETE FROM public.results_entrants WHERE id = 940022$sql$),
      ('competition still used by an edition', 'foreign_key_violation',
        $sql$DELETE FROM public.results_competitions WHERE competition_key = 'test-results'$sql$)
    ) AS cases(label, expected, statement)
  LOOP
    raised := NULL;
    BEGIN
      EXECUTE check_case.statement;
    EXCEPTION
      WHEN unique_violation THEN raised := 'unique_violation';
      WHEN check_violation THEN raised := 'check_violation';
      WHEN not_null_violation THEN raised := 'not_null_violation';
      WHEN foreign_key_violation THEN raised := 'foreign_key_violation';
    END;
    IF raised IS DISTINCT FROM check_case.expected THEN
      RAISE EXCEPTION '%: expected %, got %', check_case.label, check_case.expected, COALESCE(raised, 'no error');
    END IF;
  END LOOP;

  -- updated_at follows the statement that changed the row.
  UPDATE public.results_teams SET updated_at = '2000-01-01T00:00:00Z' WHERE id = 930003;
  SELECT updated_at INTO before_update FROM public.results_teams WHERE id = 930003;
  IF before_update <> statement_timestamp() THEN
    RAISE EXCEPTION 'updated_at was not set by the trigger';
  END IF;

  -- A renamed round key follows through to the scores entered under it.
  UPDATE public.results_stage_rounds SET round_key = 'l2-first' WHERE stage_id = 920004 AND round_key = 'l2-r1';
  IF NOT EXISTS (
    SELECT 1 FROM public.results_stroke_rounds
    WHERE stage_id = 920004 AND entrant_id = 940001 AND round_key = 'l2-first' AND score = -5
  ) THEN
    RAISE EXCEPTION 'renaming a round did not carry its scores';
  END IF;
END;
$$;

\echo ok 3 - natural keys checks and cross-edition references are enforced

-- ---------------------------------------------------------------------------
-- 4. Stroke stage: best three rounds, weekly sums, team totals and ranks
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  failures text;
BEGIN
  SELECT string_agg(format('%s: expected %s, got %s', label, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    SELECT 'player ' || entrant_id AS label,
      concat_ws('|', COALESCE(total::text, 'blank'), COALESCE(total_rank::text, 'blank'), list_position,
        rounds_played, array_to_string(counting_scores, ',')) AS actual,
      CASE entrant_id
        WHEN 940001 THEN '-21|1|1|5|-8,-7,-6'
        WHEN 940002 THEN '-6|3|3|2|-4,-2'
        WHEN 940003 THEN '-21|1|2|3|-9,-9,-3'
        -- A real round of 0 is an even-par total and is ranked; no round is no total.
        WHEN 940004 THEN '0|5|5|1|0'
        WHEN 940005 THEN 'blank|blank|6|0|'
        WHEN 940006 THEN '-1|4|4|1|-1'
      END AS expected
    FROM public.results_stroke_player_totals
    WHERE stage_id = 920001
    UNION ALL
    SELECT 'week ' || round_group || ' player ' || entrant_id,
      concat_ws('|', COALESCE(group_total::text, 'blank'), COALESCE(group_rank::text, 'blank'), list_position),
      CASE round_group || ':' || entrant_id
        WHEN 'w1:940001' THEN '-21|1|1'
        WHEN 'w1:940002' THEN '-6|3|3'
        WHEN 'w1:940003' THEN '-9|2|2'
        WHEN 'w1:940004' THEN '0|5|5'
        WHEN 'w1:940005' THEN 'blank|blank|6'
        WHEN 'w1:940006' THEN '-1|4|4'
        WHEN 'w2:940001' THEN '-8|2|2'
        WHEN 'w2:940002' THEN 'blank|blank|3'
        WHEN 'w2:940003' THEN '-12|1|1'
        WHEN 'w2:940004' THEN 'blank|blank|4'
        WHEN 'w2:940005' THEN 'blank|blank|5'
        WHEN 'w2:940006' THEN 'blank|blank|6'
      END
    FROM public.results_stroke_player_group_totals
    WHERE stage_id = 920001
    UNION ALL
    SELECT 'team ' || team_id,
      concat_ws('|', COALESCE(total::text, 'blank'), COALESCE(total_rank::text, 'blank'), list_position,
        players, counted_rounds),
      CASE team_id
        -- -8 -7 -6 -5 from the first player, -4 -2 from the second.
        WHEN 930001 THEN '-32|1|1|2|5'
        WHEN 930002 THEN '-21|2|2|2|4'
        WHEN 930003 THEN '0|3|3|1|0'
      END
    FROM public.results_stroke_team_totals
    WHERE stage_id = 920001
    UNION ALL
    SELECT 'team week ' || round_group || ' team ' || team_id,
      COALESCE(group_total::text, 'blank'),
      CASE round_group || ':' || team_id
        WHEN 'w1:930001' THEN '-27'
        WHEN 'w1:930002' THEN '-9'
        WHEN 'w1:930003' THEN '0'
        WHEN 'w2:930001' THEN '-8'
        WHEN 'w2:930002' THEN '-12'
        WHEN 'w2:930003' THEN '0'
      END
    FROM public.results_stroke_team_group_totals
    WHERE stage_id = 920001
  ) AS checks
  WHERE actual IS DISTINCT FROM expected;

  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'stroke stage calculations differ:\n%', failures;
  END IF;

  IF (SELECT count(*) FROM public.results_stroke_player_totals WHERE stage_id = 920001) <> 6
    OR (SELECT count(*) FROM public.results_stroke_player_group_totals WHERE stage_id = 920001) <> 12
    OR (SELECT count(*) FROM public.results_stroke_team_totals WHERE stage_id = 920001) <> 3
    OR (SELECT count(*) FROM public.results_stroke_team_group_totals WHERE stage_id = 920001) <> 6 THEN
    RAISE EXCEPTION 'a stroke view returned the wrong number of rows for the season stage';
  END IF;
END;
$$;

\echo ok 4 - best three rounds weekly sums team totals and rankings

-- ---------------------------------------------------------------------------
-- 5. All-Stars, Championship and level stages
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  failures text;
BEGIN
  SELECT string_agg(format('%s: expected %s, got %s', label, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    -- Best two of four; fewer than two rounds scores 0 and ranks behind.
    SELECT 'all-stars player ' || entrant_id AS label,
      concat_ws('|', COALESCE(total::text, 'blank'), COALESCE(total_rank::text, 'blank'),
        array_to_string(counting_scores, ',')) AS actual,
      CASE entrant_id
        WHEN 940001 THEN '-14|1|-9,-5'
        WHEN 940002 THEN '0|2|-4'
        WHEN 940003 THEN '0|2|'
      END AS expected
    FROM public.results_stroke_player_totals
    WHERE stage_id = 920002
    UNION ALL
    -- Championship: no player or team total; each phase is the better round.
    SELECT 'championship player ' || entrant_id,
      COALESCE(total::text, 'blank'),
      'blank'
    FROM public.results_stroke_player_totals
    WHERE stage_id = 920003
    UNION ALL
    SELECT 'championship ' || round_group || ' player ' || entrant_id,
      COALESCE(group_total::text, 'blank'),
      CASE round_group || ':' || entrant_id
        WHEN 'sf:940001' THEN '-8'
        WHEN 'sf:940002' THEN '-5'
        WHEN 'sf:940003' THEN '0'
        WHEN 'sf:940004' THEN '0'
        WHEN 'f:940001' THEN '-4'
        WHEN 'f:940002' THEN '0'
        WHEN 'f:940003' THEN '0'
        WHEN 'f:940004' THEN '0'
      END
    FROM public.results_stroke_player_group_totals
    WHERE stage_id = 920003
    UNION ALL
    SELECT 'championship ' || round_group || ' team ' || team_id,
      COALESCE(group_total::text, 'blank'),
      CASE round_group || ':' || team_id
        WHEN 'sf:930001' THEN '-13'
        WHEN 'sf:930002' THEN '0'
        WHEN 'f:930001' THEN '-4'
        WHEN 'f:930002' THEN 'blank'
      END
    FROM public.results_stroke_team_group_totals
    WHERE stage_id = 920003
    UNION ALL
    SELECT 'championship team ' || team_id,
      concat_ws('|', COALESCE(total::text, 'blank'), COALESCE(total_rank::text, 'blank')),
      'blank|blank'
    FROM public.results_stroke_team_totals
    WHERE stage_id = 920003
    UNION ALL
    -- Levels: every round counts towards the total; a level with no round is blank.
    SELECT 'levels player ' || entrant_id,
      concat_ws('|', COALESCE(total::text, 'blank'), total_rank, rounds_played),
      CASE entrant_id
        WHEN 940001 THEN '-12|1|3'
        WHEN 940002 THEN '2|2|1'
      END
    FROM public.results_stroke_player_totals
    WHERE stage_id = 920004
    UNION ALL
    SELECT 'levels ' || round_group || ' player ' || entrant_id,
      concat_ws('|', COALESCE(group_total::text, 'blank'), group_order),
      CASE round_group || ':' || entrant_id
        WHEN 'level-1:940001' THEN '-7|1'
        WHEN 'level-1:940002' THEN '2|1'
        WHEN 'level-2:940001' THEN '-5|3'
        WHEN 'level-2:940002' THEN 'blank|3'
      END
    FROM public.results_stroke_player_group_totals
    WHERE stage_id = 920004
  ) AS checks
  WHERE actual IS DISTINCT FROM expected;

  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'stroke rule variants differ:\n%', failures;
  END IF;

  IF (SELECT count(*) FROM public.results_stroke_player_totals WHERE stage_id IN (920002, 920003, 920004)) <> 9
    OR (SELECT count(*) FROM public.results_stroke_player_group_totals WHERE stage_id IN (920002, 920003, 920004)) <> 12
    OR (SELECT count(*) FROM public.results_stroke_team_group_totals WHERE stage_id = 920003) <> 4 THEN
    RAISE EXCEPTION 'a stroke view returned the wrong number of rows for the rule variants';
  END IF;
END;
$$;

\echo ok 5 - best two of four championship phases and level totals

-- ---------------------------------------------------------------------------
-- 6. Matches decided by games, and round-robin standings
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  failures text;
BEGIN
  SELECT string_agg(format('%s: expected %s, got %s', label, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    SELECT 'match ' || match_id AS label,
      concat_ws('|', CASE WHEN is_void THEN 'void' WHEN is_pending THEN 'pending' ELSE 'scored' END, COALESCE(games_won_a::text, 'blank'), COALESCE(games_won_b::text, 'blank'),
        COALESCE(diff_a::text, 'blank'), COALESCE(diff_b::text, 'blank'),
        COALESCE(result_a, 'blank'), COALESCE(result_b, 'blank')) AS actual,
      CASE match_id
        WHEN 950011 THEN 'scored|1|1|-3|4|L|L'
        WHEN 950012 THEN 'scored|2|1|-4|7|W|L'
        WHEN 950013 THEN 'pending|blank|blank|blank|blank|blank|blank'
        WHEN 950014 THEN 'scored|1|0|-5|70|W|L'
        WHEN 950015 THEN 'pending|blank|blank|blank|blank|blank|blank'
        WHEN 950016 THEN 'scored|2|1|5|-5|W|L'
        WHEN 950017 THEN 'scored|2|1|-2|2|W|L'
        WHEN 950018 THEN 'scored|2|0|-3|3|W|L'
        WHEN 950019 THEN 'void|blank|blank|blank|blank|blank|blank'
        WHEN 950020 THEN 'void|blank|blank|blank|blank|blank|blank'
      END AS expected
    FROM public.results_match_game_results
    WHERE edition_id = 910002
    UNION ALL
    SELECT 'standing ' || entrant_id,
      concat_ws('|', group_key, slot, CASE WHEN withdrawn THEN 'withdrawn' ELSE 'active' END,
        matches_played, match_wins, match_losses, games_won, games_lost, diff),
      CASE entrant_id
        -- Void matches against the withdrawn player add nothing to anyone.
        WHEN 940011 THEN 'division-1|1|active|2|1|1|3|2|-7'
        -- The tiebreak adds a win and a loss, and nothing to games or difference.
        WHEN 940012 THEN 'division-1|2|active|2|1|1|1|1|4'
        WHEN 940013 THEN 'division-1|3|active|2|1|1|2|2|2'
        WHEN 940014 THEN 'division-1|4|active|2|0|2|0|1|70'
        WHEN 940015 THEN 'division-1|5|withdrawn|0|0|0|0|0|0'
      END
    FROM public.results_round_robin_standings
    WHERE stage_id = 920011
  ) AS checks
  WHERE actual IS DISTINCT FROM expected;

  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'games calculations differ:\n%', failures;
  END IF;

  IF (SELECT count(*) FROM public.results_match_game_results WHERE edition_id = 910002) <> 10
    OR (SELECT count(*) FROM public.results_round_robin_standings WHERE stage_id = 920011) <> 5 THEN
    RAISE EXCEPTION 'a games view returned the wrong number of rows';
  END IF;

  IF (SELECT string_agg(concat_ws('|', match_id, status, winner_entrant_id), ',' ORDER BY match_id)
      FROM public.results_bracket_state(910002) WHERE match_id IN (950015, 950016))
    IS DISTINCT FROM '950015|pending,950016|played|940013' THEN
    RAISE EXCEPTION 'game-scored playoff status or winner differs';
  END IF;

  -- Stages that are not scored by games stay out of the view.
  IF EXISTS (SELECT 1 FROM public.results_match_game_results WHERE edition_id = 910003) THEN
    RAISE EXCEPTION 'a bracket scored by match score appeared in the games view';
  END IF;
END;
$$;

\echo ok 6 - games won capped difference pending rules void matches and standings

-- ---------------------------------------------------------------------------
-- 7. Seed points from sign-up answers
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  failures text;
BEGIN
  SELECT string_agg(format('%s: expected %s, got %s', label, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    SELECT 'seed ' || entrant_id AS label,
      concat_ws('|', COALESCE(seed_points::text, 'blank'), COALESCE(calculated_seed::text, 'blank')) AS actual,
      CASE entrant_id
        -- Level on points: the lower 9-hole best is seeded first.
        WHEN 940011 THEN '1630|2'
        WHEN 940012 THEN '1630|1'
        WHEN 940013 THEN '1450|3'
        -- A peak rank the scale does not list gives no points and no seed.
        WHEN 940014 THEN 'blank|blank'
      END AS expected
    FROM public.results_entrant_seed_points
    WHERE edition_id = 910002
  ) AS checks
  WHERE actual IS DISTINCT FROM expected;

  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'seed points differ:\n%', failures;
  END IF;

  IF (SELECT count(*) FROM public.results_entrant_seed_points WHERE edition_id = 910002) <> 4 THEN
    RAISE EXCEPTION 'the seed points view returned the wrong number of rows';
  END IF;

  -- Editions without a rating scale, and entrants without sign-up answers, are left out.
  IF EXISTS (SELECT 1 FROM public.results_entrant_seed_points WHERE edition_id IN (910001, 910003)) THEN
    RAISE EXCEPTION 'seed points were calculated without a rating scale';
  END IF;
END;
$$;

\echo ok 7 - seed points and seed order

-- ---------------------------------------------------------------------------
-- 8. Bracket winners, advancement, byes, forfeits and overrides
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  failures text;
BEGIN
  SELECT string_agg(format('%s: expected %s, got %s', label, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    SELECT 'match ' || match_id AS label,
      concat_ws('|',
        status,
        COALESCE(winner_side, '-'),
        'a=' || CASE WHEN a_is_bye THEN 'bye'
                     ELSE COALESCE(a_entrant_id::text, 'team ' || a_team_id, 'wait ' || a_pending_match_id || ' ' || a_pending_outcome, '?') END,
        'b=' || CASE WHEN b_is_bye THEN 'bye'
                     ELSE COALESCE(b_entrant_id::text, 'team ' || b_team_id, 'wait ' || b_pending_match_id || ' ' || b_pending_outcome, '?') END,
        'won=' || CASE WHEN winner_is_bye THEN 'bye' ELSE COALESCE(winner_entrant_id::text, 'team ' || winner_team_id, '-') END,
        'lost=' || CASE WHEN loser_is_bye THEN 'bye' ELSE COALESCE(loser_entrant_id::text, 'team ' || loser_team_id, '-') END,
        '#' || COALESCE(display_number::text, '-')
      ) AS actual,
      CASE match_id
        -- A bye advances the other side and is not numbered.
        WHEN 950021 THEN 'bye|a|a=940021|b=bye|won=940021|lost=bye|#-'
        WHEN 950022 THEN 'played|a|a=940022|b=940023|won=940022|lost=940023|#1'
        -- Level score: the stage gives it to side B.
        WHEN 950023 THEN 'played|b|a=940024|b=940025|won=940025|lost=940024|#2'
        WHEN 950024 THEN 'forfeit|b|a=940026|b=940027|won=940027|lost=940026|#3'
        -- Both sides come from earlier winners.
        WHEN 950025 THEN 'played|b|a=940021|b=940022|won=940022|lost=940021|#4'
        -- One score entered where both are required: still to play.
        WHEN 950026 THEN 'pending|-|a=940025|b=940027|won=-|lost=-|#5'
        WHEN 950027 THEN 'pending|-|a=940022|b=wait 950026 winner|won=-|lost=-|#6'
        -- The override beats the score.
        WHEN 950028 THEN 'played|a|a=940028|b=940026|won=940028|lost=940026|#7'
        WHEN 950029 THEN 'void|-|a=940023|b=940024|won=-|lost=-|#8'
        WHEN 950030 THEN 'played|a|a=team 930021|b=team 930022|won=team 930021|lost=team 930022|#9'
        -- Losers of the winners bracket; one score is enough in this stage.
        WHEN 950031 THEN 'played|a|a=940023|b=940024|won=940023|lost=940024|#1'
        -- The loser of a bye match is a bye.
        WHEN 950032 THEN 'bye|b|a=bye|b=940026|won=940026|lost=bye|#-'
        WHEN 950033 THEN 'pending|-|a=940023|b=wait 950029 loser|won=-|lost=-|#2'
        -- Level score with no tie rule: played, nobody advances.
        WHEN 950034 THEN 'played|-|a=940027|b=940028|won=-|lost=-|#3'
      END AS expected
    FROM public.results_bracket_state(910003)
    UNION ALL
    SELECT 'placement ' || entry_key,
      concat_ws('|', group_key, slot, from_outcome,
        CASE WHEN is_bye THEN 'bye' ELSE COALESCE(entrant_id::text, 'team ' || team_id, '-') END),
      CASE entry_key
        WHEN 'division-1:1' THEN 'division-1|1|winner|940022'
        WHEN 'division-1:2' THEN 'division-1|2|loser|940021'
        WHEN 'division-2:1' THEN 'division-2|1|loser|bye'
        WHEN 'division-2:2' THEN 'division-2|2|winner|-'
        WHEN 'division-3:1' THEN 'division-3|1|winner|team 930021'
      END
    FROM public.results_stage_placements(910003)
  ) AS checks
  WHERE actual IS DISTINCT FROM expected;

  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'bracket state differs:\n%', failures;
  END IF;

  IF (SELECT count(*) FROM public.results_bracket_state(910003)) <> 14
    OR (SELECT count(*) FROM public.results_stage_placements(910003)) <> 5 THEN
    RAISE EXCEPTION 'a bracket function returned the wrong number of rows';
  END IF;

  -- Entering the missing score decides the match and fills the next one.
  UPDATE public.results_matches SET score_b = 6 WHERE id = 950026;
  IF (SELECT concat_ws('|', status, a_entrant_id, b_entrant_id)
      FROM public.results_bracket_state(910003) WHERE match_id = 950027) IS DISTINCT FROM 'pending|940022|940027' THEN
    RAISE EXCEPTION 'a newly decided match did not advance its winner';
  END IF;

  -- A forfeit can still be awarded by hand, and a void match can name who advances.
  UPDATE public.results_matches SET winner_override = 'a' WHERE id IN (950024, 950029);
  IF (SELECT string_agg(concat_ws('|', match_id, status, winner_entrant_id), ',' ORDER BY match_id)
      FROM public.results_bracket_state(910003) WHERE match_id IN (950024, 950029, 950033))
    IS DISTINCT FROM '950024|forfeit|940026,950029|void|940023,950033|pending' THEN
    RAISE EXCEPTION 'an override on a forfeit or void match was not applied';
  END IF;
  IF (SELECT b_entrant_id FROM public.results_bracket_state(910003) WHERE match_id = 950033) IS DISTINCT FROM 940024 THEN
    RAISE EXCEPTION 'the loser of an overridden void match did not move on';
  END IF;

  -- An edition without matches returns nothing.
  IF EXISTS (SELECT 1 FROM public.results_bracket_state(910001)) THEN
    RAISE EXCEPTION 'bracket state returned rows for an edition without matches';
  END IF;
END;
$$;

\echo ok 8 - bracket winners feeder links byes forfeits and overrides

-- Every calculated array in the payload must equal the calculation view or
-- function it is read from, field for field and in the same order. The views
-- are read behind OFFSET 0, which stops the edition filter from being pushed
-- into them, so the payload's edition-only calculation is also compared with
-- the calculation over every edition. The test uses the three synthetic editions in this transaction.
UPDATE public.results_editions SET status = 'published' WHERE competition_key = 'test-results';

DO $$
DECLARE
  ed record;
  src record;
  payload jsonb;
  fields text[];
  expected jsonb;
  covered jsonb := '{}'::jsonb;
BEGIN
  FOR ed IN
    SELECT id, competition_key, edition_key FROM public.results_editions
    WHERE competition_key = 'test-results' ORDER BY competition_key, edition_key
  LOOP
    payload := public.published_tournament_results(ed.competition_key, ed.edition_key);
    FOR src IN SELECT * FROM (VALUES
      ('stroke_player_totals', 'stage_entry_id,stage_id,entrant_id,team_id,slot,rounds_played,counting_scores,total,total_rank,list_position,team_total', '(SELECT * FROM public.results_stroke_player_totals OFFSET 0) r WHERE r.edition_id = $1',
        'r.stage_id, r.list_position'),
      ('stroke_player_group_totals', 'stage_entry_id,stage_id,entrant_id,team_id,slot,round_group,group_order,rounds_played,group_total,group_rank,list_position', '(SELECT * FROM public.results_stroke_player_group_totals OFFSET 0) r WHERE r.edition_id = $1',
        'r.stage_id, r.group_order, r.list_position'),
      ('stroke_team_totals', 'stage_entry_id,stage_id,team_id,slot,players,counted_rounds,total,total_rank,list_position', '(SELECT * FROM public.results_stroke_team_totals OFFSET 0) r WHERE r.edition_id = $1',
        'r.stage_id, r.list_position'),
      ('stroke_team_group_totals', 'stage_entry_id,stage_id,team_id,slot,round_group,group_order,group_total', '(SELECT * FROM public.results_stroke_team_group_totals OFFSET 0) r WHERE r.edition_id = $1',
        'r.stage_id, r.group_order, r.stage_entry_id'),
      ('match_game_results', 'match_id,stage_id,match_key,is_pending,is_void,games_won_a,games_won_b,diff_a,diff_b,result_a,result_b', '(SELECT * FROM public.results_match_game_results OFFSET 0) r WHERE r.edition_id = $1',
        'r.stage_id, r.sort_order, r.match_id'),
      ('round_robin_standings', 'stage_entry_id,stage_id,entrant_id,group_key,slot,withdrawn,matches_played,match_wins,match_losses,games_won,games_lost,diff', '(SELECT * FROM public.results_round_robin_standings OFFSET 0) r WHERE r.edition_id = $1',
        'r.stage_id, r.slot, r.stage_entry_id'),
      ('entrant_seed_points', 'entrant_id,seed_points,calculated_seed', '(SELECT * FROM public.results_entrant_seed_points OFFSET 0) r WHERE r.edition_id = $1',
        'r.calculated_seed, r.entrant_id'),
      ('bracket_state', 'match_id,stage_id,match_key,sort_order,a_entrant_id,a_team_id,a_is_bye,a_pending_match_id,a_pending_outcome,b_entrant_id,b_team_id,b_is_bye,b_pending_match_id,b_pending_outcome,status,winner_side,winner_entrant_id,winner_team_id,winner_is_bye,loser_entrant_id,loser_team_id,loser_is_bye,display_number', 'public.results_bracket_state($1) r', 'r.stage_id, r.sort_order, r.match_id'),
      ('stage_placements', 'stage_entry_id,stage_id,entry_key,group_key,slot,from_match_id,from_outcome,entrant_id,team_id,is_bye', 'public.results_stage_placements($1) r', 'r.stage_id, r.slot, r.stage_entry_id')
    ) AS source(payload_key, public_fields, from_clause, order_by) LOOP
      fields := string_to_array(src.public_fields, ',');
      EXECUTE format(
        'SELECT COALESCE(jsonb_agg((SELECT jsonb_object_agg(f, to_jsonb(r)->f) FROM unnest($2::text[]) f) ORDER BY %s), ''[]'') FROM %s',
        src.order_by, src.from_clause)
      INTO expected USING ed.id, fields;
      IF payload->src.payload_key IS DISTINCT FROM expected THEN
        RAISE EXCEPTION '%/% payload % differs from its calculation source',
          ed.competition_key, ed.edition_key, src.payload_key;
      END IF;
      IF jsonb_array_length(expected) > 0 THEN
        covered := covered || jsonb_build_object(src.payload_key, true);
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_object_keys(covered)) <> 9 THEN
    RAISE EXCEPTION 'published fixtures give rows for only these calculated arrays: %', covered;
  END IF;
END;
$$;
\echo ok 9 - published calculations match the complete views and functions

-- ---------------------------------------------------------------------------
-- 10. Removing an edition's stages removes what hangs from them
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  DELETE FROM public.results_stage_entries WHERE edition_id = 910003;
  DELETE FROM public.results_stages WHERE edition_id IN (910001, 910002, 910003);
  IF EXISTS (SELECT 1 FROM public.results_matches WHERE edition_id IN (910002, 910003))
    OR EXISTS (SELECT 1 FROM public.results_match_games WHERE match_id BETWEEN 950011 AND 950034)
    OR EXISTS (SELECT 1 FROM public.results_stroke_rounds WHERE edition_id = 910001)
    OR EXISTS (SELECT 1 FROM public.results_stage_rounds WHERE stage_id BETWEEN 920001 AND 920004)
    OR EXISTS (SELECT 1 FROM public.results_stage_entries WHERE edition_id IN (910001, 910002, 910003)) THEN
    RAISE EXCEPTION 'deleting stages left rows behind';
  END IF;
  DELETE FROM public.results_editions WHERE competition_key = 'test-results';
  IF EXISTS (SELECT 1 FROM public.results_entrants WHERE edition_id IN (910001, 910002, 910003))
    OR EXISTS (SELECT 1 FROM public.results_teams WHERE edition_id IN (910001, 910002, 910003)) THEN
    RAISE EXCEPTION 'deleting editions left entrants or teams behind';
  END IF;
  DELETE FROM public.results_archived_rankings WHERE competition_key = 'test-results';
  DELETE FROM public.results_competitions WHERE competition_key = 'test-results';
END;
$$;

RESET ROLE;

\echo ok 10 - deleting stages and editions cascades to their rows
ROLLBACK;
