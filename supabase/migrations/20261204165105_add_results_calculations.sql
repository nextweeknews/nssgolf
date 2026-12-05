-- Results database, phase one: the calculations the Google Sheets held as
-- formulas, reproduced over the raw-input tables (see
-- docs/tournament-results-database.md for each rule and its sheet formula).
--
-- Nothing here is stored. Every view is a security-invoker view, so table RLS
-- still applies, and no view or function is granted to anon or authenticated
-- in this phase: only the service role can read them.

-- ---------------------------------------------------------------------------
-- Stroke stages (Pro League stages, All-Stars and Championship; Noptational)
-- ---------------------------------------------------------------------------
--
-- Stage rules read here (results_stages.rules):
--   counting_rounds          lowest N rounds are summed; absent = every round
--   require_counting_rounds  fewer than N rounds scores 0 (All-Stars)
--   blank_unplayed_total     a player with no round has no total, instead of
--                            a total of 0 (Pro League stages)
--   total_scoring            'counting' (default) or 'none' (no player total)
--   group_scoring            'sum' (default) or 'min' for a week or level
--   blank_unplayed_team_group  a team none of whose players has a round in
--                            the group has no group total, instead of 0
--
-- A total of exactly 0 that comes from real rounds is a total like any
-- other and is ranked. (The Pro League formulas show every 0 as blank,
-- IF(SUM(...)=0,"",SUM(...)), which also hides a real even-par total; that
-- is an oversight in the sheet and is not reproduced.) A 'sum' group total
-- with no round in the group is always blank.
--
-- A player's stage entry may set details.team_counting_rounds: that player
-- then gives the team their lowest N rounds instead of the stage's number
-- (Pro League Season 5: a three-player team counted four rounds each).

CREATE VIEW public.results_stroke_player_totals
WITH (security_invoker = true) AS
WITH entries AS (
  SELECT
    entry.id AS stage_entry_id,
    entry.edition_id,
    entry.stage_id,
    entry.entrant_id,
    entry.team_id,
    entry.slot,
    CASE
      WHEN stage.rules->>'counting_rounds' ~ '^[0-9]+$'
        THEN (stage.rules->>'counting_rounds')::integer
    END AS counting_rounds,
    CASE
      WHEN entry.details->>'team_counting_rounds' ~ '^[0-9]+$'
        THEN (entry.details->>'team_counting_rounds')::integer
      WHEN stage.rules->>'counting_rounds' ~ '^[0-9]+$'
        THEN (stage.rules->>'counting_rounds')::integer
    END AS team_counting_rounds,
    COALESCE(stage.rules->>'require_counting_rounds', '') = 'true' AS require_counting_rounds,
    COALESCE(stage.rules->>'blank_unplayed_total', '') = 'true' AS blank_unplayed_total,
    COALESCE(stage.rules->>'total_scoring', 'counting') AS total_scoring
  FROM public.results_stage_entries AS entry
  JOIN public.results_stages AS stage
    ON stage.id = entry.stage_id
  WHERE stage.format = 'stroke'
    AND entry.entrant_id IS NOT NULL
),
scored AS (
  SELECT
    entries.*,
    summary.rounds_played,
    summary.counting_scores,
    summary.counting_sum,
    summary.team_sum
  FROM entries
  CROSS JOIN LATERAL (
    SELECT
      count(*)::integer AS rounds_played,
      COALESCE(
        array_agg(ordered.score ORDER BY ordered.score_position)
          FILTER (WHERE entries.counting_rounds IS NULL OR ordered.score_position <= entries.counting_rounds),
        '{}'::integer[]
      ) AS counting_scores,
      COALESCE(
        sum(ordered.score)
          FILTER (WHERE entries.counting_rounds IS NULL OR ordered.score_position <= entries.counting_rounds),
        0
      )::integer AS counting_sum,
      COALESCE(
        sum(ordered.score)
          FILTER (WHERE entries.team_counting_rounds IS NULL OR ordered.score_position <= entries.team_counting_rounds),
        0
      )::integer AS team_sum
    FROM (
      SELECT
        stroke_round.score,
        row_number() OVER (ORDER BY stroke_round.score, stage_round.round_order) AS score_position
      FROM public.results_stroke_rounds AS stroke_round
      JOIN public.results_stage_rounds AS stage_round
        ON stage_round.stage_id = stroke_round.stage_id
       AND stage_round.round_key = stroke_round.round_key
      WHERE stroke_round.stage_id = entries.stage_id
        AND stroke_round.entrant_id = entries.entrant_id
    ) AS ordered
  ) AS summary
),
totals AS (
  SELECT
    scored.*,
    CASE
      WHEN scored.total_scoring = 'none' THEN NULL
      WHEN scored.require_counting_rounds
        AND scored.rounds_played < COALESCE(scored.counting_rounds, 0) THEN 0
      WHEN scored.blank_unplayed_total AND scored.rounds_played = 0 THEN NULL
      ELSE scored.counting_sum
    END AS total,
    CASE
      WHEN scored.total_scoring = 'none' THEN NULL
      WHEN scored.require_counting_rounds
        AND scored.rounds_played < COALESCE(scored.counting_rounds, 0) THEN 0
      WHEN scored.blank_unplayed_total AND scored.rounds_played = 0 THEN NULL
      ELSE scored.team_sum
    END AS team_total
  FROM scored
)
SELECT
  totals.stage_entry_id,
  totals.edition_id,
  totals.stage_id,
  totals.entrant_id,
  totals.team_id,
  totals.slot,
  totals.rounds_played,
  totals.counting_scores,
  totals.total,
  CASE
    WHEN totals.total IS NOT NULL
      THEN rank() OVER (PARTITION BY totals.stage_id, (totals.total IS NULL) ORDER BY totals.total)::integer
  END AS total_rank,
  row_number() OVER (
    PARTITION BY totals.stage_id
    ORDER BY totals.total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
  )::integer AS list_position,
  totals.team_total
