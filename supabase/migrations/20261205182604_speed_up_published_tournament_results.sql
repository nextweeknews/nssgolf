-- Make published_tournament_results compute one edition instead of every one.
--
-- Nothing here changes a returned row; see "Published read performance" in
-- docs/tournament-results-database.md for the measurements and the equality check.
--
-- 1. The stroke views now also partition their rank and list-position windows
--    by edition_id. A stage belongs to one edition (the stage entries' foreign
--    key is (edition_id, stage_id)), so every window computes what it did
--    before, but a filter on edition_id can now be pushed below the windows
--    and only that edition's rows are calculated.
-- 2. Sums are taken in one grouped pass instead of once per row:
--    results_stroke_player_group_totals groups each player's rounds by week or
--    level instead of looking them up once per player and week, and the team
--    views group the player views instead of recalculating them once per team
--    (or once per team and week). Each grouped pass is joined on edition_id
--    too, so the edition filter reaches it.
-- 3. results_bracket_state finds each match's depth through a hash-joinable
--    list of feeder links instead of an OR join, and keeps the decided matches
--    and the resolved feeders in arrays instead of rebuilding a jsonb array and
--    a jsonb object on every match.
--
-- Signatures, column lists, security_invoker, grants, volatility and
-- search_path are unchanged.

CREATE OR REPLACE VIEW public.results_stroke_player_totals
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
      THEN rank() OVER (
        PARTITION BY totals.edition_id, totals.stage_id, (totals.total IS NULL)
        ORDER BY totals.total
      )::integer
  END AS total_rank,
  row_number() OVER (
    PARTITION BY totals.edition_id, totals.stage_id
    ORDER BY totals.total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
  )::integer AS list_position,
  totals.team_total
FROM totals;

CREATE OR REPLACE VIEW public.results_stroke_player_group_totals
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
    COALESCE(summary.rounds_played, 0) AS rounds_played,
    CASE
      WHEN entries.group_scoring = 'min' THEN COALESCE(summary.lowest_score, 0)
      WHEN COALESCE(summary.rounds_played, 0) = 0 THEN NULL
      ELSE summary.score_sum
    END AS group_total
  FROM entries
  JOIN stage_groups
    ON stage_groups.stage_id = entries.stage_id
  LEFT JOIN (
    SELECT
      stroke_round.edition_id,
      stroke_round.stage_id,
      stroke_round.entrant_id,
      stage_round.round_group,
      count(*)::integer AS rounds_played,
      sum(stroke_round.score)::integer AS score_sum,
      min(stroke_round.score) AS lowest_score
    FROM public.results_stroke_rounds AS stroke_round
    JOIN public.results_stage_rounds AS stage_round
      ON stage_round.stage_id = stroke_round.stage_id
     AND stage_round.round_key = stroke_round.round_key
    WHERE stage_round.round_group IS NOT NULL
    GROUP BY stroke_round.edition_id, stroke_round.stage_id, stroke_round.entrant_id, stage_round.round_group
  ) AS summary
    ON summary.edition_id = entries.edition_id
   AND summary.stage_id = entries.stage_id
   AND summary.entrant_id = entries.entrant_id
   AND summary.round_group = stage_groups.round_group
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
        PARTITION BY totals.edition_id, totals.stage_id, totals.round_group, (totals.group_total IS NULL)
        ORDER BY totals.group_total
      )::integer
  END AS group_rank,
  row_number() OVER (
    PARTITION BY totals.edition_id, totals.stage_id, totals.round_group
    ORDER BY totals.group_total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
  )::integer AS list_position
FROM totals;

