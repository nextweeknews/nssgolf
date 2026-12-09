-- Super League playoffs: players placed by an admin, and a Division 1 final
-- and 3rd-place match filled by the semi-final results.
--
--   results_admin_set_match_player  puts a player of the season into one side
--                                   of a Super League playoff match, or
--                                   empties that side
--   private.results_link_superleague_playoff_finals
--                                   adds the final (the semi-final winners)
--                                   and the 3rd-place match (the losers) to a
--                                   playoff stage that has neither yet
--
-- Playoff names used to be typed into the results sheet, so every playoff
-- side names a player directly. From now on an admin places the semi-final
-- players and the Division 1/2 and 2/3 players in the Results Editor; the
-- final and 3rd-place sides are feeder links, so results_bracket_state fills
-- them once a semi-final is decided, and the winner of the final is the
-- champion on the Super League page.
--
-- Placing a player follows results_admin_set_match_team: only a side that is
-- not fed by an earlier match, a bye or a team can change; the match must
-- have no saved result; the player must be a player of the season's regular
-- stage who has not withdrawn; a player is named once among the stage's
-- sides; and a later match already scored keeps its pairing. The edit is
-- logged with the match row before and after, and undo puts the earlier
-- player back while the match is unchanged.
--
-- The seasons already in the database keep their typed playoff rows; only a
-- playoff stage with its two semi-finals and no final or 3rd-place match yet
-- (Season 7) gains the linked matches.
--
-- Compatible with the current site and editor: payloads are unchanged, the new
-- rows are ordinary bracket matches, and undo restores the player columns only
-- for rows whose players it changed.

ALTER TABLE private.results_admin_action_logs
  DROP CONSTRAINT results_admin_action_logs_action_type_check,
  ADD CONSTRAINT results_admin_action_logs_action_type_check
    CHECK (action_type IN (
      'match_result', 'match_games', 'stroke_rounds', 'entry_withdrawal', 'entry_standings',
      'stage_entry_added', 'edition_status', 'edition_completion', 'undo', 'entry_team',
      'player_alias', 'team_details', 'entry_captain', 'edition_added', 'stage_added',
      'team_added', 'team_removed', 'teams_imported', 'championship_winner',
      'stage_deleted', 'edition_deleted', 'match_team', 'match_player'
    ));

-- ---------------------------------------------------------------------------
-- The linked final and 3rd-place match
-- ---------------------------------------------------------------------------

-- Adds the final (winner of p1 v winner of p2) and the 3rd-place match (the
-- losers) straight after the semi-finals p1 and p2. Does nothing, and returns
-- 0, unless the stage is a Super League playoff stage with both semi-finals,
-- no feeder link yet, and free places for the two matches.
CREATE FUNCTION private.results_link_superleague_playoff_finals(p_stage_id bigint)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  stage public.results_stages%ROWTYPE;
  semi_one public.results_matches%ROWTYPE;
  semi_two public.results_matches%ROWTYPE;
BEGIN
  SELECT stage_row.* INTO stage
  FROM public.results_stages AS stage_row
  JOIN public.results_editions AS edition ON edition.id = stage_row.edition_id
  WHERE stage_row.id = p_stage_id AND stage_row.stage_key = 'playoffs' AND stage_row.format = 'bracket'
    AND edition.competition_key = 'superleague'
  FOR UPDATE OF stage_row;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  SELECT * INTO semi_one FROM public.results_matches WHERE stage_id = stage.id AND match_key = 'p1';
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT * INTO semi_two FROM public.results_matches WHERE stage_id = stage.id AND match_key = 'p2';
  IF NOT FOUND OR semi_two.sort_order <> semi_one.sort_order + 1 THEN RETURN 0; END IF;

  IF EXISTS (
    SELECT 1 FROM public.results_matches AS match
    WHERE match.stage_id = stage.id
      AND (match.a_from_match_id IS NOT NULL OR match.b_from_match_id IS NOT NULL
        OR match.match_key IN ('final', 'third-place')
        OR match.sort_order IN (semi_two.sort_order + 1, semi_two.sort_order + 2))
  ) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.results_matches (
    edition_id, stage_id, match_key, sort_order,
    a_from_match_id, a_from_outcome, b_from_match_id, b_from_outcome
  ) VALUES
    (stage.edition_id, stage.id, 'final', semi_two.sort_order + 1,
     semi_one.id, 'winner', semi_two.id, 'winner'),
    (stage.edition_id, stage.id, 'third-place', semi_two.sort_order + 2,
     semi_one.id, 'loser', semi_two.id, 'loser');
  RETURN 2;
