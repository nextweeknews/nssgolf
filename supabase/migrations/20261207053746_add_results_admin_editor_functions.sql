-- Results database admin editing, part two: the admin read, one function per
-- edit action, and undo (docs/tournament-results-database.md, section 4).
--
-- Every function is SECURITY DEFINER with an empty search path, executable by
-- authenticated only, and starts with private.require_admin_actor(): a live
-- session, the canonical Discord identity in auth.identities, and the Discord
-- administrator role from the completed member scan. The acting admin in the
-- log comes from that check, never from a header or profile data. anon has no
-- EXECUTE. The results tables keep their deny-all RLS and service-role-only
-- grants; these functions are the only browser write path.
--
-- Rules every edit follows:
--   * The edition row is locked FOR SHARE (FOR UPDATE by a status change), so
--     an edit and a status change cannot interleave. Editions are not locked
--     any more: a past season stays editable and the editor asks the admin to
--     confirm. The status function refuses 'locked'; an edition already locked
--     refuses every edit except setting it back to draft or published.
--   * The caller names the row_version it read. A different version is a
--     concurrent change: the save is refused with SQLSTATE PT409 and nothing
--     is written. PT409 is PostgREST's custom code for HTTP 409; 40001 would be
--     wrong here because PostgREST retries a transaction that fails with it,
--     so a stale save would loop until the request timed out.
--   * Changes and the log row are written in one transaction. The log keeps
--     each changed row whole, before and after.
--   * An edit to a published edition is live at once.
--   * The confirmation before editing a past season, a finished event or a
--     past stage is in the editor (admin/results-database-core.mjs,
--     settledEditionNotice), not here: an admin may always correct results.
--
-- Error codes: 42501 not an admin; 22023 invalid input; PT409 changed since
-- it was read; 55000 not allowed in the current state (locked edition,
-- withdrawn player, nothing to change, cannot undo).

-- ---------------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------------