FROM totals;

CREATE VIEW public.results_stroke_player_group_totals
WITH (security_invoker = true) AS
WITH stage_groups AS (
  SELECT
    stage_round.stage_id,
    stage_round.round_group,
    min(stage_round.round_order) AS group_order
  FROM public.results_stage_rounds AS stage_round
  WHERE stage_round.round_group IS NOT NULL
  GROUP BY stage_round.stage_id, stage_round.round_group
),
entries AS (
  SELECT
    entry.id AS stage_entry_id,
    entry.edition_id,
    entry.stage_id,
    entry.entrant_id,
    entry.team_id,
    entry.slot,
    COALESCE(stage.rules->>'group_scoring', 'sum') AS group_scoring
  FROM public.results_stage_entries AS entry
  JOIN public.results_stages AS stage
    ON stage.id = entry.stage_id
  WHERE stage.format = 'stroke'
    AND entry.entrant_id IS NOT NULL
),
totals AS (
  SELECT
    entries.stage_entry_id,
    entries.edition_id,
    entries.stage_id,
    entries.entrant_id,
    entries.team_id,
    entries.slot,
    stage_groups.round_group,
    stage_groups.group_order,
    summary.rounds_played,
    CASE
      WHEN entries.group_scoring = 'min' THEN COALESCE(summary.lowest_score, 0)
      WHEN summary.rounds_played = 0 THEN NULL
      ELSE summary.score_sum
    END AS group_total
  FROM entries
  JOIN stage_groups
    ON stage_groups.stage_id = entries.stage_id
  CROSS JOIN LATERAL (
    SELECT
      count(*)::integer AS rounds_played,
      COALESCE(sum(stroke_round.score), 0)::integer AS score_sum,
      min(stroke_round.score) AS lowest_score
    FROM public.results_stroke_rounds AS stroke_round
    JOIN public.results_stage_rounds AS stage_round
      ON stage_round.stage_id = stroke_round.stage_id
     AND stage_round.round_key = stroke_round.round_key
    WHERE stroke_round.stage_id = entries.stage_id
      AND stroke_round.entrant_id = entries.entrant_id
      AND stage_round.round_group = stage_groups.round_group
  ) AS summary
)
SELECT
  totals.stage_entry_id,
  totals.edition_id,
  totals.stage_id,
  totals.entrant_id,
  totals.team_id,
  totals.slot,
  totals.round_group,
  totals.group_order,
  totals.rounds_played,
  totals.group_total,
  CASE
    WHEN totals.group_total IS NOT NULL
      THEN rank() OVER (
        PARTITION BY totals.stage_id, totals.round_group, (totals.group_total IS NULL)
        ORDER BY totals.group_total
      )::integer
  END AS group_rank,
  row_number() OVER (
    PARTITION BY totals.stage_id, totals.round_group
    ORDER BY totals.group_total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
  )::integer AS list_position