-- A team with no player rows keeps 0 players, 0 rounds and a total of 0, as
-- the per-team aggregate gave before.
CREATE OR REPLACE VIEW public.results_stroke_team_totals
WITH (security_invoker = true) AS
WITH members AS (
  SELECT
    player.edition_id,
    player.stage_id,
    player.team_id,
    count(*)::integer AS players,
    COALESCE(sum(cardinality(player.counting_scores)), 0)::integer AS counted_rounds,
    COALESCE(sum(player.team_total), 0)::integer AS total
  FROM public.results_stroke_player_totals AS player
  WHERE player.team_id IS NOT NULL
  GROUP BY player.edition_id, player.stage_id, player.team_id
),
totals AS (
  SELECT
    team_entry.id AS stage_entry_id,
    team_entry.edition_id,
    team_entry.stage_id,
    team_entry.team_id,
    team_entry.slot,
    COALESCE(members.players, 0) AS players,
    COALESCE(members.counted_rounds, 0) AS counted_rounds,
    CASE
      WHEN COALESCE(stage.rules->>'total_scoring', 'counting') = 'none' THEN NULL
      ELSE COALESCE(members.total, 0)
    END AS total
  FROM public.results_stage_entries AS team_entry
  JOIN public.results_stages AS stage
    ON stage.id = team_entry.stage_id
  LEFT JOIN members
    ON members.edition_id = team_entry.edition_id
   AND members.stage_id = team_entry.stage_id
   AND members.team_id = team_entry.team_id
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
      THEN rank() OVER (
        PARTITION BY totals.edition_id, totals.stage_id, (totals.total IS NULL)
        ORDER BY totals.total
      )::integer
  END AS total_rank,
  row_number() OVER (
    PARTITION BY totals.edition_id, totals.stage_id
    ORDER BY totals.total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
  )::integer AS list_position
FROM totals;

CREATE OR REPLACE VIEW public.results_stroke_team_group_totals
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
    WHEN COALESCE(stage.rules->>'blank_unplayed_team_group', '') = 'true'
      AND COALESCE(members.rounds_played, 0) = 0 THEN NULL
    ELSE COALESCE(members.group_total, 0)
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
LEFT JOIN (
  SELECT
    player.edition_id,
    player.stage_id,
    player.team_id,
    player.round_group,
    COALESCE(sum(player.group_total), 0)::integer AS group_total,
    COALESCE(sum(player.rounds_played), 0)::integer AS rounds_played
  FROM public.results_stroke_player_group_totals AS player
  WHERE player.team_id IS NOT NULL
  GROUP BY player.edition_id, player.stage_id, player.team_id, player.round_group
) AS members
  ON members.edition_id = team_entry.edition_id
 AND members.stage_id = team_entry.stage_id
 AND members.team_id = team_entry.team_id
 AND members.round_group = stage_groups.round_group
WHERE stage.format = 'stroke'
  AND team_entry.entrant_id IS NULL
  AND team_entry.from_match_id IS NULL
  AND team_entry.team_id IS NOT NULL;

-- Same rules and result rows as 20261205055111_resolve_results_game_scored_brackets.
-- Each match is numbered in processing order (depth, stage, sort order, id) and
-- its feeders are found by that number. A feeder always has a smaller depth
-- than the match it feeds, so it is decided first; a feeder not yet decided
-- reads as null, as a missing key did before.
CREATE OR REPLACE FUNCTION public.results_bracket_state(p_edition_id bigint)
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
  resolved jsonb[] := '{}'::jsonb[];
  decided jsonb[] := '{}'::jsonb[];
  side_a jsonb;
  side_b jsonb;
  decided_side text;
  decided_status text;
  comparable_a integer;
  comparable_b integer;
BEGIN
  FOR current_match IN
    WITH RECURSIVE edition_matches AS (
      SELECT match.*, stage.rules AS stage_rules,
        CASE WHEN stage.rules->>'match_scoring' = 'games' THEN games.games_won_a ELSE match.score_a END AS bracket_score_a,
        CASE WHEN stage.rules->>'match_scoring' = 'games' THEN games.games_won_b ELSE match.score_b END AS bracket_score_b
      FROM public.results_matches AS match
      JOIN public.results_stages AS stage
        ON stage.id = match.stage_id
      LEFT JOIN public.results_match_game_results AS games
        ON games.match_id = match.id AND games.edition_id = match.edition_id
      WHERE match.edition_id = p_edition_id
    ),
    feeders AS (
      SELECT edition_match.id, feeder.from_match_id
      FROM edition_matches AS edition_match
      CROSS JOIN LATERAL (
        VALUES (edition_match.a_from_match_id), (edition_match.b_from_match_id)
      ) AS feeder(from_match_id)
      WHERE feeder.from_match_id IS NOT NULL
    ),
    depths AS (
      SELECT edition_match.id, 0 AS depth
      FROM edition_matches AS edition_match
      WHERE edition_match.a_from_match_id IS NULL
        AND edition_match.b_from_match_id IS NULL
      -- A winner and loser can feed the same rematch. Visit each match at
      -- each depth once, even when several feeder paths converge there.
      UNION
      SELECT feeders.id, depths.depth + 1
      FROM feeders
      JOIN depths
        ON depths.id = feeders.from_match_id
      WHERE depths.depth < 64
    ),
    ordered AS (
      SELECT depths.id, max(depths.depth) AS depth
      FROM depths
      GROUP BY depths.id
    ),
    positioned AS (
      SELECT
        edition_match.*,
        row_number() OVER (
          ORDER BY ordered.depth NULLS LAST, edition_match.stage_id, edition_match.sort_order, edition_match.id
        )::integer AS position
      FROM edition_matches AS edition_match
      LEFT JOIN ordered
        ON ordered.id = edition_match.id
    )
    SELECT
      current_row.*,
      feeder_a.position AS a_from_position,
      feeder_b.position AS b_from_position
    FROM positioned AS current_row
    LEFT JOIN positioned AS feeder_a
      ON feeder_a.id = current_row.a_from_match_id
    LEFT JOIN positioned AS feeder_b
      ON feeder_b.id = current_row.b_from_match_id
    ORDER BY current_row.position
  LOOP
    side_a := private.results_bracket_side(
      CASE WHEN current_match.a_from_match_id IS NOT NULL THEN
        jsonb_build_object(current_match.a_from_match_id::text, resolved[current_match.a_from_position])
        ELSE '{}'::jsonb
      END,
      current_match.a_entrant_id,
      current_match.a_team_id,
      current_match.a_is_bye,
      current_match.a_from_match_id,
      current_match.a_from_outcome
    );
    side_b := private.results_bracket_side(
      CASE WHEN current_match.b_from_match_id IS NOT NULL THEN
        jsonb_build_object(current_match.b_from_match_id::text, resolved[current_match.b_from_position])
        ELSE '{}'::jsonb
      END,
      current_match.b_entrant_id,
      current_match.b_team_id,
      current_match.b_is_bye,
      current_match.b_from_match_id,
      current_match.b_from_outcome
    );

    decided_side := NULL;
    decided_status := 'pending';
    comparable_a := COALESCE(current_match.bracket_score_a, 0);
    comparable_b := COALESCE(current_match.bracket_score_b, 0);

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
    ELSIF (current_match.bracket_score_a IS NOT NULL AND current_match.bracket_score_b IS NOT NULL)
      OR (
        COALESCE(current_match.stage_rules->>'score_required', 'both') = 'either'
        AND (current_match.bracket_score_a IS NOT NULL OR current_match.bracket_score_b IS NOT NULL)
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

    resolved[current_match.position] := jsonb_build_object(
      'winner_side', decided_side,
      'winner', CASE decided_side WHEN 'a' THEN side_a WHEN 'b' THEN side_b END,
      'loser', CASE decided_side WHEN 'a' THEN side_b WHEN 'b' THEN side_a END
    );

    decided[current_match.position] := jsonb_build_object(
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
    );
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
  FROM unnest(decided) AS item;
END;
$$;