-- The stored values of a logged row, without bookkeeping columns. Undo compares
-- these, so a row touched without a value change (a game write moving its
-- match's version) still counts as unchanged.
CREATE FUNCTION private.results_row_values(p_row jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
RETURN p_row - 'created_at' - 'updated_at' - 'row_version';

-- An optional integer from a JSON value: null when absent or JSON null, an
-- error unless it is a whole number in range.
CREATE FUNCTION private.results_json_integer(
  p_value jsonb,
  p_label text,
  p_min bigint,
  p_max bigint
)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) = 'null' THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_value) <> 'number'
    OR (p_value #>> '{}') !~ '^-?[0-9]{1,18}$'
    OR (p_value #>> '{}')::numeric NOT BETWEEN p_min AND p_max
  THEN
    RAISE EXCEPTION '% must be a whole number between % and %.', p_label, p_min, p_max
      USING ERRCODE = '22023';
  END IF;
  RETURN (p_value #>> '{}')::bigint;
END;
$$;

-- Text typed beside a score (F, W, -): trimmed, blank means none, short.
CREATE FUNCTION private.results_clean_score_text(p_value text, p_label text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  cleaned text := NULLIF(btrim(p_value), '');
BEGIN
  IF cleaned IS NOT NULL AND (length(cleaned) > 16 OR cleaned ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION '% must be at most 16 characters.', p_label USING ERRCODE = '22023';
  END IF;
  RETURN cleaned;
END;
$$;

-- Locks the edition against a concurrent status change and refuses a locked
-- edition unless the caller allows it.
CREATE FUNCTION private.results_admin_edition_for_edit(p_edition_id bigint)
RETURNS public.results_editions
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  edition public.results_editions%ROWTYPE;
BEGIN
  SELECT * INTO edition
  FROM public.results_editions
  WHERE id = p_edition_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown edition.' USING ERRCODE = '22023';
  END IF;
  IF edition.status = 'locked' THEN
    RAISE EXCEPTION '% % is locked. Set it to published before editing results.', edition.competition_key, edition.label
      USING ERRCODE = '55000';
  END IF;
  RETURN edition;
END;
$$;

-- The name shown for one side of a match, as the pages show it.
CREATE FUNCTION private.results_match_side_name(
  p_match public.results_matches,
  p_side text
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT entrant.display_name FROM public.results_entrants AS entrant
     WHERE entrant.id = CASE p_side WHEN 'a' THEN p_match.a_entrant_id ELSE p_match.b_entrant_id END),
    (SELECT team.name FROM public.results_teams AS team
     WHERE team.id = CASE p_side WHEN 'a' THEN p_match.a_team_id ELSE p_match.b_team_id END),
    CASE WHEN (CASE p_side WHEN 'a' THEN p_match.a_is_bye ELSE p_match.b_is_bye END) THEN 'Bye' END,
    CASE p_side WHEN 'a' THEN p_match.details->>'a_label' ELSE p_match.details->>'b_label' END,
    'TBD'
  );
$$;

CREATE FUNCTION private.results_match_summary(p_match public.results_matches)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT concat_ws(' · ',
    (SELECT stage.label FROM public.results_stages AS stage WHERE stage.id = p_match.stage_id),
    NULLIF(concat_ws(' ', p_match.round_code,
      CASE WHEN p_match.week IS NOT NULL THEN 'Week ' || p_match.week END), ''),
    private.results_match_side_name(p_match, 'a') || ' v ' || private.results_match_side_name(p_match, 'b')
  );
$$;

-- True when either side of the match is an entrant marked withdrawn in the
-- match's own stage (decision 7).
CREATE FUNCTION private.results_match_has_withdrawn_side(p_match public.results_matches)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.results_stage_entries AS entry
    WHERE entry.stage_id = p_match.stage_id
      AND entry.withdrawn
      AND entry.entrant_id IN (p_match.a_entrant_id, p_match.b_entrant_id)
  );
$$;

CREATE FUNCTION private.results_admin_log(
  p_action_type text,
  p_edition public.results_editions,
  p_summary text,
  p_actor_user_id uuid,
  p_actor_discord_user_id text,
  p_actor_username text,
  p_changes jsonb,
  p_target_action_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  action_id uuid;
BEGIN
  INSERT INTO private.results_admin_action_logs (
    action_type, edition_id, competition_key, edition_key, summary,
    actor_user_id, actor_discord_user_id, actor_username, changes, target_action_id
  ) VALUES (
    p_action_type, p_edition.id, p_edition.competition_key, p_edition.edition_key, left(p_summary, 300),
    p_actor_user_id, p_actor_discord_user_id, p_actor_username, p_changes, p_target_action_id
  )
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

CREATE FUNCTION private.results_change(
  p_table text,
  p_id bigint,
  p_before jsonb,
  p_after jsonb
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
RETURN jsonb_build_array(jsonb_build_object('table', p_table, 'id', p_id, 'before', p_before, 'after', p_after));

REVOKE ALL ON FUNCTION private.results_row_values(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_json_integer(jsonb, text, bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_clean_score_text(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_admin_edition_for_edit(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_match_side_name(public.results_matches, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_match_summary(public.results_matches) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_match_has_withdrawn_side(public.results_matches) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_admin_log(text, public.results_editions, text, uuid, text, text, jsonb, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_change(text, bigint, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- Whether an edition can be marked complete. Only a stroke-play event or
-- season can be: one with stroke stages and no match stages (an event with
-- matches is finished when every match is decided). It is ready once every
-- stroke stage has at least one score and someone has a score in the last
-- round of the last stage, so an event cannot be closed before it has been
-- played to its final round. Returns { eligible, ready, reason }.
CREATE FUNCTION private.results_edition_completion(p_edition_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  stroke_count integer;
  match_count integer;
  empty_stage text;
  last_stage record;
  final_round record;
BEGIN
  SELECT count(*) FILTER (WHERE stage.format = 'stroke'),
         count(*) FILTER (WHERE stage.format IN ('bracket', 'round_robin'))
  INTO stroke_count, match_count
  FROM public.results_stages AS stage
  WHERE stage.edition_id = p_edition_id;
  IF stroke_count = 0 OR match_count > 0 THEN
    RETURN jsonb_build_object('eligible', false, 'ready', false,
      'reason', 'Only stroke-play events are marked complete. An event with matches is finished when every match is decided.');
  END IF;

  SELECT stage.label INTO empty_stage
  FROM public.results_stages AS stage
  WHERE stage.edition_id = p_edition_id AND stage.format = 'stroke'
    AND NOT EXISTS (SELECT 1 FROM public.results_stroke_rounds AS round WHERE round.stage_id = stage.id)
  ORDER BY stage.sort_order, stage.id
  LIMIT 1;
  IF empty_stage IS NOT NULL THEN
    RETURN jsonb_build_object('eligible', true, 'ready', false, 'reason', empty_stage || ' has no scores yet.');
  END IF;

  SELECT stage.id, stage.label INTO last_stage
  FROM public.results_stages AS stage
  WHERE stage.edition_id = p_edition_id AND stage.format = 'stroke'
  ORDER BY stage.sort_order DESC, stage.id DESC
  LIMIT 1;
  SELECT round.round_key, round.label INTO final_round
  FROM public.results_stage_rounds AS round
  WHERE round.stage_id = last_stage.id
  ORDER BY round.round_order DESC
  LIMIT 1;
  IF final_round.round_key IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.results_stroke_rounds AS round
    WHERE round.stage_id = last_stage.id AND round.round_key = final_round.round_key
  ) THEN
    RETURN jsonb_build_object('eligible', true, 'ready', false,
      'reason', 'No one has a score in the last round of ' || last_stage.label || ' (' || final_round.label || ') yet.');
  END IF;

  RETURN jsonb_build_object('eligible', true, 'ready', true, 'reason', NULL);
END;
$$;

REVOKE ALL ON FUNCTION private.results_edition_completion(bigint) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Admin reads
-- ---------------------------------------------------------------------------

-- Every edition of a competition, any status, for the editor's picker.
CREATE FUNCTION public.results_admin_editions(p_competition text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', edition.id,
      'competition_key', edition.competition_key,
      'edition_key', edition.edition_key,
      'label', edition.label,
      'ordinal', edition.ordinal,
      'status', edition.status,
      'completed_at', edition.completed_at,
      'row_version', edition.row_version
    ) ORDER BY edition.ordinal DESC, edition.edition_key DESC)
    FROM public.results_editions AS edition
    WHERE edition.competition_key = p_competition
  ), '[]'::jsonb);
END;
$$;

-- One edition in any status with the rows the editor needs: the raw rows it
-- edits (with row versions) and the calculated results it shows beside them.
-- The public read, published_tournament_results, is unchanged.
CREATE FUNCTION public.results_admin_edition(p_competition text, p_edition text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  ed public.results_editions%ROWTYPE;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  SELECT * INTO ed
  FROM public.results_editions
  WHERE competition_key = p_competition AND edition_key = p_edition;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'id', ed.id, 'competition_key', ed.competition_key, 'edition_key', ed.edition_key,
      'label', ed.label, 'ordinal', ed.ordinal, 'status', ed.status,
      'row_version', ed.row_version, 'updated_at', ed.updated_at, 'settings', ed.settings,
      'completed_at', ed.completed_at, 'completion', private.results_edition_completion(ed.id),
      'can_edit', ed.status <> 'locked'
    ),
    'stages', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', stage.id, 'stage_key', stage.stage_key, 'label', stage.label, 'format', stage.format,
        'sort_order', stage.sort_order, 'rules', stage.rules
      ) ORDER BY stage.sort_order, stage.id)
      FROM public.results_stages AS stage
      WHERE stage.edition_id = ed.id
    ), '[]'::jsonb),
    'stage_rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_id', round.stage_id, 'round_key', round.round_key, 'round_group', round.round_group,
        'round_order', round.round_order, 'label', round.label
      ) ORDER BY round.stage_id, round.round_order)
      FROM public.results_stage_rounds AS round
      JOIN public.results_stages AS stage ON stage.id = round.stage_id
      WHERE stage.edition_id = ed.id
    ), '[]'::jsonb),
    'teams', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', team.id, 'team_key', team.team_key, 'name', team.name, 'sort_order', team.sort_order
      ) ORDER BY team.sort_order, team.id)
      FROM public.results_teams AS team
      WHERE team.edition_id = ed.id
    ), '[]'::jsonb),
    'entrants', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', entrant.id, 'name_key', entrant.name_key, 'display_name', entrant.display_name,
        'team_id', entrant.team_id, 'seed', entrant.seed, 'sort_order', entrant.sort_order
      ) ORDER BY entrant.sort_order, entrant.id)
      FROM public.results_entrants AS entrant
      WHERE entrant.edition_id = ed.id
    ), '[]'::jsonb),
    'stage_entries', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', entry.id, 'stage_id', entry.stage_id, 'entry_key', entry.entry_key,
        'entrant_id', entry.entrant_id, 'team_id', entry.team_id,
        'from_match_id', entry.from_match_id, 'from_outcome', entry.from_outcome,
        'group_key', entry.group_key, 'seed', entry.seed, 'slot', entry.slot,
        'display_name', entry.display_name, 'withdrawn', entry.withdrawn,
        'typed_points', entry.typed_points, 'typed_diff', entry.typed_diff,
        'typed_record', entry.typed_record, 'row_version', entry.row_version
      ) ORDER BY entry.stage_id, entry.group_key NULLS FIRST, entry.slot NULLS LAST, entry.id)
      FROM public.results_stage_entries AS entry
      WHERE entry.edition_id = ed.id
    ), '[]'::jsonb),
    'matches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', match.id, 'stage_id', match.stage_id, 'match_key', match.match_key,
        'sort_order', match.sort_order, 'match_number', match.match_number,
        'round_code', match.round_code, 'group_key', match.group_key, 'week', match.week,
        'a_entrant_id', match.a_entrant_id, 'a_team_id', match.a_team_id,
        'a_from_match_id', match.a_from_match_id, 'a_from_outcome', match.a_from_outcome, 'a_is_bye', match.a_is_bye,
        'b_entrant_id', match.b_entrant_id, 'b_team_id', match.b_team_id,
        'b_from_match_id', match.b_from_match_id, 'b_from_outcome', match.b_from_outcome, 'b_is_bye', match.b_is_bye,
        'a_label', match.details->>'a_label', 'b_label', match.details->>'b_label',
        'score_a', match.score_a, 'score_b', match.score_b,
        'score_a_text', match.score_a_text, 'score_b_text', match.score_b_text,
        'outcome', match.outcome, 'forfeit_side', match.forfeit_side,
        'winner_override', match.winner_override, 'notes', match.notes,
        'row_version', match.row_version, 'updated_at', match.updated_at
      ) ORDER BY match.stage_id, match.sort_order, match.id)
      FROM public.results_matches AS match
      WHERE match.edition_id = ed.id
    ), '[]'::jsonb),
    'match_games', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', game.match_id, 'kind', game.kind, 'game_number', game.game_number,
        'score_a', game.score_a, 'score_b', game.score_b,
        'score_a_text', game.score_a_text, 'score_b_text', game.score_b_text
      ) ORDER BY game.match_id, game.kind, game.game_number)
      FROM public.results_match_games AS game
      JOIN public.results_matches AS match ON match.id = game.match_id
      WHERE match.edition_id = ed.id
    ), '[]'::jsonb),
    'stroke_rounds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_id', round.stage_id, 'entrant_id', round.entrant_id, 'round_key', round.round_key,
        'score', round.score, 'row_version', round.row_version
      ) ORDER BY round.stage_id, round.entrant_id, round.round_key)
      FROM public.results_stroke_rounds AS round
      WHERE round.edition_id = ed.id
    ), '[]'::jsonb),
    'match_game_results', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', result.match_id, 'stage_id', result.stage_id, 'is_pending', result.is_pending,
        'is_void', result.is_void, 'games_won_a', result.games_won_a, 'games_won_b', result.games_won_b,
        'diff_a', result.diff_a, 'diff_b', result.diff_b, 'result_a', result.result_a, 'result_b', result.result_b
      ) ORDER BY result.stage_id, result.sort_order, result.match_id)
      FROM public.results_match_game_results AS result
      WHERE result.edition_id = ed.id
    ), '[]'::jsonb),
    'round_robin_standings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', standing.stage_entry_id, 'stage_id', standing.stage_id,
        'entrant_id', standing.entrant_id, 'group_key', standing.group_key, 'slot', standing.slot,
        'withdrawn', standing.withdrawn, 'matches_played', standing.matches_played,
        'match_wins', standing.match_wins, 'match_losses', standing.match_losses,
        'games_won', standing.games_won, 'games_lost', standing.games_lost, 'diff', standing.diff
      ) ORDER BY standing.stage_id, standing.group_key, standing.slot, standing.stage_entry_id)
      FROM public.results_round_robin_standings AS standing
      WHERE standing.edition_id = ed.id
    ), '[]'::jsonb),
    'stroke_player_totals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', total.stage_entry_id, 'stage_id', total.stage_id, 'entrant_id', total.entrant_id,
        'team_id', total.team_id, 'rounds_played', total.rounds_played, 'total', total.total,
        'total_rank', total.total_rank, 'list_position', total.list_position
      ) ORDER BY total.stage_id, total.list_position)
      FROM public.results_stroke_player_totals AS total
      WHERE total.edition_id = ed.id
    ), '[]'::jsonb),
    'stroke_player_group_totals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'stage_entry_id', total.stage_entry_id, 'stage_id', total.stage_id, 'entrant_id', total.entrant_id,
        'round_group', total.round_group, 'group_total', total.group_total
      ) ORDER BY total.stage_id, total.group_order, total.list_position)
      FROM public.results_stroke_player_group_totals AS total
      WHERE total.edition_id = ed.id
    ), '[]'::jsonb),
    'bracket_state', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'match_id', state.match_id, 'stage_id', state.stage_id,
        'a_entrant_id', state.a_entrant_id, 'a_team_id', state.a_team_id, 'a_is_bye', state.a_is_bye,
        'b_entrant_id', state.b_entrant_id, 'b_team_id', state.b_team_id, 'b_is_bye', state.b_is_bye,
        'status', state.status, 'winner_side', state.winner_side, 'display_number', state.display_number
      ) ORDER BY state.stage_id, state.sort_order, state.match_id)
      FROM public.results_bracket_state(ed.id) AS state
    ), '[]'::jsonb)
  );