FROM totals;

CREATE VIEW public.results_stroke_team_totals
WITH (security_invoker = true) AS
WITH totals AS (
  SELECT
    team_entry.id AS stage_entry_id,
    team_entry.edition_id,
    team_entry.stage_id,
    team_entry.team_id,
    team_entry.slot,
    members.players,
    members.counted_rounds,
    CASE
      WHEN COALESCE(stage.rules->>'total_scoring', 'counting') = 'none' THEN NULL
      ELSE members.total
    END AS total
  FROM public.results_stage_entries AS team_entry
  JOIN public.results_stages AS stage
    ON stage.id = team_entry.stage_id
  CROSS JOIN LATERAL (
    SELECT
      count(*)::integer AS players,
      COALESCE(sum(cardinality(player.counting_scores)), 0)::integer AS counted_rounds,
      COALESCE(sum(player.team_total), 0)::integer AS total
    FROM public.results_stroke_player_totals AS player
    WHERE player.stage_id = team_entry.stage_id
      AND player.team_id = team_entry.team_id
  ) AS members
  WHERE stage.format = 'stroke'
    AND team_entry.entrant_id IS NULL
    AND team_entry.from_match_id IS NULL
    AND team_entry.team_id IS NOT NULL
)
SELECT
  totals.stage_entry_id,
  totals.edition_id,
  totals.stage_id,
  totals.team_id,
  totals.slot,
  totals.players,
  totals.counted_rounds,
  totals.total,
  CASE
    WHEN totals.total IS NOT NULL
      THEN rank() OVER (PARTITION BY totals.stage_id, (totals.total IS NULL) ORDER BY totals.total)::integer
  END AS total_rank,
  row_number() OVER (
    PARTITION BY totals.stage_id
    ORDER BY totals.total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
  )::integer AS list_position
FROM totals;

CREATE VIEW public.results_stroke_team_group_totals
WITH (security_invoker = true) AS
SELECT
  team_entry.id AS stage_entry_id,
  team_entry.edition_id,
  team_entry.stage_id,
  team_entry.team_id,
  team_entry.slot,
  stage_groups.round_group,
  stage_groups.group_order,
  CASE
    WHEN COALESCE(stage.rules->>'blank_unplayed_team_group', '') = 'true' AND members.rounds_played = 0 THEN NULL
    ELSE members.group_total
  END AS group_total
FROM public.results_stage_entries AS team_entry
JOIN public.results_stages AS stage
  ON stage.id = team_entry.stage_id
JOIN (
  SELECT
    stage_round.stage_id,
    stage_round.round_group,
    min(stage_round.round_order) AS group_order
  FROM public.results_stage_rounds AS stage_round
  WHERE stage_round.round_group IS NOT NULL
  GROUP BY stage_round.stage_id, stage_round.round_group
) AS stage_groups
  ON stage_groups.stage_id = team_entry.stage_id
