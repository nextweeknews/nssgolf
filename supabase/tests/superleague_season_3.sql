\set ON_ERROR_STOP on
\echo 1..4

-- Super League Season 3: the published edition loaded by its migration, and
-- the forfeit rule for matches scored by games, checked on an invented round
-- robin (competition forfeit-test). The whole file runs in one transaction
-- that is rolled back.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The Season 3 edition as the migration loaded it
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_edition bigint := (SELECT id FROM public.results_editions
                       WHERE competition_key = 'superleague' AND edition_key = '3' AND status = 'published');
  regular_id bigint := (SELECT id FROM public.results_stages WHERE edition_id = v_edition AND stage_key = 'regular');
  playoffs_id bigint := (SELECT id FROM public.results_stages WHERE edition_id = v_edition AND stage_key = 'playoffs');
BEGIN
  IF v_edition IS NULL OR regular_id IS NULL OR playoffs_id IS NULL THEN
    RAISE EXCEPTION 'Season 3 is not a published edition with a regular season and playoffs';
  END IF;

  -- Three divisions of eight numbered 1 to 24, everyone linked but oepsen.
  IF (SELECT string_agg(group_key || ':' || array_to_string(slots, ','), ' ' ORDER BY group_key) FROM (
        SELECT group_key, array_agg(slot ORDER BY slot) AS slots
        FROM public.results_stage_entries WHERE stage_id = regular_id GROUP BY group_key) AS divisions)
    IS DISTINCT FROM '1:1,2,3,4,5,6,7,8 2:9,10,11,12,13,14,15,16 3:17,18,19,20,21,22,23,24'
    OR (SELECT string_agg(display_name, ',') FROM public.results_entrants
        WHERE edition_id = v_edition AND discord_user_id IS NULL) IS DISTINCT FROM 'oepsen'
  THEN
    RAISE EXCEPTION 'expected three divisions of eight with only oepsen unlinked';
  END IF;

  -- Seven weeks of four matches per division; rounds are best of three.
  IF (SELECT count(*) FROM public.results_matches WHERE stage_id = regular_id) <> 84
    OR EXISTS (SELECT 1 FROM public.results_matches WHERE stage_id = regular_id
               GROUP BY group_key, week HAVING count(*) <> 4)
    OR EXISTS (SELECT 1 FROM public.results_matches AS match
               WHERE match.edition_id = v_edition AND match.outcome = 'normal'
                 AND (SELECT count(*) FROM public.results_match_games AS round WHERE round.match_id = match.id) NOT IN (2, 3))
  THEN
    RAISE EXCEPTION 'expected 84 regular-season matches of two or three rounds';
  END IF;

  -- Under-par scores are stored negative: Division 1 week 1, 9 and 11 under.
  IF (SELECT string_agg(concat_ws(':', round.score_a, round.score_b), ',' ORDER BY round.game_number)
      FROM public.results_match_games AS round JOIN public.results_matches AS match ON match.id = round.match_id
      WHERE match.stage_id = regular_id AND match.match_key = 'w1-8-1') IS DISTINCT FROM '-9:-11,-7:-11'
  THEN
    RAISE EXCEPTION 'expected Challonge shots under par stored as negative rounds';
  END IF;
END;
$$;
\echo ok 1 - Season 3 has three divisions of eight and best of three rounds

-- ---------------------------------------------------------------------------
-- 2. Standings, the withdrawal, the forfeit and the playoff
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_edition bigint := (SELECT id FROM public.results_editions WHERE competition_key = 'superleague' AND edition_key = '3');
  failures text;