END;
$$;

-- The audit trail of one edition, newest first, with whether each action can
-- still be offered for undo. Whether its rows still hold the logged values is
-- checked by the undo itself.
CREATE FUNCTION public.results_admin_actions(p_edition_id bigint, p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  edition_status text;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Log limit must be between 1 and 200.' USING ERRCODE = '22023';
  END IF;

  SELECT status INTO edition_status FROM public.results_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown edition.' USING ERRCODE = '22023';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'action_id', log.id,
      'action_type', log.action_type,
      'summary', log.summary,
      'actor_username', log.actor_username,
      'actor_discord_user_id', log.actor_discord_user_id,
      'created_at', log.created_at,
      'change_count', jsonb_array_length(log.changes),
      'changes', log.changes,
      'target_action_id', log.target_action_id,
      'undone_at', log.undone_at,
      'undone_by_action_id', log.undone_by_action_id,
      'can_undo', log.action_type <> 'undo'
        AND log.undone_by_action_id IS NULL
        AND (edition_status <> 'locked' OR log.action_type = 'edition_status')
    ) ORDER BY log.created_at DESC, log.id DESC)
    FROM (
      SELECT *
      FROM private.results_admin_action_logs AS recent
      WHERE recent.edition_id = p_edition_id
      ORDER BY recent.created_at DESC, recent.id DESC
      LIMIT p_limit
    ) AS log
  ), '[]'::jsonb);
END;
$$;

-- ---------------------------------------------------------------------------
-- Match result (results_matches)
-- ---------------------------------------------------------------------------