CROSS JOIN LATERAL (
  SELECT
    COALESCE(sum(player.group_total), 0)::integer AS group_total,
    COALESCE(sum(player.rounds_played), 0)::integer AS rounds_played
  FROM public.results_stroke_player_group_totals AS player
  WHERE player.stage_id = team_entry.stage_id
    AND player.team_id = team_entry.team_id
    AND player.round_group = stage_groups.round_group
) AS members
WHERE stage.format = 'stroke'
  AND team_entry.entrant_id IS NULL
  AND team_entry.from_match_id IS NULL
  AND team_entry.team_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Matches decided by games (Super League seasons, playoffs and promotions)
-- ---------------------------------------------------------------------------
--
-- Applies to stages whose rules set match_scoring = 'games'. Rules read here:
--   game_winner   'lower' (default) or 'higher' round score wins the game
--   diff_cap      per-round floor for the difference (Super League: -5)
--   pending_rule  'all_blank' (default): no result until any round score is
--                 entered; 'first_blank': no result until side A's round 1 is
--   blank_score   how a blank round score compares with a filled one: 'zero'
--                 (default) as 0, which is what the older cell-by-cell
--                 formulas do; 'high' as above every number, which is what
--                 the range formulas do (COUNTIF(M2:O2<V2:X2,TRUE))
-- The difference always reads a blank as 0, and a match level on games is a
-- loss for both sides. A match whose round_code is 'tiebreak' counts in the
-- win-loss record of the standings but not in games won, games lost or the
-- difference: Super League Season 5 settles a playoff place that way.
--
-- A void match has no result at all: no games, no difference, no win or
-- loss for either side. Every match of a player who withdraws is void, so
-- the standings are the round robin of the players who remain. A withdrawn
-- player keeps a standings row, flagged, with nothing counted.

CREATE VIEW public.results_match_game_results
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
    tally.games_a,
    tally.games_b,
    tally.diff_a,
    tally.diff_b,
    CASE
      WHEN match.outcome = 'void' THEN false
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
  CASE WHEN NOT (tallies.is_pending OR tallies.is_void) THEN tallies.games_a END AS games_won_a,
  CASE WHEN NOT (tallies.is_pending OR tallies.is_void) THEN tallies.games_b END AS games_won_b,
  CASE WHEN NOT (tallies.is_pending OR tallies.is_void) THEN tallies.diff_a END AS diff_a,
  CASE WHEN NOT (tallies.is_pending OR tallies.is_void) THEN tallies.diff_b END AS diff_b,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.games_a > tallies.games_b THEN 'W'
    ELSE 'L'
  END AS result_a,
  CASE
    WHEN tallies.is_pending OR tallies.is_void THEN NULL
    WHEN tallies.games_b > tallies.games_a THEN 'W'
    ELSE 'L'
  END AS result_b
FROM tallies;

CREATE VIEW public.results_round_robin_standings
WITH (security_invoker = true) AS
SELECT
  entry.id AS stage_entry_id,
  entry.edition_id,
  entry.stage_id,
  entry.entrant_id,
  entry.group_key,
  entry.slot,
  entry.withdrawn,
  COALESCE(record.matches_played, 0)::integer AS matches_played,
  COALESCE(record.match_wins, 0)::integer AS match_wins,
  COALESCE(record.match_losses, 0)::integer AS match_losses,
  COALESCE(record.games_won, 0)::integer AS games_won,
  COALESCE(record.games_lost, 0)::integer AS games_lost,
  COALESCE(record.diff, 0)::integer AS diff
FROM public.results_stage_entries AS entry
JOIN public.results_stages AS stage
  ON stage.id = entry.stage_id