BEGIN
  SELECT string_agg(format('%s: expected %s, got %s', display_name, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    SELECT entrant.display_name,
      concat_ws('|', CASE WHEN standing.withdrawn THEN 'withdrawn' ELSE 'active' END, standing.matches_played,
        standing.match_wins, standing.match_losses, standing.games_won, standing.games_lost, standing.diff) AS actual,
      CASE entrant.display_name
        WHEN 't_hassy' THEN 'active|7|6|1|13|4|-17'
        WHEN 'isuc_golfing' THEN 'active|7|6|1|12|4|-26'
        -- Six matches: echa1469 withdrew, so those matches are void.
        WHEN 'Joe' THEN 'active|6|5|1|11|5|-13'
        -- The week 5 forfeit is a win and a loss with no games or difference.
        WHEN 'kashipanmh3g' THEN 'active|6|4|2|8|6|-1'
        WHEN 'jason_75' THEN 'active|6|3|3|7|5|-5'
        WHEN 'echa1469' THEN 'withdrawn|0|0|0|0|0|0'
        WHEN 'Jahn' THEN 'active|7|6|1|12|3|-15'
        WHEN 'unclewheelchair' THEN 'active|7|0|7|0|14|45'
      END AS expected
    FROM public.results_round_robin_standings AS standing
    JOIN public.results_entrants AS entrant ON entrant.id = standing.entrant_id
    WHERE standing.edition_id = v_edition
  ) AS checks
  WHERE expected IS NOT NULL AND actual IS DISTINCT FROM expected;
  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'Season 3 standings differ:\n%', failures;
  END IF;

  IF (SELECT count(*) FROM public.results_matches WHERE edition_id = v_edition AND outcome = 'void') <> 7
    OR (SELECT string_agg(match_key || ':' || forfeit_side, ',') FROM public.results_matches
        WHERE edition_id = v_edition AND outcome = 'forfeit') IS DISTINCT FROM 'w5-13-9:b'
  THEN
    RAISE EXCEPTION 'expected seven void matches and one forfeit by jason_75';
  END IF;

  -- isuc_golfing beat busykinka in the final; t_hassy took 3rd place.
  IF (SELECT string_agg(state.match_key || ':' || winner.display_name, ',' ORDER BY state.match_key)
      FROM public.results_bracket_state(v_edition) AS state
      JOIN public.results_entrants AS winner ON winner.id = state.winner_entrant_id
      WHERE state.match_key LIKE 'p%')
    IS DISTINCT FROM 'p1:busykinka,p2:isuc_golfing,p3:isuc_golfing,p4:t_hassy'
  THEN
    RAISE EXCEPTION 'Season 3 playoff winners differ';
  END IF;
END;
$$;
\echo ok 2 - Season 3 standings withdrawal forfeit and playoff winners

-- ---------------------------------------------------------------------------
-- 3. A forfeit in a round robin scored by games
-- ---------------------------------------------------------------------------

INSERT INTO public.results_competitions (competition_key, display_name, kind, route_path, sort_order)
VALUES ('forfeit-test', 'Forfeit test', 'league', '/forfeit-test/', 990);

DO $$
DECLARE
  v_edition bigint;
  v_stage bigint;
  v_a bigint;
  v_b bigint;
  v_c bigint;
  failures text;
BEGIN
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('forfeit-test', '1', 'One', 1, 'draft') RETURNING id INTO v_edition;
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (v_edition, 'regular', 'Regular', 'round_robin', 1,
          '{"match_scoring": "games", "game_winner": "lower", "diff_cap": -5}') RETURNING id INTO v_stage;
  INSERT INTO public.results_entrants (edition_id, name_key, display_name) VALUES (v_edition, 'a', 'A') RETURNING id INTO v_a;
  INSERT INTO public.results_entrants (edition_id, name_key, display_name) VALUES (v_edition, 'b', 'B') RETURNING id INTO v_b;
  INSERT INTO public.results_entrants (edition_id, name_key, display_name) VALUES (v_edition, 'c', 'C') RETURNING id INTO v_c;
  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, group_key, slot)
  VALUES (v_edition, v_stage, 'a', v_a, '1', 1), (v_edition, v_stage, 'b', v_b, '1', 2), (v_edition, v_stage, 'c', v_c, '1', 3);

  INSERT INTO public.results_matches
    (edition_id, stage_id, match_key, sort_order, group_key, a_entrant_id, b_entrant_id, outcome, forfeit_side, winner_override)
  VALUES
    -- No rounds, B forfeits: A wins.
    (v_edition, v_stage, 'ab', 1, '1', v_a, v_b, 'forfeit', 'b', NULL),
    -- Rounds entered, A forfeits: C wins and the rounds count for nothing.
    (v_edition, v_stage, 'ac', 2, '1', v_a, v_c, 'forfeit', 'a', NULL),
    -- C forfeits, but the override gives the match to C.
    (v_edition, v_stage, 'bc', 3, '1', v_b, v_c, 'forfeit', 'b', 'b');
  INSERT INTO public.results_match_games (match_id, kind, game_number, score_a, score_b)
  SELECT id, 'round', game, -12, -10 FROM public.results_matches, generate_series(1, 2) AS game
  WHERE stage_id = v_stage AND match_key = 'ac';

  SELECT string_agg(format('%s: expected %s, got %s', label, expected, COALESCE(actual, 'NULL')), E'\n')
  INTO failures
  FROM (
    SELECT 'match ' || match_key AS label,
      concat_ws('|', CASE WHEN is_pending THEN 'pending' ELSE 'decided' END, games_won_a, games_won_b,
        diff_a, diff_b, result_a, result_b) AS actual,
      CASE match_key
        WHEN 'ab' THEN 'decided|0|0|0|0|W|L'
        WHEN 'ac' THEN 'decided|0|0|0|0|L|W'
        WHEN 'bc' THEN 'decided|0|0|0|0|L|W'
      END AS expected
    FROM public.results_match_game_results WHERE stage_id = v_stage
    UNION ALL
    SELECT 'standing ' || entry_id, concat_ws('|', matches_played, match_wins, match_losses, games_won, games_lost, diff),
      CASE entry_id WHEN v_a THEN '2|1|1|0|0|0' WHEN v_b THEN '2|0|2|0|0|0' WHEN v_c THEN '2|2|0|0|0|0' END
    FROM (SELECT entrant_id AS entry_id, * FROM public.results_round_robin_standings WHERE stage_id = v_stage) AS standing
  ) AS checks
  WHERE actual IS DISTINCT FROM expected;
  IF failures IS NOT NULL THEN
    RAISE EXCEPTION E'forfeit results differ:\n%', failures;
  END IF;
END;
$$;
\echo ok 3 - a round robin forfeit is a win with no games or difference

-- ---------------------------------------------------------------------------
-- 4. Season 3 is in the public read
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  payload jsonb;
BEGIN
  SET LOCAL ROLE anon;
  payload := public.published_tournament_results('superleague', '3')::jsonb;
  RESET ROLE;
  IF jsonb_array_length(payload->'matches') <> 88
    OR jsonb_array_length(payload->'match_games') <> 195
    OR jsonb_array_length(payload->'round_robin_standings') <> 24
  THEN
    RAISE EXCEPTION 'the public Season 3 read is incomplete';
  END IF;
END;
$$;
\echo ok 4 - the public read returns Season 3

ROLLBACK;