-- Records or clears the result fields of one match: scores and the text
-- typed beside them, outcome, forfeit side and winner override. Clearing is
-- outcome 'normal' with every other field null. A void match has no scores,
-- and its game rows are removed in the same action (decision 7: a void match
-- has no games). Matches of a stage scored by games keep no match-level
-- scores; their games are saved with results_admin_set_match_games.
CREATE FUNCTION public.results_admin_set_match_result(
  p_match_id bigint,
  p_expected_version bigint,
  p_outcome text,
  p_score_a integer DEFAULT NULL,
  p_score_b integer DEFAULT NULL,
  p_score_a_text text DEFAULT NULL,
  p_score_b_text text DEFAULT NULL,
  p_forfeit_side text DEFAULT NULL,
  p_winner_override text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  before_match public.results_matches%ROWTYPE;
  after_match public.results_matches%ROWTYPE;
  game public.results_match_games%ROWTYPE;
  match_edition_id bigint;
  clean_a_text text := private.results_clean_score_text(p_score_a_text, 'Score text A');
  clean_b_text text := private.results_clean_score_text(p_score_b_text, 'Score text B');
  game_changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_match_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Match and expected version are required.' USING ERRCODE = '22023';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('normal', 'forfeit', 'void') THEN
    RAISE EXCEPTION 'Outcome must be normal, forfeit or void.' USING ERRCODE = '22023';
  END IF;
  IF (p_outcome = 'forfeit') <> (p_forfeit_side IS NOT NULL)
    OR (p_forfeit_side IS NOT NULL AND p_forfeit_side NOT IN ('a', 'b'))
  THEN
    RAISE EXCEPTION 'A forfeit names the side that forfeited (a or b), and only a forfeit does.'
      USING ERRCODE = '22023';
  END IF;
  IF p_winner_override IS NOT NULL AND p_winner_override NOT IN ('a', 'b') THEN
    RAISE EXCEPTION 'Winner override must be a, b or empty.' USING ERRCODE = '22023';
  END IF;
  IF p_score_a NOT BETWEEN -999 AND 999 OR p_score_b NOT BETWEEN -999 AND 999 THEN
    RAISE EXCEPTION 'Scores must be between -999 and 999.' USING ERRCODE = '22023';
  END IF;
  IF p_outcome = 'void' AND num_nonnulls(p_score_a, p_score_b, clean_a_text, clean_b_text) > 0 THEN
    RAISE EXCEPTION 'A void match has no scores.' USING ERRCODE = '22023';
  END IF;

  SELECT match.edition_id INTO match_edition_id FROM public.results_matches AS match WHERE match.id = p_match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown match.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(match_edition_id);

  SELECT * INTO before_match FROM public.results_matches WHERE id = p_match_id FOR UPDATE;
  IF before_match.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'This match changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = before_match.stage_id;
  IF stage.rules->>'match_scoring' = 'games'
    AND num_nonnulls(p_score_a, p_score_b, clean_a_text, clean_b_text) > 0
  THEN
    RAISE EXCEPTION '% is scored by games. Enter the rounds instead of a match score.', stage.label
      USING ERRCODE = '22023';
  END IF;
  IF private.results_match_has_withdrawn_side(before_match) THEN
    RAISE EXCEPTION 'A withdrawn player''s matches stay void. Reinstate the player to change this match.'
      USING ERRCODE = '55000';
  END IF;

  IF before_match.score_a IS NOT DISTINCT FROM p_score_a
    AND before_match.score_b IS NOT DISTINCT FROM p_score_b
    AND before_match.score_a_text IS NOT DISTINCT FROM clean_a_text
    AND before_match.score_b_text IS NOT DISTINCT FROM clean_b_text
    AND before_match.outcome = p_outcome
    AND before_match.forfeit_side IS NOT DISTINCT FROM p_forfeit_side
    AND before_match.winner_override IS NOT DISTINCT FROM p_winner_override
  THEN
    RAISE EXCEPTION 'There are no changes to save.' USING ERRCODE = '55000';
  END IF;

  IF p_outcome = 'void' THEN
    FOR game IN
      DELETE FROM public.results_match_games WHERE match_id = p_match_id RETURNING *
    LOOP
      game_changes := game_changes || private.results_change('results_match_games', game.id, to_jsonb(game), NULL);
    END LOOP;
  END IF;

  UPDATE public.results_matches
  SET score_a = p_score_a,
      score_b = p_score_b,
      score_a_text = clean_a_text,
      score_b_text = clean_b_text,
      outcome = p_outcome,
      forfeit_side = p_forfeit_side,
      winner_override = p_winner_override
  WHERE id = p_match_id
  RETURNING * INTO after_match;

  action_id := private.results_admin_log(
    'match_result', edition, private.results_match_summary(after_match),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_matches', after_match.id, to_jsonb(before_match), to_jsonb(after_match))
      || game_changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'match_id', after_match.id, 'row_version', after_match.row_version);
END;
$$;

-- ---------------------------------------------------------------------------
-- Match games (results_match_games)
-- ---------------------------------------------------------------------------

-- Replaces the games of one match with p_games, a JSON array of objects
-- {kind, game_number, score_a, score_b, score_a_text, score_b_text}; kind
-- defaults to 'round'. A blank side is null. In a stage scored by games
-- (Super League rounds, including a tiebreak match) the games are the result,
-- and an empty array makes the match pending again. In any other match stage
-- (Masters rounds and sudden death, Championship rounds, Lightning Cup sets)
-- the games are the detail shown beside the match score, which is saved with
-- results_admin_set_match_result.
CREATE FUNCTION public.results_admin_set_match_games(
  p_match_id bigint,
  p_expected_version bigint,
  p_games jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  match_row public.results_matches%ROWTYPE;
  old_game public.results_match_games%ROWTYPE;
  new_game public.results_match_games%ROWTYPE;
  item record;
  wanted jsonb := '[]'::jsonb;
  changes jsonb := '[]'::jsonb;
  match_edition_id bigint;
  game_kind text;
  game_number bigint;
  score_a bigint;
  score_b bigint;
  text_a text;
  text_b text;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_match_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Match and expected version are required.' USING ERRCODE = '22023';
  END IF;
  IF p_games IS NULL OR jsonb_typeof(p_games) <> 'array' OR jsonb_array_length(p_games) > 20 THEN
    RAISE EXCEPTION 'Games must be an array of at most 20 games.' USING ERRCODE = '22023';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_games) LOOP
    IF jsonb_typeof(item.value) <> 'object' OR EXISTS (
      SELECT 1 FROM jsonb_object_keys(item.value) AS key
      WHERE key NOT IN ('kind', 'game_number', 'score_a', 'score_b', 'score_a_text', 'score_b_text')
    ) THEN
      RAISE EXCEPTION 'Each game is an object with kind, game_number, score_a, score_b and optional score texts.'
        USING ERRCODE = '22023';
    END IF;
    game_kind := COALESCE(item.value->>'kind', 'round');
    IF game_kind NOT IN ('round', 'sudden_death', 'set') THEN
      RAISE EXCEPTION 'Game kind must be round, sudden_death or set.' USING ERRCODE = '22023';
    END IF;
    game_number := private.results_json_integer(item.value->'game_number', 'Game number', 1, 20);
    IF game_number IS NULL THEN
      RAISE EXCEPTION 'Each game needs a game number.' USING ERRCODE = '22023';
    END IF;
    score_a := private.results_json_integer(item.value->'score_a', 'Round score', -999, 999);
    score_b := private.results_json_integer(item.value->'score_b', 'Round score', -999, 999);
    IF jsonb_typeof(item.value->'score_a_text') NOT IN ('string', 'null')
      OR jsonb_typeof(item.value->'score_b_text') NOT IN ('string', 'null')
    THEN
      RAISE EXCEPTION 'Score texts must be strings.' USING ERRCODE = '22023';
    END IF;
    text_a := private.results_clean_score_text(item.value->>'score_a_text', 'Score text A');
    text_b := private.results_clean_score_text(item.value->>'score_b_text', 'Score text B');
    IF num_nonnulls(score_a, score_b, text_a, text_b) = 0 THEN
      RAISE EXCEPTION 'Game % has no score. Leave a blank game out.', game_number USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(wanted) AS seen
      WHERE seen->>'kind' = game_kind AND (seen->>'game_number')::bigint = game_number
    ) THEN
      RAISE EXCEPTION 'Game % % appears twice.', game_kind, game_number USING ERRCODE = '22023';
    END IF;
    wanted := wanted || jsonb_build_array(jsonb_build_object(
      'kind', game_kind, 'game_number', game_number, 'score_a', score_a, 'score_b', score_b,
      'score_a_text', text_a, 'score_b_text', text_b
    ));
  END LOOP;

  SELECT match.edition_id INTO match_edition_id FROM public.results_matches AS match WHERE match.id = p_match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown match.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(match_edition_id);

  SELECT * INTO match_row FROM public.results_matches WHERE id = p_match_id FOR UPDATE;
  IF match_row.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'This match changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = match_row.stage_id;
  IF stage.format NOT IN ('bracket', 'round_robin') THEN
    RAISE EXCEPTION '% has no matches.', stage.label USING ERRCODE = '22023';
  END IF;
  IF private.results_match_has_withdrawn_side(match_row) THEN
    RAISE EXCEPTION 'A withdrawn player''s matches stay void. Reinstate the player to enter rounds.'
      USING ERRCODE = '55000';
  END IF;
  IF match_row.outcome = 'void' THEN
    RAISE EXCEPTION 'A void match has no games. Set its outcome to normal first.' USING ERRCODE = '55000';
  END IF;

  -- Games no longer wanted.
  FOR old_game IN
    DELETE FROM public.results_match_games AS game
    WHERE game.match_id = p_match_id
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(wanted) AS keep
        WHERE keep->>'kind' = game.kind AND (keep->>'game_number')::integer = game.game_number
      )
    RETURNING game.*
  LOOP
    changes := changes || private.results_change('results_match_games', old_game.id, to_jsonb(old_game), NULL);
  END LOOP;

  -- Games added or changed, in the order given.
  FOR item IN SELECT value FROM jsonb_array_elements(wanted) LOOP
    SELECT * INTO old_game
    FROM public.results_match_games AS game
    WHERE game.match_id = p_match_id
      AND game.kind = item.value->>'kind'
      AND game.game_number = (item.value->>'game_number')::integer
    FOR UPDATE;

    IF NOT FOUND THEN
      INSERT INTO public.results_match_games (match_id, kind, game_number, score_a, score_b, score_a_text, score_b_text)
      VALUES (
        p_match_id, item.value->>'kind', (item.value->>'game_number')::integer,
        (item.value->>'score_a')::integer, (item.value->>'score_b')::integer,
        item.value->>'score_a_text', item.value->>'score_b_text'
      )
      RETURNING * INTO new_game;
      changes := changes || private.results_change('results_match_games', new_game.id, NULL, to_jsonb(new_game));
    ELSIF old_game.score_a IS DISTINCT FROM (item.value->>'score_a')::integer
      OR old_game.score_b IS DISTINCT FROM (item.value->>'score_b')::integer
      OR old_game.score_a_text IS DISTINCT FROM item.value->>'score_a_text'
      OR old_game.score_b_text IS DISTINCT FROM item.value->>'score_b_text'
    THEN
      UPDATE public.results_match_games
      SET score_a = (item.value->>'score_a')::integer,
          score_b = (item.value->>'score_b')::integer,
          score_a_text = item.value->>'score_a_text',
          score_b_text = item.value->>'score_b_text'
      WHERE id = old_game.id
      RETURNING * INTO new_game;
      changes := changes || private.results_change('results_match_games', new_game.id, to_jsonb(old_game), to_jsonb(new_game));
    END IF;
  END LOOP;

  IF jsonb_array_length(changes) = 0 THEN
    RAISE EXCEPTION 'There are no changes to save.' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO match_row FROM public.results_matches WHERE id = p_match_id;
  action_id := private.results_admin_log(
    'match_games', edition, private.results_match_summary(match_row),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'match_id', match_row.id, 'row_version', match_row.row_version);