LEFT JOIN LATERAL (
  SELECT
    count(*) FILTER (WHERE side.result IS NOT NULL) AS matches_played,
    count(*) FILTER (WHERE side.result = 'W') AS match_wins,
    count(*) FILTER (WHERE side.result = 'L') AS match_losses,
    sum(side.games_won) FILTER (WHERE NOT side.is_tiebreak) AS games_won,
    sum(side.games_lost) FILTER (WHERE NOT side.is_tiebreak) AS games_lost,
    sum(side.diff) FILTER (WHERE NOT side.is_tiebreak) AS diff
  FROM (
    SELECT result.result_a AS result, result.games_won_a AS games_won,
           result.games_won_b AS games_lost, result.diff_a AS diff,
           COALESCE(result.round_code = 'tiebreak', false) AS is_tiebreak
    FROM public.results_match_game_results AS result
    WHERE result.stage_id = entry.stage_id
      AND result.a_entrant_id = entry.entrant_id
    UNION ALL
    SELECT result.result_b, result.games_won_b, result.games_won_a, result.diff_b,
           COALESCE(result.round_code = 'tiebreak', false)
    FROM public.results_match_game_results AS result
    WHERE result.stage_id = entry.stage_id
      AND result.b_entrant_id = entry.entrant_id
  ) AS side
) AS record ON true
WHERE stage.format = 'round_robin'
  AND stage.rules->>'match_scoring' = 'games'
  AND entry.entrant_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Seed points from sign-up answers (Lightning Cup, Super League qualifiers)
-- ---------------------------------------------------------------------------
--
-- Sheet formula: SUM(0 - nine_hole_best, 0 - eighteen_hole_best, best_rating,
-- VLOOKUP(peak_rank, 'Global Ratings')). The scale is the edition setting
-- global_rating_scale; the answers are the entrant's details.signup object.
-- Seeds order by points (high first), then 9-hole and 18-hole bests (low
-- first), then best rating (high first), then sign-up order.

CREATE VIEW public.results_entrant_seed_points
WITH (security_invoker = true) AS
WITH answers AS (
  SELECT
    entrant.id AS entrant_id,
    entrant.edition_id,
    entrant.sort_order,
    CASE WHEN entrant.details->'signup'->>'nine_hole_best' ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN (entrant.details->'signup'->>'nine_hole_best')::numeric END AS nine_hole_best,
    CASE WHEN entrant.details->'signup'->>'eighteen_hole_best' ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN (entrant.details->'signup'->>'eighteen_hole_best')::numeric END AS eighteen_hole_best,
    CASE WHEN entrant.details->'signup'->>'best_rating' ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN (entrant.details->'signup'->>'best_rating')::numeric END AS best_rating,
    CASE WHEN edition.settings->'global_rating_scale'->>(entrant.details->'signup'->>'peak_rank')
        ~ '^-?[0-9]+(\.[0-9]+)?$'
      THEN (edition.settings->'global_rating_scale'->>(entrant.details->'signup'->>'peak_rank'))::numeric
    END AS peak_rank_points
  FROM public.results_entrants AS entrant
  JOIN public.results_editions AS edition
    ON edition.id = entrant.edition_id
  WHERE jsonb_typeof(entrant.details->'signup') = 'object'
    AND jsonb_typeof(edition.settings->'global_rating_scale') = 'object'
),
points AS (
  SELECT
    answers.*,
    CASE
      WHEN answers.peak_rank_points IS NOT NULL
        THEN COALESCE(answers.best_rating, 0)
          - COALESCE(answers.nine_hole_best, 0)
          - COALESCE(answers.eighteen_hole_best, 0)
          + answers.peak_rank_points
    END AS seed_points
  FROM answers
)
SELECT
  points.entrant_id,
  points.edition_id,
  points.seed_points,
  CASE
    WHEN points.seed_points IS NOT NULL
      THEN row_number() OVER (
        PARTITION BY points.edition_id, (points.seed_points IS NULL)
        ORDER BY
          points.seed_points DESC,
          points.nine_hole_best ASC NULLS LAST,
          points.eighteen_hole_best ASC NULLS LAST,
          points.best_rating DESC NULLS LAST,
          points.sort_order,
          points.entrant_id
      )::integer
  END AS calculated_seed
