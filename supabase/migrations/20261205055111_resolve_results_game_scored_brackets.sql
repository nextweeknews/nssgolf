-- Super League playoff results are decided by the games won on each side.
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