END;
$$;
REVOKE ALL ON FUNCTION private.results_link_superleague_playoff_finals(bigint) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  playoff_stage record;
BEGIN
  FOR playoff_stage IN
    SELECT stage.id
    FROM public.results_stages AS stage
    JOIN public.results_editions AS edition ON edition.id = stage.edition_id
    WHERE edition.competition_key = 'superleague' AND stage.stage_key = 'playoffs'
    ORDER BY stage.id
  LOOP
    PERFORM private.results_link_superleague_playoff_finals(playoff_stage.id);
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Placing a player
-- ---------------------------------------------------------------------------

CREATE FUNCTION private.results_admin_set_match_player(
  p_match_id bigint,
  p_expected_version bigint,
  p_side text,
  p_entrant_id bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  before_match public.results_matches%ROWTYPE;
  after_match public.results_matches%ROWTYPE;
  match_edition_id bigint;
  current_player bigint;
  other_player bigint;
  player_name text;
  season_entry public.results_stage_entries%ROWTYPE;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_match_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Match and expected version are required.' USING ERRCODE = '22023';
  END IF;
  IF p_side IS NULL OR p_side NOT IN ('a', 'b') THEN
    RAISE EXCEPTION 'Side must be a or b.' USING ERRCODE = '22023';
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
  IF edition.competition_key <> 'superleague' OR stage.stage_key <> 'playoffs' OR stage.format <> 'bracket' THEN
    RAISE EXCEPTION 'Players are placed only in Super League playoff matches.' USING ERRCODE = '22023';
  END IF;

  -- A typed historical final legitimately repeats players from the semi-finals.
  -- Only brackets that advance winners through feeder links support placement.
  IF NOT EXISTS (
    SELECT 1 FROM public.results_matches AS final
    WHERE final.stage_id = stage.id AND final.match_key = 'final'
      AND final.a_from_match_id IS NOT NULL AND final.b_from_match_id IS NOT NULL
      AND final.a_from_outcome = 'winner' AND final.b_from_outcome = 'winner'
  ) THEN
    RAISE EXCEPTION 'Players are placed only in playoffs with a linked final.' USING ERRCODE = 'PT422';
  END IF;

  IF p_side = 'a' THEN
    current_player := before_match.a_entrant_id;
    other_player := before_match.b_entrant_id;
    IF num_nonnulls(before_match.a_team_id, before_match.a_from_match_id) > 0 OR before_match.a_is_bye THEN
      RAISE EXCEPTION 'This side is filled by an earlier match, not placed.' USING ERRCODE = 'PT422';
    END IF;
  ELSE
    current_player := before_match.b_entrant_id;
    other_player := before_match.a_entrant_id;
    IF num_nonnulls(before_match.b_team_id, before_match.b_from_match_id) > 0 OR before_match.b_is_bye THEN
      RAISE EXCEPTION 'This side is filled by an earlier match, not placed.' USING ERRCODE = 'PT422';
    END IF;
  END IF;

  IF current_player IS NOT DISTINCT FROM p_entrant_id THEN
    RAISE EXCEPTION 'There are no changes to save.' USING ERRCODE = 'PT422';
  END IF;
  IF before_match.outcome <> 'normal'
    OR num_nonnulls(before_match.score_a, before_match.score_b, before_match.score_a_text,
                    before_match.score_b_text, before_match.winner_override) > 0
    OR EXISTS (SELECT 1 FROM public.results_match_games AS game WHERE game.match_id = before_match.id)
  THEN
    RAISE EXCEPTION 'Clear this match''s saved result before changing its players.' USING ERRCODE = 'PT422';
  END IF;

  IF p_entrant_id IS NOT NULL THEN
    SELECT entrant.display_name INTO player_name FROM public.results_entrants AS entrant
    WHERE entrant.id = p_entrant_id AND entrant.edition_id = before_match.edition_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That player is not in %.', edition.label USING ERRCODE = '22023';
    END IF;
    SELECT entry.* INTO season_entry
    FROM public.results_stage_entries AS entry
    JOIN public.results_stages AS regular ON regular.id = entry.stage_id
    WHERE regular.edition_id = before_match.edition_id AND regular.stage_key = 'regular'
      AND entry.entrant_id = p_entrant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '% did not play the % regular season.', player_name, edition.label USING ERRCODE = 'PT422';
    END IF;
    IF season_entry.withdrawn THEN
      RAISE EXCEPTION '% withdrew from %.', player_name, edition.label USING ERRCODE = 'PT422';
    END IF;
    IF p_entrant_id = other_player OR EXISTS (
      SELECT 1 FROM public.results_matches AS other
      WHERE other.stage_id = before_match.stage_id AND other.id <> before_match.id
        AND p_entrant_id IN (other.a_entrant_id, other.b_entrant_id)
    ) THEN
      RAISE EXCEPTION '% already has a place in the %.', player_name, lower(stage.label) USING ERRCODE = 'PT422';
    END IF;
  END IF;

  IF p_side = 'a' THEN
    UPDATE public.results_matches SET a_entrant_id = p_entrant_id WHERE id = p_match_id RETURNING * INTO after_match;
  ELSE
    UPDATE public.results_matches SET b_entrant_id = p_entrant_id WHERE id = p_match_id RETURNING * INTO after_match;
  END IF;

  action_id := private.results_admin_log(
    'match_player', edition, private.results_match_summary(after_match),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_matches', after_match.id, to_jsonb(before_match), to_jsonb(after_match))
  );

  RETURN jsonb_build_object('action_id', action_id, 'match_id', after_match.id, 'row_version', after_match.row_version);
END;
$$;
REVOKE ALL ON FUNCTION private.results_admin_set_match_player(bigint, bigint, text, bigint) FROM PUBLIC, anon, authenticated, service_role;

-- The entry point, with the scored-pairing guard every bracket edit uses: a
-- semi-final player cannot change once the final or 3rd-place match it feeds
-- has a saved result.
CREATE FUNCTION public.results_admin_set_match_player(
  p_match_id bigint,
  p_expected_version bigint,
  p_side text,
  p_entrant_id bigint DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  edition bigint;
  before_pairings jsonb;
  saved jsonb;
BEGIN
  SELECT edition_id INTO edition FROM public.results_matches WHERE id = p_match_id;
  before_pairings := private.results_lock_bracket_pairings(edition, p_match_id);
  saved := private.results_admin_set_match_player(p_match_id, p_expected_version, p_side, p_entrant_id);
  PERFORM private.results_check_scored_bracket_pairings(edition, before_pairings);
  RETURN saved;
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_set_match_player(bigint, bigint, text, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_set_match_player(bigint, bigint, text, bigint) TO authenticated;

-- Undo takes the pairing guard for a player placement too.
CREATE OR REPLACE FUNCTION public.results_admin_undo(p_action_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  edition bigint;
  before_pairings jsonb;
  saved jsonb;
BEGIN
  SELECT edition_id INTO edition FROM private.results_admin_action_logs
  WHERE id = p_action_id AND action_type IN ('match_result','match_games','entry_withdrawal','match_team','match_player');
  before_pairings := private.results_lock_bracket_pairings(edition);
  saved := private.results_admin_undo(p_action_id);
  PERFORM private.results_check_scored_bracket_pairings(edition, before_pairings);
  RETURN saved;
END;
$$;

-- Undo restores a match's players as well as its teams and result. Every
-- logged match row holds them; for any edit but a placement they did not
-- change, so restoring them is a no-op. A player put back must not already
-- hold another place in the stage. The rest of the function is unchanged.
CREATE OR REPLACE FUNCTION private.results_admin_undo(p_action_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  actor record;
  target private.results_admin_action_logs%ROWTYPE;
  edition public.results_editions%ROWTYPE;
  change record;
  current_row jsonb;
  restored_row jsonb;
  moved_rows jsonb := '{}'::jsonb;
  moved public.results_stage_entries%ROWTYPE;
  undo_changes jsonb := '[]'::jsonb;
  undo_id uuid;
  row_table text;
  row_id bigint;
  alias_row jsonb;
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
  IF target.action_type = 'edition_added' THEN
    RAISE EXCEPTION 'Adding a season cannot be undone.' USING ERRCODE = '55000';
  END IF;

  -- Edition first, then the log row, in the same order as every edit.
  -- A deleted season is restored by undoing its deletion, so it is not edited first.
  IF target.action_type IN ('edition_status', 'edition_deleted') THEN
    SELECT * INTO edition FROM public.results_editions WHERE id = target.edition_id FOR UPDATE;
  ELSE
    edition := private.results_admin_edition_for_edit(target.edition_id);
  END IF;

  -- Mapping and roster edits also take the league lock after the edition and
  -- before entrant or alias rows. One lock covers multi-member roster edits.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(target.changes) AS item
             WHERE item->>'table' = 'player_league_aliases'
                OR (item->>'table' = 'results_entrants' AND item->'before'->>'discord_user_id' IS NOT NULL
                    AND item->'before'->>'discord_user_id' IS DISTINCT FROM item->'after'->>'discord_user_id')) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-pro-league-aliases', 0));
  END IF;

  SELECT * INTO target FROM private.results_admin_action_logs WHERE id = p_action_id FOR UPDATE;
  IF target.action_type = 'undo' OR target.undone_by_action_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM private.results_admin_action_logs AS prior_undo WHERE prior_undo.target_action_id = target.id
  ) THEN
    RAISE EXCEPTION 'This action cannot be undone.' USING ERRCODE = '55000';
  END IF;

  -- An import may exchange players between two full teams. Stage its outgoing
  -- players together before restoring their old slots and captain flags.
  IF target.action_type = 'teams_imported' THEN
    FOR moved IN
      SELECT entry.*
      FROM jsonb_array_elements(target.changes) AS changes(item)
      JOIN public.results_stage_entries AS entry ON entry.id = (item->>'id')::bigint
      WHERE item->>'table' = 'results_stage_entries'
        AND item->'after'->>'entrant_id' IS NOT NULL
        AND item->'after'->>'team_id' IS NOT NULL
        AND item->'before'->>'team_id' IS DISTINCT FROM item->'after'->>'team_id'
      ORDER BY entry.id FOR UPDATE OF entry
    LOOP
      moved_rows := moved_rows || jsonb_build_object(moved.id::text, to_jsonb(moved));
      UPDATE public.results_stage_entries SET team_id = NULL, is_captain = false WHERE id = moved.id;
    END LOOP;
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
      WHEN 'results_team_brands' THEN
        SELECT to_jsonb(brand) INTO current_row FROM public.results_team_brands AS brand WHERE brand.id = row_id FOR UPDATE;
      WHEN 'results_entrants' THEN
        SELECT to_jsonb(entrant) INTO current_row FROM public.results_entrants AS entrant WHERE entrant.id = row_id FOR UPDATE;
      WHEN 'results_editions' THEN
        SELECT to_jsonb(ed) INTO current_row FROM public.results_editions AS ed WHERE ed.id = row_id FOR UPDATE;
      WHEN 'results_stages' THEN
        SELECT to_jsonb(stage) INTO current_row FROM public.results_stages AS stage WHERE stage.id = row_id FOR UPDATE;
      WHEN 'results_teams' THEN
        SELECT to_jsonb(team) INTO current_row FROM public.results_teams AS team WHERE team.id = row_id FOR UPDATE;
      WHEN 'player_league_aliases' THEN
        -- An alias is keyed by its league and name, not an id.
        alias_row := COALESCE(after_row, before_row);
        SELECT to_jsonb(alias) INTO current_row FROM public.player_league_aliases AS alias
        WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key'
        FOR UPDATE;
      ELSE
        RAISE EXCEPTION 'Unsupported logged table %.', row_table USING ERRCODE = '55000';
    END CASE;
    IF NOT FOUND THEN
      current_row := NULL;
    END IF;

    IF row_table = 'results_stage_entries' AND moved_rows ? row_id::text THEN
      current_row := moved_rows->(row_id::text);
    END IF;
    IF NOT private.results_row_matches(current_row, after_row) THEN
      RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
        USING ERRCODE = '55000';
    END IF;

    CASE row_table
      WHEN 'results_matches' THEN
        -- A player may have withdrawn or left the regular season since the slot was emptied.
        -- Check only the player this undo puts back. The other side keeps its assignment.
        IF target.action_type = 'match_player' AND EXISTS (
          SELECT 1 FROM (VALUES ('a_entrant_id'), ('b_entrant_id')) AS slot(field)
          WHERE before_row->>slot.field IS NOT NULL
            AND (before_row->>slot.field) IS DISTINCT FROM (current_row->>slot.field)
            AND NOT EXISTS (
              SELECT 1 FROM public.results_stage_entries AS entry
              JOIN public.results_stages AS regular ON regular.id = entry.stage_id
              WHERE regular.edition_id = target.edition_id AND regular.stage_key = 'regular'
                AND entry.entrant_id = (before_row->>slot.field)::bigint AND NOT entry.withdrawn
            )
        ) THEN
          RAISE EXCEPTION 'The player to restore is no longer active in the regular season.'
            USING ERRCODE = '55000';
        END IF;
        UPDATE public.results_matches AS match
        SET score_a = source.score_a, score_b = source.score_b,
            score_a_text = source.score_a_text, score_b_text = source.score_b_text,
            outcome = source.outcome, forfeit_side = source.forfeit_side,
            winner_override = source.winner_override,
            a_team_id = CASE WHEN before_row ? 'a_team_id' THEN source.a_team_id ELSE match.a_team_id END,
            b_team_id = CASE WHEN before_row ? 'b_team_id' THEN source.b_team_id ELSE match.b_team_id END,
            a_entrant_id = CASE WHEN before_row ? 'a_entrant_id' THEN source.a_entrant_id ELSE match.a_entrant_id END,
            b_entrant_id = CASE WHEN before_row ? 'b_entrant_id' THEN source.b_entrant_id ELSE match.b_entrant_id END
        FROM jsonb_populate_record(NULL::public.results_matches, before_row) AS source
        WHERE match.id = row_id
        RETURNING to_jsonb(match) INTO restored_row;
        -- A team put back into a bracket slot must not already hold another.
        IF (restored_row->'a_team_id' IS DISTINCT FROM current_row->'a_team_id'
            OR restored_row->'b_team_id' IS DISTINCT FROM current_row->'b_team_id')
          AND EXISTS (
            SELECT 1
            FROM public.results_matches AS other
            JOIN public.results_stages AS bracket_stage ON bracket_stage.id = other.stage_id AND bracket_stage.format = 'bracket'
            WHERE other.stage_id = (restored_row->>'stage_id')::bigint AND other.id <> row_id
              AND (other.a_team_id IN ((restored_row->>'a_team_id')::bigint, (restored_row->>'b_team_id')::bigint)
                OR other.b_team_id IN ((restored_row->>'a_team_id')::bigint, (restored_row->>'b_team_id')::bigint))
          )
        THEN
          RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
            USING ERRCODE = '55000';
        END IF;
        -- Likewise a player put back into a Super League playoff place.
        IF (restored_row->'a_entrant_id' IS DISTINCT FROM current_row->'a_entrant_id'
            OR restored_row->'b_entrant_id' IS DISTINCT FROM current_row->'b_entrant_id')
          AND EXISTS (
            SELECT 1
            FROM public.results_matches AS other
            WHERE other.stage_id = (restored_row->>'stage_id')::bigint AND other.id <> row_id
              AND (other.a_entrant_id IN ((restored_row->>'a_entrant_id')::bigint, (restored_row->>'b_entrant_id')::bigint)
                OR other.b_entrant_id IN ((restored_row->>'a_entrant_id')::bigint, (restored_row->>'b_entrant_id')::bigint))
          )
        THEN
          RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
            USING ERRCODE = '55000';
        END IF;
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
          IF after_row->>'entrant_id' IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.results_stroke_rounds AS round
            WHERE round.stage_id = (after_row->>'stage_id')::bigint
              AND round.entrant_id = (after_row->>'entrant_id')::bigint
          ) THEN
            RAISE EXCEPTION 'This player has round scores. Clear them before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          -- An added team: it goes once no player is on it in the stage.
          IF after_row->>'entrant_id' IS NULL AND after_row->>'team_id' IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.results_stage_entries AS player
            WHERE player.stage_id = (after_row->>'stage_id')::bigint
              AND player.team_id = (after_row->>'team_id')::bigint
              AND player.entrant_id IS NOT NULL
          ) THEN
            RAISE EXCEPTION 'This team has players in the stage. Move them off the team before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          DELETE FROM public.results_stage_entries WHERE id = row_id;
          restored_row := NULL;
        ELSIF after_row IS NULL THEN
          -- A removed team: it returns to its rows, if no other entry took them.
          IF EXISTS (
            SELECT 1 FROM public.results_stage_entries AS other
            WHERE other.stage_id = (before_row->>'stage_id')::bigint
              AND other.slot = (before_row->>'slot')::integer
          ) THEN
            RAISE EXCEPTION 'These results changed after this action, so it cannot be undone safely.'
              USING ERRCODE = '55000';
          END IF;
          INSERT INTO public.results_stage_entries (
            id, edition_id, stage_id, entry_key, entrant_id, team_id, from_match_id, from_outcome,
            group_key, seed, slot, display_name, withdrawn, typed_points, typed_diff, typed_record,
            details, is_captain
          )
          OVERRIDING SYSTEM VALUE
          SELECT source.id, source.edition_id, source.stage_id, source.entry_key, source.entrant_id,
                 source.team_id, source.from_match_id, source.from_outcome, source.group_key, source.seed,
                 source.slot, source.display_name, source.withdrawn, source.typed_points, source.typed_diff,
                 source.typed_record, COALESCE(source.details, '{}'::jsonb), COALESCE(source.is_captain, false)
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          RETURNING to_jsonb(results_stage_entries) INTO restored_row;
        ELSE
          -- The row it had goes back with the team; the placement trigger
          -- finds another under the team if that row was taken since.
          UPDATE public.results_stage_entries AS entry
          SET withdrawn = source.withdrawn, typed_points = source.typed_points,
              typed_diff = source.typed_diff, typed_record = source.typed_record,
              team_id = source.team_id,
              slot = COALESCE(source.slot, entry.slot),
              -- Logged before captains existed: leave the flag as it is.
              is_captain = COALESCE(source.is_captain, entry.is_captain)
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          WHERE entry.id = row_id
          RETURNING to_jsonb(entry) INTO restored_row;
        END IF;
      WHEN 'results_team_brands' THEN
        IF before_row IS NULL THEN
          -- A brand the editor created: undo removes it.
          DELETE FROM public.results_team_brands WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_team_brands AS brand
          SET color_bg = source.color_bg, color_fg = source.color_fg, logo_path = source.logo_path
          FROM jsonb_populate_record(NULL::public.results_team_brands, before_row) AS source
          WHERE brand.id = row_id
          RETURNING to_jsonb(brand) INTO restored_row;
        END IF;
      WHEN 'results_entrants' THEN
        IF before_row IS NULL THEN
          -- An entrant created by an add: undo removes it.
          DELETE FROM public.results_entrants WHERE id = row_id;
          restored_row := NULL;
        ELSE
          -- A direct ID affects only this entrant in this edition. Preserve
          -- another player's new mapping and any newer alias for this name.
          IF edition.competition_key = 'proleague' AND before_row->>'discord_user_id' IS NOT NULL
            AND before_row->>'discord_user_id' IS DISTINCT FROM after_row->>'discord_user_id' THEN
            PERFORM private.results_check_pro_league_mapping(NULL, before_row->>'discord_user_id', row_id);
            IF EXISTS (
              SELECT 1 FROM public.player_league_aliases AS alias
              WHERE alias.league_key = 'shotgun_pro_league' AND alias.active
                AND alias.league_player_key = public.normalize_player_alias_key(before_row->>'display_name')
                AND alias.discord_user_id <> before_row->>'discord_user_id'
            ) THEN
              RAISE EXCEPTION 'This player now has a different Discord mapping.' USING ERRCODE = '55000';
            END IF;
          END IF;
          UPDATE public.results_entrants AS entrant
          SET discord_user_id = source.discord_user_id
          FROM jsonb_populate_record(NULL::public.results_entrants, before_row) AS source
          WHERE entrant.id = row_id
          RETURNING to_jsonb(entrant) INTO restored_row;
        END IF;
      WHEN 'results_editions' THEN
        -- Round scores can change without updating the edition version.
        -- Enforce the same dependency as a semifinal edit for each finalist
        -- that restoring the earlier settings would remove.
        IF target.action_type = 'championship_winner' AND EXISTS (
          SELECT 1
          FROM public.results_stages AS stage
          JOIN public.results_teams AS team ON team.edition_id = stage.edition_id
          WHERE stage.edition_id = row_id AND stage.stage_key = 'championship' AND stage.deleted_at IS NULL
            AND COALESCE(after_row #> '{settings,championship,finalists}', '[]'::jsonb) ? team.name
            AND NOT (COALESCE(before_row #> '{settings,championship,finalists}', '[]'::jsonb) ? team.name)
            AND (after_row #>> '{settings,championship,champion}' = team.name
                 OR private.results_team_played_final(stage.id, team.id))
        ) THEN
          RAISE EXCEPTION 'A finalist has played the final. Clear its final scores and champion before undoing this semifinal.' USING ERRCODE = '55000';
        END IF;
        UPDATE public.results_editions AS ed
        SET status = before_row->>'status',
            completed_at = (before_row->>'completed_at')::timestamp with time zone,
            -- Championship winners live in the settings.
            settings = COALESCE(before_row->'settings', ed.settings),
            -- A deleted season gets back its key, and shows again.
            edition_key = COALESCE(before_row->>'edition_key', ed.edition_key),
            deleted_at = CASE WHEN before_row ? 'deleted_at'
              THEN (before_row->>'deleted_at')::timestamp with time zone ELSE ed.deleted_at END
        WHERE ed.id = row_id
        RETURNING to_jsonb(ed) INTO restored_row;
      WHEN 'results_stages' THEN
        IF before_row IS NULL THEN
          -- An added stage: it goes while it holds no teams or players.
          IF EXISTS (SELECT 1 FROM public.results_stage_entries AS listed WHERE listed.stage_id = row_id) THEN
            RAISE EXCEPTION 'This stage has teams or players. Remove them before undoing the add.'
              USING ERRCODE = '55000';
          END IF;
          DELETE FROM public.results_stages WHERE id = row_id;
          restored_row := NULL;
        ELSE
          -- A deleted stage gets back its key and name, and a renumbered stage its number.
          UPDATE public.results_stages AS stage
          SET sort_order = (before_row->>'sort_order')::integer,
              stage_key = COALESCE(before_row->>'stage_key', stage.stage_key),
              label = COALESCE(before_row->>'label', stage.label),
              deleted_at = CASE WHEN before_row ? 'deleted_at'
                THEN (before_row->>'deleted_at')::timestamp with time zone ELSE stage.deleted_at END
          WHERE stage.id = row_id
          RETURNING to_jsonb(stage) INTO restored_row;
        END IF;
      WHEN 'results_teams' THEN
        IF before_row IS NULL THEN
          -- A team the editor created: it goes once nothing refers to it.
          DELETE FROM public.results_teams WHERE id = row_id;
          restored_row := NULL;
        ELSE
          UPDATE public.results_teams AS team
          SET name = before_row->>'name', sort_order = (before_row->>'sort_order')::integer
          WHERE team.id = row_id
          RETURNING to_jsonb(team) INTO restored_row;
        END IF;
      WHEN 'player_league_aliases' THEN
        IF before_row IS NULL THEN
          -- An alias the editor added: undo removes it.
          DELETE FROM public.player_league_aliases AS alias
          WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key';
          restored_row := NULL;
        ELSE
          IF (before_row->>'active')::boolean AND before_row->>'league_key' = 'shotgun_pro_league' THEN
            PERFORM private.results_check_pro_league_mapping(before_row->>'league_player_key', before_row->>'discord_user_id');
          END IF;
          UPDATE public.player_league_aliases AS alias
          SET guild_id = source.guild_id, discord_user_id = source.discord_user_id, active = source.active
          FROM jsonb_populate_record(NULL::public.player_league_aliases, before_row) AS source
          WHERE alias.league_key = source.league_key AND alias.league_player_key = source.league_player_key
          RETURNING to_jsonb(alias) INTO restored_row;
        END IF;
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
$function$;