FROM points;

-- ---------------------------------------------------------------------------
-- Brackets: winners, losers and advancement through feeder links
-- ---------------------------------------------------------------------------

-- Resolves one side of a match to a known entrant, team or bye, or reports
-- which earlier match it is still waiting for.
CREATE FUNCTION private.results_bracket_side(
  p_resolved jsonb,
  p_entrant_id bigint,
  p_team_id bigint,
  p_is_bye boolean,
  p_from_match_id bigint,
  p_from_outcome text
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_from_match_id IS NOT NULL THEN
      CASE
        WHEN p_resolved->(p_from_match_id::text)->>'winner_side' IS NULL THEN
          jsonb_build_object(
            'known', false,
            'pending_match_id', p_from_match_id,
            'pending_outcome', p_from_outcome
          )
        ELSE p_resolved->(p_from_match_id::text)->p_from_outcome
      END
    WHEN p_is_bye THEN jsonb_build_object('known', true, 'is_bye', true)
    WHEN p_entrant_id IS NOT NULL OR p_team_id IS NOT NULL THEN
      jsonb_build_object('known', true, 'is_bye', false, 'entrant_id', p_entrant_id, 'team_id', p_team_id)
    ELSE jsonb_build_object('known', false)
  END;
$$;

REVOKE ALL ON FUNCTION private.results_bracket_side(jsonb, bigint, bigint, boolean, bigint, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.results_bracket_side(jsonb, bigint, bigint, boolean, bigint, text)
  TO service_role;

-- Returns every match of an edition with both sides filled in from feeder
-- links, and its winner and loser. A match is decided, in this order, by:
--   1. a void match: no winner, unless winner_override names one;
--   2. a forfeit: the side that did not forfeit, unless winner_override
--      names the other;
--   3. winner_override;
--   4. the match scores: the higher score wins. Stage rule score_required is
--      'both' (default: both scores entered) or 'either' (a blank counts as
--      0); stage rule tie_winner ('a' or 'b') names the side a level score
--      goes to, because the sheet formulas give it to player 2;
--   5. a bye: the other side advances.
-- status is pending, played, forfeit, bye or void. display_number is
-- the running count of matches in the stage that have no bye in them.
CREATE FUNCTION public.results_bracket_state(p_edition_id bigint)
RETURNS TABLE (
  match_id bigint,
  stage_id bigint,
  match_key text,
  sort_order integer,
  a_entrant_id bigint,
  a_team_id bigint,
  a_is_bye boolean,
  a_pending_match_id bigint,
  a_pending_outcome text,
  b_entrant_id bigint,
  b_team_id bigint,
  b_is_bye boolean,
  b_pending_match_id bigint,
  b_pending_outcome text,
  status text,
  winner_side text,
  winner_entrant_id bigint,
  winner_team_id bigint,
  winner_is_bye boolean,
  loser_entrant_id bigint,
  loser_team_id bigint,
  loser_is_bye boolean,
  display_number integer
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  current_match record;
  resolved jsonb := '{}'::jsonb;
  decided jsonb := '[]'::jsonb;
  side_a jsonb;
  side_b jsonb;
  decided_side text;
  decided_status text;
  comparable_a integer;
  comparable_b integer;
BEGIN
  FOR current_match IN
    WITH RECURSIVE edition_matches AS (
      SELECT match.*, stage.rules AS stage_rules
      FROM public.results_matches AS match
      JOIN public.results_stages AS stage
        ON stage.id = match.stage_id
      WHERE match.edition_id = p_edition_id
    ),
    depths AS (
      SELECT edition_match.id, 0 AS depth
      FROM edition_matches AS edition_match
      WHERE edition_match.a_from_match_id IS NULL
        AND edition_match.b_from_match_id IS NULL
      UNION ALL
      SELECT edition_match.id, depths.depth + 1
      FROM edition_matches AS edition_match
      JOIN depths
        ON depths.id IN (edition_match.a_from_match_id, edition_match.b_from_match_id)
      WHERE depths.depth < 64
    ),
    ordered AS (
      SELECT depths.id, max(depths.depth) AS depth
      FROM depths
      GROUP BY depths.id
    )
    SELECT edition_match.*
    FROM edition_matches AS edition_match
    LEFT JOIN ordered
      ON ordered.id = edition_match.id
    ORDER BY ordered.depth NULLS LAST, edition_match.stage_id, edition_match.sort_order, edition_match.id
  LOOP
    side_a := private.results_bracket_side(
      resolved,
      current_match.a_entrant_id,
      current_match.a_team_id,
      current_match.a_is_bye,
      current_match.a_from_match_id,
      current_match.a_from_outcome
    );
    side_b := private.results_bracket_side(
      resolved,
      current_match.b_entrant_id,
      current_match.b_team_id,
      current_match.b_is_bye,
      current_match.b_from_match_id,
      current_match.b_from_outcome
    );

    decided_side := NULL;
    decided_status := 'pending';
    comparable_a := COALESCE(current_match.score_a, 0);
    comparable_b := COALESCE(current_match.score_b, 0);

    IF current_match.outcome = 'void' THEN
      decided_status := 'void';
      decided_side := current_match.winner_override;
    ELSIF current_match.outcome = 'forfeit' THEN
      decided_status := 'forfeit';
      decided_side := COALESCE(
        current_match.winner_override,
        CASE current_match.forfeit_side WHEN 'a' THEN 'b' ELSE 'a' END
      );
    ELSIF current_match.winner_override IS NOT NULL THEN
      decided_status := 'played';
      decided_side := current_match.winner_override;
    ELSIF (current_match.score_a IS NOT NULL AND current_match.score_b IS NOT NULL)
      OR (
        COALESCE(current_match.stage_rules->>'score_required', 'both') = 'either'
        AND (current_match.score_a IS NOT NULL OR current_match.score_b IS NOT NULL)
      )
    THEN
      decided_status := 'played';
      decided_side := CASE
        WHEN comparable_a > comparable_b THEN 'a'
        WHEN comparable_b > comparable_a THEN 'b'
        WHEN current_match.stage_rules->>'tie_winner' IN ('a', 'b') THEN current_match.stage_rules->>'tie_winner'
      END;
    ELSIF COALESCE(side_b->>'is_bye', '') = 'true' THEN
      decided_status := 'bye';
      decided_side := 'a';
    ELSIF COALESCE(side_a->>'is_bye', '') = 'true' THEN
      decided_status := 'bye';
      decided_side := 'b';
    END IF;

    resolved := resolved || jsonb_build_object(
      current_match.id::text,
      jsonb_build_object(
        'winner_side', decided_side,
        'winner', CASE decided_side WHEN 'a' THEN side_a WHEN 'b' THEN side_b END,
        'loser', CASE decided_side WHEN 'a' THEN side_b WHEN 'b' THEN side_a END
      )
    );

    decided := decided || jsonb_build_array(jsonb_build_object(
      'match_id', current_match.id,
      'stage_id', current_match.stage_id,
      'match_key', current_match.match_key,
      'sort_order', current_match.sort_order,
      'a', side_a,
      'b', side_b,
      'status', decided_status,
      'winner_side', decided_side,
      'winner', CASE decided_side WHEN 'a' THEN side_a WHEN 'b' THEN side_b END,
      'loser', CASE decided_side WHEN 'a' THEN side_b WHEN 'b' THEN side_a END
    ));
  END LOOP;

  RETURN QUERY
  SELECT
    (item->>'match_id')::bigint,
    (item->>'stage_id')::bigint,
    item->>'match_key',
    (item->>'sort_order')::integer,
    (item->'a'->>'entrant_id')::bigint,
    (item->'a'->>'team_id')::bigint,
    COALESCE(item->'a'->>'is_bye', '') = 'true',
    (item->'a'->>'pending_match_id')::bigint,
    item->'a'->>'pending_outcome',
    (item->'b'->>'entrant_id')::bigint,
    (item->'b'->>'team_id')::bigint,
    COALESCE(item->'b'->>'is_bye', '') = 'true',
    (item->'b'->>'pending_match_id')::bigint,
    item->'b'->>'pending_outcome',
    item->>'status',
    item->>'winner_side',
    (item->'winner'->>'entrant_id')::bigint,
    (item->'winner'->>'team_id')::bigint,
    COALESCE(item->'winner'->>'is_bye', '') = 'true',
    (item->'loser'->>'entrant_id')::bigint,
    (item->'loser'->>'team_id')::bigint,
    COALESCE(item->'loser'->>'is_bye', '') = 'true',
    CASE
      WHEN COALESCE(item->'a'->>'is_bye', '') = 'true' OR COALESCE(item->'b'->>'is_bye', '') = 'true' THEN NULL
      ELSE (count(*) FILTER (
        WHERE NOT (COALESCE(item->'a'->>'is_bye', '') = 'true' OR COALESCE(item->'b'->>'is_bye', '') = 'true')
      ) OVER (
        PARTITION BY (item->>'stage_id')::bigint
        ORDER BY (item->>'sort_order')::integer, (item->>'match_id')::bigint
      ))::integer
    END
  FROM jsonb_array_elements(decided) AS item;
END;
$$;

-- Stage entries that are filled by a match result (for example Super League
-- divisions seeded from the qualifier brackets), with the entrant or team the
-- result currently puts there.
CREATE FUNCTION public.results_stage_placements(p_edition_id bigint)
RETURNS TABLE (
  stage_entry_id bigint,
  stage_id bigint,
  entry_key text,
  group_key text,
  slot integer,
  from_match_id bigint,
  from_outcome text,
  entrant_id bigint,
  team_id bigint,
  is_bye boolean
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT
    entry.id,
    entry.stage_id,
    entry.entry_key,
    entry.group_key,
    entry.slot,
    entry.from_match_id,
    entry.from_outcome,
    CASE entry.from_outcome WHEN 'winner' THEN state.winner_entrant_id ELSE state.loser_entrant_id END,
    COALESCE(
      CASE entry.from_outcome WHEN 'winner' THEN state.winner_team_id ELSE state.loser_team_id END,
      entry.team_id
    ),
    CASE entry.from_outcome WHEN 'winner' THEN state.winner_is_bye ELSE state.loser_is_bye END
  FROM public.results_stage_entries AS entry
  JOIN public.results_bracket_state(p_edition_id) AS state
    ON state.match_id = entry.from_match_id
  WHERE entry.edition_id = p_edition_id
    AND entry.from_match_id IS NOT NULL;
$$;

-- ---------------------------------------------------------------------------
-- Grants: service role only in this phase
-- ---------------------------------------------------------------------------

REVOKE ALL ON TABLE
  public.results_stroke_player_totals,
  public.results_stroke_player_group_totals,
  public.results_stroke_team_totals,
  public.results_stroke_team_group_totals,
  public.results_match_game_results,
  public.results_round_robin_standings,
  public.results_entrant_seed_points
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.results_stroke_player_totals,
  public.results_stroke_player_group_totals,
  public.results_stroke_team_totals,
  public.results_stroke_team_group_totals,
  public.results_match_game_results,
  public.results_round_robin_standings,
  public.results_entrant_seed_points
TO service_role;

REVOKE ALL ON FUNCTION public.results_bracket_state(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_stage_placements(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.results_bracket_state(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.results_stage_placements(bigint) TO service_role;
