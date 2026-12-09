-- A forfeit in a match scored by games now has a result. Until now
-- results_match_game_results only read the rounds, so a forfeit with no
-- rounds stayed pending and the round-robin standings counted nothing for
-- it, although the Results Editor can already save a forfeit on these
-- matches.
--
-- A forfeit is a win for the side that did not forfeit (or for the side
-- winner_override names) and a loss for the other, with no games won or
-- lost and no difference for either side, whatever rounds were entered.
-- Super League Season 3 has one (Division 2, week 5).
--
-- Brackets are unchanged: results_bracket_state decides a forfeit before it
-- reads these games. The view's columns are unchanged, so the standings
-- view and the published reads keep working as they are.

CREATE OR REPLACE VIEW public.results_match_game_results
WITH (security_invoker = true) AS
WITH tallies AS (
  SELECT
    match.id AS match_id,
    match.edition_id,
    match.stage_id,
    match.match_key,
    match.sort_order,
    match.round_code,
    match.group_key,
    match.week,
    match.a_entrant_id,
    match.b_entrant_id,
    match.a_team_id,
    match.b_team_id,
    match.outcome = 'void' AS is_void,
    -- The side a forfeit goes to, or NULL when the match is not a forfeit.
    CASE
      WHEN match.outcome <> 'forfeit' THEN NULL
      WHEN match.winner_override IN ('a', 'b') THEN match.winner_override
      WHEN match.forfeit_side = 'a' THEN 'b'
      ELSE 'a'
    END AS forfeit_winner,
    tally.games_a,
    tally.games_b,
    tally.diff_a,
    tally.diff_b,
    CASE
      WHEN match.outcome IN ('void', 'forfeit') THEN false
      WHEN COALESCE(stage.rules->>'pending_rule', 'all_blank') = 'first_blank' THEN NOT tally.first_a_scored
      ELSE tally.scored_cells = 0
    END AS is_pending
  FROM public.results_matches AS match
  JOIN public.results_stages AS stage
    ON stage.id = match.stage_id
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(sum(num_nonnulls(game.score_a, game.score_b, game.score_a_text, game.score_b_text)), 0)::integer
        AS scored_cells,
      COALESCE(bool_or(game.game_number = 1 AND (game.score_a IS NOT NULL OR game.score_a_text IS NOT NULL)), false)
        AS first_a_scored,
      count(*) FILTER (
        WHERE game.comparison = CASE
          WHEN COALESCE(stage.rules->>'game_winner', 'lower') = 'higher' THEN 1 ELSE -1
        END
      )::integer AS games_a,
      count(*) FILTER (
        WHERE game.comparison = CASE
          WHEN COALESCE(stage.rules->>'game_winner', 'lower') = 'higher' THEN -1 ELSE 1
        END
      )::integer AS games_b,
      COALESCE(sum(GREATEST(
        COALESCE(game.score_a, 0) - COALESCE(game.score_b, 0),
        CASE WHEN stage.rules->>'diff_cap' ~ '^-?[0-9]+$' THEN (stage.rules->>'diff_cap')::integer END
      )), 0)::integer AS diff_a,
      COALESCE(sum(GREATEST(
        COALESCE(game.score_b, 0) - COALESCE(game.score_a, 0),
        CASE WHEN stage.rules->>'diff_cap' ~ '^-?[0-9]+$' THEN (stage.rules->>'diff_cap')::integer END
      )), 0)::integer AS diff_b
    FROM (
      -- comparison is -1, 0 or 1 as side A's round score is below, level
      -- with or above side B's.
      SELECT
        round_game.*,
        CASE
          WHEN COALESCE(stage.rules->>'blank_score', 'zero') = 'high'
            AND round_game.score_a IS NULL AND round_game.score_b IS NULL THEN 0
          WHEN COALESCE(stage.rules->>'blank_score', 'zero') = 'high' AND round_game.score_a IS NULL THEN 1
          WHEN COALESCE(stage.rules->>'blank_score', 'zero') = 'high' AND round_game.score_b IS NULL THEN -1
          ELSE sign(COALESCE(round_game.score_a, 0) - COALESCE(round_game.score_b, 0))::integer
        END AS comparison
      FROM public.results_match_games AS round_game
      WHERE round_game.match_id = match.id
        AND round_game.kind = 'round'
    ) AS game
  ) AS tally
  WHERE stage.rules->>'match_scoring' = 'games'
)
SELECT
  tallies.match_id,
  tallies.edition_id,
  tallies.stage_id,
  tallies.match_key,
  tallies.sort_order,
  tallies.round_code,
  tallies.group_key,
  tallies.week,
  tallies.a_entrant_id,
  tallies.b_entrant_id,
  tallies.a_team_id,
  tallies.b_team_id,
  tallies.is_pending,
  tallies.is_void,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.forfeit_winner IS NOT NULL THEN 0
    ELSE tallies.games_a
  END AS games_won_a,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.forfeit_winner IS NOT NULL THEN 0
    ELSE tallies.games_b
  END AS games_won_b,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.forfeit_winner IS NOT NULL THEN 0
    ELSE tallies.diff_a
  END AS diff_a,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.forfeit_winner IS NOT NULL THEN 0
    ELSE tallies.diff_b
  END AS diff_b,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.forfeit_winner IS NOT NULL THEN CASE WHEN tallies.forfeit_winner = 'a' THEN 'W' ELSE 'L' END
    WHEN tallies.games_a > tallies.games_b THEN 'W'
    ELSE 'L'
  END AS result_a,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.forfeit_winner IS NOT NULL THEN CASE WHEN tallies.forfeit_winner = 'b' THEN 'W' ELSE 'L' END
    WHEN tallies.games_b > tallies.games_a THEN 'W'
    ELSE 'L'
  END AS result_b
FROM tallies;
