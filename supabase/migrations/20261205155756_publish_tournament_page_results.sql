-- Publish only the editions in the verified December 4 workbook import.
-- Newly created editions retain the existing draft default.
UPDATE public.results_editions SET status = 'published'
WHERE status = 'draft' AND (competition_key, edition_key) IN (
  ('masters','2026'), ('championship','2026'), ('noptational','2026'),
  ('worldopen','2026'), ('lightningcup','2026'), ('worldcup','2024'), ('worldcup','2025'),
  ('superleague','4'), ('superleague','5'), ('superleague','6'), ('superleague','7'),
  ('proleague','1'), ('proleague','2'), ('proleague','3'), ('proleague','4'),
  ('proleague','5'), ('proleague','6'), ('proleague','7'), ('proleague','8'),
  ('proleague','all-stars-2026')
);

-- Masters qualifying-list order differs from the seeded bracket order. These
-- pairs are the imported entrant order and the Qualifiers row in the verified edition.
UPDATE public.results_entrants AS entrant
SET details = entrant.details || jsonb_build_object('qualification_order', listed.sheet_row)
FROM public.results_editions ed, (VALUES
  (20,2),(24,3),(23,4),(22,5),(17,6),(27,7),(26,8),(21,9),(18,10),(25,12),(9,13)
) AS listed(entrant_order,sheet_row)
WHERE ed.competition_key = 'masters' AND ed.edition_key = '2026'
  AND entrant.edition_id = ed.id AND entrant.sort_order = listed.entrant_order
  AND entrant.details ? 'qualification';