END;
$$;

-- ---------------------------------------------------------------------------
-- Stroke rounds (results_stroke_rounds)
-- ---------------------------------------------------------------------------

-- Enters, changes or clears round scores in one stroke stage. p_changes is a
-- JSON array of at most 200 cells {entrant_id, round_key, expected_version,
-- score}. expected_version is the row version the editor read, or null for a
-- cell it read as blank; score null clears the cell. The player must already
-- be entered in the stage and the round must be one of the stage's rounds.
-- All cells are checked before any is written, and they save together.
CREATE FUNCTION public.results_admin_set_stroke_rounds(p_stage_id bigint, p_changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  current_round public.results_stroke_rounds%ROWTYPE;
  saved_round public.results_stroke_rounds%ROWTYPE;
  item record;
  cells jsonb := '[]'::jsonb;
  changes jsonb := '[]'::jsonb;
  saved jsonb := '[]'::jsonb;
  entrant_id bigint;
  round_key text;
  expected_version bigint;
  score bigint;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR p_changes IS NULL OR jsonb_typeof(p_changes) <> 'array'
    OR jsonb_array_length(p_changes) NOT BETWEEN 1 AND 200
  THEN
    RAISE EXCEPTION 'Stage and between 1 and 200 round changes are required.' USING ERRCODE = '22023';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    IF jsonb_typeof(item.value) <> 'object' OR EXISTS (
      SELECT 1 FROM jsonb_object_keys(item.value) AS key
      WHERE key NOT IN ('entrant_id', 'round_key', 'expected_version', 'score')
    ) OR jsonb_typeof(item.value->'round_key') IS DISTINCT FROM 'string'
    THEN
      RAISE EXCEPTION 'Each change is an object with entrant_id, round_key, expected_version and score.'
        USING ERRCODE = '22023';
    END IF;
    entrant_id := private.results_json_integer(item.value->'entrant_id', 'Entrant', 1, 9223372036854775807);
    round_key := item.value->>'round_key';
    expected_version := private.results_json_integer(item.value->'expected_version', 'Expected version', 1, 9223372036854775807);
    score := private.results_json_integer(item.value->'score', 'Round score', -99, 199);
    IF entrant_id IS NULL OR btrim(round_key) = '' OR length(round_key) > 40 THEN
      RAISE EXCEPTION 'Each change needs an entrant and a round.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(cells) AS seen
      WHERE (seen->>'entrant_id')::bigint = entrant_id AND seen->>'round_key' = round_key
    ) THEN
      RAISE EXCEPTION 'Round % for entrant % appears twice.', round_key, entrant_id USING ERRCODE = '22023';
    END IF;
    cells := cells || jsonb_build_array(jsonb_build_object(
      'entrant_id', entrant_id, 'round_key', round_key, 'expected_version', expected_version, 'score', score
    ));
  END LOOP;

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.format <> 'stroke' THEN
    RAISE EXCEPTION 'Unknown stroke stage.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  -- Two saves of the same blank cell would otherwise both insert.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  -- Check every cell before writing any.
  FOR item IN SELECT value FROM jsonb_array_elements(cells) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.results_stage_rounds AS round
      WHERE round.stage_id = stage.id AND round.round_key = item.value->>'round_key'
    ) THEN
      RAISE EXCEPTION 'Round % is not a round of %.', item.value->>'round_key', stage.label USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.results_stage_entries AS entry
      WHERE entry.stage_id = stage.id AND entry.entrant_id = (item.value->>'entrant_id')::bigint
    ) THEN
      RAISE EXCEPTION 'Entrant % is not entered in %.', item.value->>'entrant_id', stage.label USING ERRCODE = '22023';
    END IF;

    SELECT * INTO current_round
    FROM public.results_stroke_rounds AS round
    WHERE round.stage_id = stage.id
      AND round.entrant_id = (item.value->>'entrant_id')::bigint
      AND round.round_key = item.value->>'round_key'
    FOR UPDATE;
    IF (FOUND AND current_round.row_version IS DISTINCT FROM (item.value->>'expected_version')::bigint)
      OR (NOT FOUND AND item.value->>'expected_version' IS NOT NULL)
    THEN
      RAISE EXCEPTION 'A round score changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
    END IF;
  END LOOP;

  FOR item IN SELECT value FROM jsonb_array_elements(cells) LOOP
    SELECT * INTO current_round
    FROM public.results_stroke_rounds AS round
    WHERE round.stage_id = stage.id
      AND round.entrant_id = (item.value->>'entrant_id')::bigint
      AND round.round_key = item.value->>'round_key';

    IF NOT FOUND AND item.value->>'score' IS NOT NULL THEN
      INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
      VALUES (stage.edition_id, stage.id, (item.value->>'entrant_id')::bigint, item.value->>'round_key',
        (item.value->>'score')::integer)
      RETURNING * INTO saved_round;
      changes := changes || private.results_change('results_stroke_rounds', saved_round.id, NULL, to_jsonb(saved_round));
    ELSIF FOUND AND item.value->>'score' IS NULL THEN
      DELETE FROM public.results_stroke_rounds WHERE id = current_round.id;
      saved_round := NULL;
      changes := changes || private.results_change('results_stroke_rounds', current_round.id, to_jsonb(current_round), NULL);
    ELSIF FOUND AND current_round.score <> (item.value->>'score')::integer THEN
      UPDATE public.results_stroke_rounds SET score = (item.value->>'score')::integer
      WHERE id = current_round.id
      RETURNING * INTO saved_round;
      changes := changes || private.results_change('results_stroke_rounds', saved_round.id, to_jsonb(current_round), to_jsonb(saved_round));
    ELSIF FOUND THEN
      saved_round := current_round;
    ELSE
      saved_round := NULL;
    END IF;

    saved := saved || jsonb_build_array(jsonb_build_object(
      'entrant_id', (item.value->>'entrant_id')::bigint,
      'round_key', item.value->>'round_key',
      'score', saved_round.score,
      'row_version', saved_round.row_version
    ));
  END LOOP;

  IF jsonb_array_length(changes) = 0 THEN
    RAISE EXCEPTION 'There are no changes to save.' USING ERRCODE = '55000';
  END IF;

  action_id := private.results_admin_log(
    'stroke_rounds', edition,
    stage.label || ' · ' || jsonb_array_length(changes) || ' round score'
      || CASE WHEN jsonb_array_length(changes) = 1 THEN '' ELSE 's' END || ' ('
      || (SELECT string_agg(DISTINCT entrant.display_name, ', ' ORDER BY entrant.display_name)
          FROM jsonb_array_elements(changes) AS change
          JOIN public.results_entrants AS entrant
            ON entrant.id = COALESCE(change->'after'->>'entrant_id', change->'before'->>'entrant_id')::bigint)
      || ')',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'cells', saved);