-- The only privileged read is restricted to one public edition. Keep the
-- raw tables, general calculation functions and registration metadata private.
CREATE FUNCTION private.published_tournament_results(p_competition text, p_edition text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ed public.results_editions%ROWTYPE;
BEGIN
  SELECT * INTO ed FROM public.results_editions
  WHERE competition_key = p_competition AND edition_key = p_edition
    AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
      'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
      'settings', jsonb_strip_nulls(jsonb_build_object(
        'bracket_locked', ed.settings->>'bracket_locked',
        'championship', CASE WHEN ed.competition_key = 'proleague' THEN jsonb_build_object(
          'champion', ed.settings->'championship'->>'champion',
          'qualified', ARRAY(SELECT jsonb_build_object('slot', v->>'slot', 'team', v->>'team')
            FROM jsonb_array_elements(ed.settings->'championship'->'qualified') v)
        ) END
      ))
    ),
    'stages', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_key, r.label, r.format, r.sort_order,
          jsonb_strip_nulls(jsonb_build_object('first_to',
            (SELECT jsonb_object_agg(k,v) FROM jsonb_each(r.rules->'first_to') item(k,v)
             WHERE k IN ('R1','R2','R32','R16','QF','SF','F') AND jsonb_typeof(v) = 'number'),
            'draw_released', CASE WHEN ed.competition_key = 'worldopen' THEN jsonb_strip_nulls(jsonb_build_object(
              'R1', r.rules->'draw_released'->'R1', 'R2', r.rules->'draw_released'->'R2')) END,
            'record_format', r.rules->>'record_format')) AS rules
        FROM public.results_stages r
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'teams', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.team_key, r.name, r.sort_order
        FROM public.results_teams r
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'entrants', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.name_key, r.display_name, r.discord_user_id, r.team_id, r.seed, r.sort_order,
          (ed.competition_key = 'superleague' AND r.details ? 'signup') AS has_qualifier_signup,
          jsonb_strip_nulls(jsonb_build_object(
            'qualification', CASE WHEN ed.competition_key = 'masters' THEN r.details->>'qualification' END,
            'qualification_order', CASE WHEN ed.competition_key = 'masters' THEN r.details->'qualification_order' END,
            'qualification_list_name', CASE WHEN ed.competition_key = 'masters' THEN r.details->>'qualification_list_name' END,
            'signup', CASE WHEN ed.competition_key = 'lightningcup' AND r.details ? 'signup'
              THEN jsonb_build_object('nine_hole_best', r.details->'signup'->>'nine_hole_best',
                'eighteen_hole_best', r.details->'signup'->>'eighteen_hole_best',
                'best_rating', r.details->'signup'->>'best_rating', 'peak_rank', r.details->'signup'->>'peak_rank') END
          )) AS details
        FROM public.results_entrants r
        WHERE r.edition_id = ed.id
        ORDER BY r.sort_order, r.id
      ) row_data
    ),
    'stage_entries', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_id, r.entry_key, r.entrant_id, r.team_id, r.from_match_id, r.from_outcome, r.group_key, r.seed, r.slot, r.display_name, r.withdrawn, r.typed_points, r.typed_diff, r.typed_record,
          jsonb_strip_nulls(jsonb_build_object(
            'qualification', r.details->>'qualification', 'enters_at', r.details->>'enters_at',
            'field_order', r.details->'field_order',
            'points_text', r.details->>'points_text', 'diff_text', r.details->>'diff_text',
            'level_notes', (SELECT jsonb_object_agg(k,v) FROM jsonb_each_text(r.details->'level_notes') item(k,v)
              WHERE k IN ('level-1','level-2','level-3','level-4') AND lower(v) IN ('dq','forfeit'))
          )) AS details
        FROM public.results_stage_entries r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.slot NULLS LAST, r.id
      ) row_data
    ),
    'matches', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.id, r.stage_id, r.match_key, r.sort_order, r.match_number, r.round_code, r.group_key, r.week, r.a_entrant_id, r.a_team_id, r.a_from_match_id, r.a_from_outcome, r.a_is_bye, r.b_entrant_id, r.b_team_id, r.b_from_match_id, r.b_from_outcome, r.b_is_bye, r.score_a, r.score_b, r.score_a_text, r.score_b_text, r.outcome, r.forfeit_side, r.winner_override,
          jsonb_strip_nulls(jsonb_build_object('a_seed',r.details->'a_seed','b_seed',r.details->'b_seed',
            'a_label',r.details->>'a_label','b_label',r.details->>'b_label')) AS details
        FROM public.results_matches r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.sort_order, r.id
      ) row_data
    ),
    'match_games', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.kind, r.game_number, r.score_a, r.score_b, r.score_a_text, r.score_b_text
        FROM public.results_match_games r JOIN public.results_matches m ON m.id = r.match_id
        WHERE m.edition_id = ed.id
        ORDER BY r.match_id, r.kind, r.game_number
      ) row_data
    ),
    'stage_rounds', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_id, r.round_key, r.round_group, r.round_order, r.label
        FROM public.results_stage_rounds r JOIN public.results_stages s ON s.id = r.stage_id
        WHERE s.edition_id = ed.id
        ORDER BY r.stage_id, r.round_order
      ) row_data
    ),
    'stroke_rounds', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_id, r.entrant_id, r.round_key, r.score
        FROM public.results_stroke_rounds r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.entrant_id, r.round_key
      ) row_data
    ),
    'stroke_player_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.rounds_played, r.counting_scores, r.total, r.total_rank, r.list_position, r.team_total
        FROM public.results_stroke_player_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.list_position
      ) row_data
    ),
    'stroke_player_group_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.round_group, r.group_order, r.rounds_played, r.group_total, r.group_rank, r.list_position
        FROM public.results_stroke_player_group_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.group_order, r.list_position
      ) row_data
    ),
    'stroke_team_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.players, r.counted_rounds, r.total, r.total_rank, r.list_position
        FROM public.results_stroke_team_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.list_position
      ) row_data
    ),
    'stroke_team_group_totals', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.round_group, r.group_order, r.group_total
        FROM public.results_stroke_team_group_totals r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.group_order, r.stage_entry_id
      ) row_data
    ),
    'match_game_results', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.is_pending, r.is_void, r.games_won_a, r.games_won_b, r.diff_a, r.diff_b, r.result_a, r.result_b
        FROM public.results_match_game_results r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.sort_order, r.match_id
      ) row_data
    ),
    'round_robin_standings', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.group_key, r.slot, r.withdrawn, r.matches_played, r.match_wins, r.match_losses, r.games_won, r.games_lost, r.diff
        FROM public.results_round_robin_standings r
        WHERE r.edition_id = ed.id
        ORDER BY r.stage_id, r.slot, r.stage_entry_id
      ) row_data
    ),
    'entrant_seed_points', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.entrant_id, r.seed_points, r.calculated_seed
        FROM public.results_entrant_seed_points r
        WHERE r.edition_id = ed.id
        ORDER BY r.calculated_seed, r.entrant_id
      ) row_data
    ),
    'bracket_state', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.sort_order, r.a_entrant_id, r.a_team_id, r.a_is_bye, r.a_pending_match_id, r.a_pending_outcome, r.b_entrant_id, r.b_team_id, r.b_is_bye, r.b_pending_match_id, r.b_pending_outcome, r.status, r.winner_side, r.winner_entrant_id, r.winner_team_id, r.winner_is_bye, r.loser_entrant_id, r.loser_team_id, r.loser_is_bye, r.display_number
        FROM public.results_bracket_state(ed.id) r
        ORDER BY r.stage_id, r.sort_order, r.match_id
      ) row_data
    ),
    'stage_placements', ARRAY(
      SELECT to_jsonb(row_data) FROM (
        SELECT r.stage_entry_id, r.stage_id, r.entry_key, r.group_key, r.slot, r.from_match_id, r.from_outcome, r.entrant_id, r.team_id, r.is_bye
        FROM public.results_stage_placements(ed.id) r
        ORDER BY r.stage_id, r.slot, r.stage_entry_id
      ) row_data
    )
  );
END;
$$;

-- Bind the private helper at definition time. The API roles can call the
-- wrapper without schema-wide USAGE on private or SELECT on the results tables.
CREATE FUNCTION public.published_tournament_results(p_competition text, p_edition text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN private.published_tournament_results(p_competition, p_edition);

REVOKE ALL ON FUNCTION private.published_tournament_results(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.published_tournament_results(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.published_tournament_results(text,text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.published_tournament_results(text,text) TO anon, authenticated, service_role;