END;
$$;

-- ---------------------------------------------------------------------------
-- Withdraw or reinstate a round-robin entry (decision 7)
-- ---------------------------------------------------------------------------

-- Withdrawing a Super League player marks their stage entry withdrawn and
-- makes every one of their matches in that stage void: no winner, no
-- override, no scores and no game rows. Reinstating clears the flag and
-- returns their void matches to normal, without scores (pending), except
-- those against another player who is still withdrawn. Results removed by a
-- withdrawal come back only by undoing that withdrawal.
CREATE FUNCTION public.results_admin_set_entry_withdrawn(
  p_stage_entry_id bigint,
  p_expected_version bigint,
  p_withdrawn boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  before_entry public.results_stage_entries%ROWTYPE;
  after_entry public.results_stage_entries%ROWTYPE;
  before_match public.results_matches%ROWTYPE;
  after_match public.results_matches%ROWTYPE;
  game public.results_match_games%ROWTYPE;
  entry_edition_id bigint;
  opponent_id bigint;
  changes jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_entry_id IS NULL OR p_expected_version IS NULL OR p_withdrawn IS NULL THEN
    RAISE EXCEPTION 'Stage entry, expected version and withdrawn state are required.' USING ERRCODE = '22023';
  END IF;

  SELECT entry.edition_id INTO entry_edition_id
  FROM public.results_stage_entries AS entry WHERE entry.id = p_stage_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown stage entry.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(entry_edition_id);

  SELECT * INTO before_entry FROM public.results_stage_entries WHERE id = p_stage_entry_id FOR UPDATE;
  IF before_entry.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'This player''s entry changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = before_entry.stage_id;
  IF stage.format <> 'round_robin' OR stage.rules->>'match_scoring' IS DISTINCT FROM 'games'
    OR before_entry.entrant_id IS NULL
  THEN
    RAISE EXCEPTION 'Withdrawal applies to a player in a round robin scored by games.' USING ERRCODE = '22023';
  END IF;
  IF before_entry.withdrawn = p_withdrawn THEN
    RAISE EXCEPTION 'This player is already %.', CASE WHEN p_withdrawn THEN 'withdrawn' ELSE 'active' END
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.results_stage_entries SET withdrawn = p_withdrawn
  WHERE id = p_stage_entry_id
  RETURNING * INTO after_entry;
  changes := private.results_change('results_stage_entries', after_entry.id, to_jsonb(before_entry), to_jsonb(after_entry));

  FOR before_match IN
    SELECT * FROM public.results_matches AS match
    WHERE match.stage_id = stage.id
      AND before_entry.entrant_id IN (match.a_entrant_id, match.b_entrant_id)
    ORDER BY match.sort_order, match.id
    FOR UPDATE
  LOOP
    IF p_withdrawn THEN
      FOR game IN
        DELETE FROM public.results_match_games WHERE match_id = before_match.id RETURNING *
      LOOP
        changes := changes || private.results_change('results_match_games', game.id, to_jsonb(game), NULL);
      END LOOP;
      IF before_match.outcome <> 'void'
        OR num_nonnulls(before_match.score_a, before_match.score_b, before_match.score_a_text,
          before_match.score_b_text, before_match.forfeit_side, before_match.winner_override) > 0
      THEN
        UPDATE public.results_matches
        SET outcome = 'void', forfeit_side = NULL, winner_override = NULL,
            score_a = NULL, score_b = NULL, score_a_text = NULL, score_b_text = NULL
        WHERE id = before_match.id
        RETURNING * INTO after_match;
        changes := changes || private.results_change('results_matches', after_match.id, to_jsonb(before_match), to_jsonb(after_match));
      END IF;
    ELSE
      opponent_id := CASE WHEN before_match.a_entrant_id = before_entry.entrant_id
        THEN before_match.b_entrant_id ELSE before_match.a_entrant_id END;
      IF before_match.outcome = 'void' AND NOT EXISTS (
        SELECT 1 FROM public.results_stage_entries AS other
        WHERE other.stage_id = stage.id AND other.entrant_id = opponent_id AND other.withdrawn
      ) THEN
        UPDATE public.results_matches SET outcome = 'normal'
        WHERE id = before_match.id
        RETURNING * INTO after_match;
        changes := changes || private.results_change('results_matches', after_match.id, to_jsonb(before_match), to_jsonb(after_match));
      END IF;
    END IF;
  END LOOP;

  action_id := private.results_admin_log(
    'entry_withdrawal', edition,
    concat_ws(' · ', stage.label, before_entry.group_key,
      COALESCE(before_entry.display_name,
        (SELECT entrant.display_name FROM public.results_entrants AS entrant WHERE entrant.id = before_entry.entrant_id)))
      || CASE WHEN p_withdrawn THEN ' withdrawn' ELSE ' reinstated' END,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'stage_entry_id', after_entry.id,
    'row_version', after_entry.row_version, 'withdrawn', after_entry.withdrawn,
    'matches_changed', (SELECT count(*) FROM jsonb_array_elements(changes) AS change
                        WHERE change->>'table' = 'results_matches')
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Typed standings of a round-robin entry (World Cup groups)
-- ---------------------------------------------------------------------------

-- World Cup group standings are typed, not calculated (the stage rule
-- standings = typed): points, difference and the record text of one team or
-- player. A null clears the value.
CREATE FUNCTION public.results_admin_set_entry_standings(
  p_stage_entry_id bigint,
  p_expected_version bigint,
  p_points integer DEFAULT NULL,
  p_diff integer DEFAULT NULL,
  p_record text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  before_entry public.results_stage_entries%ROWTYPE;
  after_entry public.results_stage_entries%ROWTYPE;
  entry_edition_id bigint;
  clean_record text := private.results_clean_score_text(p_record, 'Record');
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_entry_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Stage entry and expected version are required.' USING ERRCODE = '22023';
  END IF;
  IF p_points NOT BETWEEN -9999 AND 9999 OR p_diff NOT BETWEEN -9999 AND 9999 THEN
    RAISE EXCEPTION 'Points and difference must be between -9999 and 9999.' USING ERRCODE = '22023';
  END IF;

  SELECT entry.edition_id INTO entry_edition_id
  FROM public.results_stage_entries AS entry WHERE entry.id = p_stage_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown stage entry.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(entry_edition_id);

  SELECT * INTO before_entry FROM public.results_stage_entries WHERE id = p_stage_entry_id FOR UPDATE;
  IF before_entry.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'These standings changed since they were loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = before_entry.stage_id;
  IF stage.format <> 'round_robin' OR stage.rules->>'standings' IS DISTINCT FROM 'typed' THEN
    RAISE EXCEPTION 'The standings of % are calculated from its matches.', stage.label USING ERRCODE = '22023';
  END IF;
  IF before_entry.typed_points IS NOT DISTINCT FROM p_points
    AND before_entry.typed_diff IS NOT DISTINCT FROM p_diff
    AND before_entry.typed_record IS NOT DISTINCT FROM clean_record
  THEN
    RAISE EXCEPTION 'There are no changes to save.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.results_stage_entries
  SET typed_points = p_points, typed_diff = p_diff, typed_record = clean_record
  WHERE id = p_stage_entry_id
  RETURNING * INTO after_entry;

  action_id := private.results_admin_log(
    'entry_standings', edition,
    concat_ws(' · ', stage.label, after_entry.group_key,
      COALESCE(after_entry.display_name,
        (SELECT entrant.display_name FROM public.results_entrants AS entrant WHERE entrant.id = after_entry.entrant_id),
        (SELECT team.name FROM public.results_teams AS team WHERE team.id = after_entry.team_id)))
      || ' standings',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_stage_entries', after_entry.id, to_jsonb(before_entry), to_jsonb(after_entry))
  );

  RETURN jsonb_build_object('action_id', action_id, 'stage_entry_id', after_entry.id, 'row_version', after_entry.row_version);
END;
$$;

-- ---------------------------------------------------------------------------
-- Add a player to a stroke stage (Pro League solo players)
-- ---------------------------------------------------------------------------

-- Enters a player in one stroke stage so their rounds can be scored. The
-- player joins without a team, after the last listed player. A name already
-- known in the edition (compared without case or repeated spaces, like the
-- importer's name key) is the same entrant; otherwise a new entrant is made.
CREATE FUNCTION public.results_admin_add_stroke_player(p_stage_id bigint, p_display_name text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  entrant public.results_entrants%ROWTYPE;
  entry public.results_stage_entries%ROWTYPE;
  clean_name text := btrim(pg_catalog.regexp_replace(COALESCE(p_display_name, ''), '\s+', ' ', 'g'));
  entrant_key text;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL THEN
    RAISE EXCEPTION 'Stage is required.' USING ERRCODE = '22023';
  END IF;
  IF clean_name = '' OR length(clean_name) > 64 OR clean_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'A player name of 1 to 64 characters is required.' USING ERRCODE = '22023';
  END IF;
  entrant_key := lower(pg_catalog.normalize(clean_name, 'NFKC'));

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.format <> 'stroke' THEN
    RAISE EXCEPTION 'Unknown stroke stage.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  -- One add at a time per stage, so two saves cannot take the same slot.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  SELECT * INTO entrant
  FROM public.results_entrants AS known
  WHERE known.edition_id = stage.edition_id AND known.name_key = entrant_key
  FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.results_stage_entries AS listed
      WHERE listed.stage_id = stage.id AND listed.entrant_id = entrant.id
    ) THEN
      RAISE EXCEPTION '% is already entered in %.', entrant.display_name, stage.label USING ERRCODE = '55000';
    END IF;
  ELSE
    INSERT INTO public.results_entrants (edition_id, name_key, display_name, sort_order)
    VALUES (
      stage.edition_id, entrant_key, clean_name,
      (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_entrants AS other
       WHERE other.edition_id = stage.edition_id)
    )
    RETURNING * INTO entrant;
    changes := changes || private.results_change('results_entrants', entrant.id, NULL, to_jsonb(entrant));
  END IF;

  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, slot)
  VALUES (
    stage.edition_id, stage.id, 'entrant:' || entrant.name_key, entrant.id,
    (SELECT COALESCE(max(listed.slot), 0) + 1 FROM public.results_stage_entries AS listed
     WHERE listed.stage_id = stage.id)
  )
  RETURNING * INTO entry;
  changes := changes || private.results_change('results_stage_entries', entry.id, NULL, to_jsonb(entry));

  action_id := private.results_admin_log(
    'stage_entry_added', edition, stage.label || ' · ' || entrant.display_name || ' added',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'entrant_id', entrant.id, 'stage_entry_id', entry.id,
    'display_name', entrant.display_name, 'row_version', entry.row_version
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This player is already entered. Reload to see the latest players.' USING ERRCODE = '55000';
END;
$$;

-- ---------------------------------------------------------------------------
-- Edition status
-- ---------------------------------------------------------------------------

-- draft or published. The public read shows published editions only. 'locked'
-- is no longer set; an edition locked earlier can be set back.
CREATE FUNCTION public.results_admin_set_edition_status(
  p_edition_id bigint,
  p_expected_version bigint,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  before_edition public.results_editions%ROWTYPE;
  after_edition public.results_editions%ROWTYPE;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_edition_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Edition and expected version are required.' USING ERRCODE = '22023';
  END IF;
  -- Editions are no longer locked: a finished season stays editable and the editor
  -- asks for confirmation instead. An edition locked earlier can still be set back.
  IF p_status IS NULL OR p_status NOT IN ('draft', 'published') THEN
    RAISE EXCEPTION 'Status must be draft or published.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO before_edition FROM public.results_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown edition.' USING ERRCODE = '22023';
  END IF;
  IF before_edition.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'This edition changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;
  IF before_edition.status = p_status THEN
    RAISE EXCEPTION 'The edition is already %.', p_status USING ERRCODE = '55000';
  END IF;

  UPDATE public.results_editions SET status = p_status
  WHERE id = p_edition_id
  RETURNING * INTO after_edition;

  action_id := private.results_admin_log(
    'edition_status', after_edition,
    after_edition.label || ' · status ' || before_edition.status || ' → ' || after_edition.status,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_editions', after_edition.id, to_jsonb(before_edition), to_jsonb(after_edition))
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'edition_id', after_edition.id,
    'status', after_edition.status, 'row_version', after_edition.row_version
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Edition completion
-- ---------------------------------------------------------------------------

-- Marks a stroke-play event or season complete, or reopens it. Marking needs
-- private.results_edition_completion to say it is ready; reopening is always
-- allowed. Completion locks nothing: the editor asks for confirmation before
-- changing a completed edition.
CREATE FUNCTION public.results_admin_set_edition_complete(
  p_edition_id bigint,
  p_expected_version bigint,
  p_complete boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  before_edition public.results_editions%ROWTYPE;
  after_edition public.results_editions%ROWTYPE;
  completion jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_edition_id IS NULL OR p_expected_version IS NULL OR p_complete IS NULL THEN
    RAISE EXCEPTION 'Edition, expected version and completion are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO before_edition FROM public.results_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown edition.' USING ERRCODE = '22023';
  END IF;
  IF before_edition.row_version <> p_expected_version THEN
    RAISE EXCEPTION 'This edition changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
  END IF;
  IF before_edition.status = 'locked' THEN
    RAISE EXCEPTION '% % is locked. Set it to published first.', before_edition.competition_key, before_edition.label
      USING ERRCODE = '55000';
  END IF;
  IF p_complete = (before_edition.completed_at IS NOT NULL) THEN
    RAISE EXCEPTION '% is already %.', before_edition.label,
      CASE WHEN p_complete THEN 'marked complete' ELSE 'open' END
      USING ERRCODE = '55000';
  END IF;
  IF p_complete THEN
    completion := private.results_edition_completion(before_edition.id);
    IF NOT (completion->>'ready')::boolean THEN
      RAISE EXCEPTION '%', completion->>'reason' USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE public.results_editions
  SET completed_at = CASE WHEN p_complete THEN statement_timestamp() END
  WHERE id = p_edition_id
  RETURNING * INTO after_edition;

  action_id := private.results_admin_log(
    'edition_completion', after_edition,
    after_edition.label || CASE WHEN p_complete THEN ' · marked complete' ELSE ' · reopened' END,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_editions', after_edition.id, to_jsonb(before_edition), to_jsonb(after_edition))
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'edition_id', after_edition.id,
    'completed_at', after_edition.completed_at, 'row_version', after_edition.row_version
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Undo
-- ---------------------------------------------------------------------------

-- Restores the rows of one logged action to their before values, once. Each
-- row must still hold the values the action left (row id and stored values;
-- a version change with no value change does not count), otherwise nothing
-- is restored. An undo is itself logged and cannot be undone. A locked
-- edition allows only the undo of a status change.
CREATE FUNCTION public.results_admin_undo(p_action_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  target private.results_admin_action_logs%ROWTYPE;
  edition public.results_editions%ROWTYPE;
  change record;
  current_row jsonb;
  restored_row jsonb;
  undo_changes jsonb := '[]'::jsonb;
  undo_id uuid;
  row_table text;
  row_id bigint;
  before_row jsonb;
  after_row jsonb;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_action_id IS NULL THEN
    RAISE EXCEPTION 'Action is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;

  -- Edition first, then the log row, in the same order as every edit.
  IF target.action_type = 'edition_status' THEN
    SELECT * INTO edition FROM public.results_editions WHERE id = target.edition_id FOR UPDATE;
  ELSE
    edition := private.results_admin_edition_for_edit(target.edition_id);
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id FOR UPDATE;
  IF target.action_type = 'undo' OR target.undone_by_action_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS prior_undo WHERE prior_undo.target_action_id = target.id
  ) THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;

  FOR change IN
    SELECT item.value, item.ordinality
    FROM jsonb_array_elements(target.changes) WITH ORDINALITY AS item(value, ordinality)
    ORDER BY item.ordinality DESC
  LOOP
    row_table := change.value->>'table';
    row_id := (change.value->>'id')::bigint;
    before_row := change.value->'before';
    after_row := change.value->'after';
    IF jsonb_typeof(before_row) = 'null' THEN before_row := NULL; END IF;
    IF jsonb_typeof(after_row) = 'null' THEN after_row := NULL; END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        SELECT to_jsonb(match) INTO current_row FROM public.results_matches AS match WHERE match.id = row_id FOR UPDATE;
      WHEN 'results_match_games' THEN
        SELECT to_jsonb(game) INTO current_row FROM public.results_match_games AS game WHERE game.id = row_id FOR UPDATE;
      WHEN 'results_stroke_rounds' THEN
        SELECT to_jsonb(round) INTO current_row FROM public.results_stroke_rounds AS round WHERE round.id = row_id FOR UPDATE;
      WHEN 'results_stage_entries' THEN
        SELECT to_jsonb(entry) INTO current_row FROM public.results_stage_entries AS entry WHERE entry.id = row_id FOR UPDATE;
      WHEN 'results_entrants' THEN
        SELECT to_jsonb(entrant) INTO current_row FROM public.results_entrants AS entrant WHERE entrant.id = row_id FOR UPDATE;
      WHEN 'results_editions' THEN
        SELECT to_jsonb(ed) INTO current_row FROM public.results_editions AS ed WHERE ed.id = row_id FOR UPDATE;
      ELSE
        RAISE EXCEPTION 'Unsupported logged table %.', row_table USING ERRCODE = '55000';
    END CASE;
    IF NOT FOUND THEN
      current_row := NULL;
    END IF;

    IF private.results_row_values(current_row) IS DISTINCT FROM private.results_row_values(after_row) THEN
      RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
        USING ERRCODE = '55000';
    END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        UPDATE public.results_matches AS match
        SET score_a = source.score_a, score_b = source.score_b,
            score_a_text = source.score_a_text, score_b_text = source.score_b_text,
            outcome = source.outcome, forfeit_side = source.forfeit_side,
            winner_override = source.winner_override
        FROM jsonb_populate_record(NULL::public.results_matches, before_row) AS source
        WHERE match.id = row_id
        RETURNING to_jsonb(match) INTO restored_row;
      WHEN 'results_match_games' THEN
        IF before_row IS NULL THEN
          DELETE FROM public.results_match_games WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          INSERT INTO public.results_match_games (id, match_id, kind, game_number, score_a, score_b, score_a_text, score_b_text)
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.match_id, source.kind, source.game_number,
                 source.score_a, source.score_b, source.score_a_text, source.score_b_text
          FROM jsonb_populate_record(NULL::public.results_match_games, before_row) AS source
          RETURNING to_jsonb(results_match_games) INTO restored_row;
        ELSE
          UPDATE public.results_match_games AS game
          SET score_a = source.score_a, score_b = source.score_b,
              score_a_text = source.score_a_text, score_b_text = source.score_b_text
          FROM jsonb_populate_record(NULL::public.results_match_games, before_row) AS source
          WHERE game.id = row_id
          RETURNING to_jsonb(game) INTO restored_row;
        END IF;
      WHEN 'results_stroke_rounds' THEN
        IF before_row IS NULL THEN
          DELETE FROM public.results_stroke_rounds WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          INSERT INTO public.results_stroke_rounds (id, edition_id, stage_id, entrant_id, round_key, score)
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.edition_id, source.stage_id, source.entrant_id, source.round_key, source.score
          FROM jsonb_populate_record(NULL::public.results_stroke_rounds, before_row) AS source
          RETURNING to_jsonb(results_stroke_rounds) INTO restored_row;
        ELSE
          UPDATE public.results_stroke_rounds AS round
          SET score = source.score
          FROM jsonb_populate_record(NULL::public.results_stroke_rounds, before_row) AS source
          WHERE round.id = row_id
          RETURNING to_jsonb(round) INTO restored_row;
        END IF;
      WHEN 'results_stage_entries' THEN
        IF before_row IS NULL THEN
          -- An added player: the entry goes, unless results were entered for it.
          IF EXISTS (
            SELECT 1 FROM public.results_stroke_rounds AS round
            WHERE round.stage_id = (after_row->>'stage_id')::bigint
              AND round.entrant_id = (after_row->>'entrant_id')::bigint
          ) THEN
            RAISE EXCEPTION 'This player has round scores. Clear them before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          DELETE FROM public.results_stage_entries WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_stage_entries AS entry
          SET withdrawn = source.withdrawn, typed_points = source.typed_points,
              typed_diff = source.typed_diff, typed_record = source.typed_record
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          WHERE entry.id = row_id
          RETURNING to_jsonb(entry) INTO restored_row;
        END IF;
      WHEN 'results_entrants' THEN
        -- Only an entrant created by an add is logged, so undo removes it.
        DELETE FROM public.results_entrants WHERE id = row_id;
        restored_row := NULL;
      WHEN 'results_editions' THEN
        UPDATE public.results_editions AS ed
        SET status = before_row->>'status',
            completed_at = (before_row->>'completed_at')::timestamp with time zone
        WHERE ed.id = row_id
        RETURNING to_jsonb(ed) INTO restored_row;
    END CASE;

    undo_changes := undo_changes || private.results_change(row_table, row_id, current_row, restored_row);
  END LOOP;

  undo_id := private.results_admin_log(
    'undo', edition, 'Undo: ' || target.summary,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, undo_changes, target.id
  );

  UPDATE private.results_admin_action_logs
  SET undone_at = clock_timestamp(), undone_by_action_id = undo_id
  WHERE id = target.id;

  RETURN jsonb_build_object('action_id', undo_id, 'undone_action_id', target.id);
EXCEPTION
  WHEN unique_violation OR foreign_key_violation THEN
    RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
      USING ERRCODE = '55000';
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants: authenticated may call; each function refuses a non-admin itself.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.results_admin_editions(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_edition(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_actions(bigint, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_match_result(bigint, bigint, text, integer, integer, text, text, text, text)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_match_games(bigint, bigint, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_stroke_rounds(bigint, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_entry_withdrawn(bigint, bigint, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_entry_standings(bigint, bigint, integer, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_add_stroke_player(bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_edition_status(bigint, bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_edition_complete(bigint, bigint, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_undo(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.results_admin_editions(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_edition(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_actions(bigint, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_match_result(bigint, bigint, text, integer, integer, text, text, text, text)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_match_games(bigint, bigint, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_stroke_rounds(bigint, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_entry_withdrawn(bigint, bigint, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_entry_standings(bigint, bigint, integer, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_add_stroke_player(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_edition_status(bigint, bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_edition_complete(bigint, bigint, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_undo(uuid) TO authenticated;
