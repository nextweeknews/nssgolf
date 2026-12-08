-- Preserve the audited roster during full-team exchanges and expose published team branding on player profiles.
-- The confirmation uses the current import plan. The write reads teams only
-- from the stage the admin approved, even if a newer candidate appears.
CREATE FUNCTION private.results_team_roster_from_stage(p_stage_id bigint, p_source_stage_id bigint)
 RETURNS TABLE(source_stage_id bigint, team_key text, team_name text, team_slot integer, team_id bigint, team_listed boolean, name_key text, display_name text, discord_user_id text, is_captain boolean, player_slot integer, entrant_id bigint, entry_id bigint, current_team_id bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH target AS (
    SELECT stage.id, stage.edition_id, stage.sort_order, edition.competition_key, edition.ordinal,
           private.results_team_stage_kind(stage.id) AS kind
    FROM public.results_stages AS stage
    JOIN public.results_editions AS edition ON edition.id = stage.edition_id
    WHERE stage.id = p_stage_id
  ),
  source_team AS (
    SELECT p_source_stage_id AS stage_id, team.id, team.team_key, team.name, listed.slot
    FROM public.results_stage_entries AS listed
    JOIN public.results_teams AS team ON team.id = listed.team_id
    WHERE listed.stage_id = p_source_stage_id AND listed.entrant_id IS NULL AND listed.from_match_id IS NULL
  )
  SELECT
    source_team.stage_id,
    source_team.team_key,
    COALESCE(target_team.name, source_team.name),
    source_team.slot,
    target_team.id,
    target_entry.id IS NOT NULL,
    entrant.name_key,
    entrant.display_name,
    entrant.discord_user_id,
    player.is_captain,
    player.slot,
    target_entrant.id,
    target_player.id,
    target_player.team_id
  FROM target
  CROSS JOIN source_team
  LEFT JOIN public.results_teams AS target_team
    ON target_team.edition_id = target.edition_id AND target_team.team_key = source_team.team_key
  LEFT JOIN public.results_stage_entries AS target_entry
    ON target_entry.stage_id = target.id AND target_entry.team_id = target_team.id
   AND target_entry.entrant_id IS NULL AND target_entry.from_match_id IS NULL
  LEFT JOIN public.results_stage_entries AS player
    ON player.stage_id = source_team.stage_id AND player.team_id = source_team.id
   AND player.entrant_id IS NOT NULL
  LEFT JOIN public.results_entrants AS entrant ON entrant.id = player.entrant_id
  LEFT JOIN public.results_entrants AS target_entrant
    ON target_entrant.edition_id = target.edition_id AND target_entrant.name_key = entrant.name_key
  LEFT JOIN public.results_stage_entries AS target_player
    ON target_player.stage_id = target.id AND target_player.entrant_id = target_entrant.id
  WHERE target.kind = 'regular' OR target_entry.id IS NOT NULL
$function$;
REVOKE ALL ON FUNCTION private.results_team_roster_from_stage(bigint,bigint) FROM PUBLIC, anon, authenticated;

-- Each roster version covers its ordered entries and the players' versions.
-- Include team and player identity because those determine cross-season matches.
CREATE FUNCTION private.results_team_import_snapshot(p_stage_id bigint, p_source_id bigint)
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH destination AS (SELECT edition_id FROM public.results_stages WHERE id = p_stage_id),
  source_names AS (
    SELECT player.name_key, team.team_key
    FROM public.results_stage_entries AS entry
    JOIN public.results_teams AS team ON team.id = entry.team_id
    LEFT JOIN public.results_entrants AS player ON player.id = entry.entrant_id
    WHERE entry.stage_id = p_source_id
  )
  SELECT pg_catalog.md5(jsonb_build_array(p_stage_id, p_source_id,
    (SELECT jsonb_agg(jsonb_build_array(e.id, e.row_version, player.row_version, team.team_key, team.name)
                      ORDER BY e.stage_id, e.id)
     FROM public.results_stage_entries AS e
     LEFT JOIN public.results_entrants AS player ON player.id = e.entrant_id
     LEFT JOIN public.results_teams AS team ON team.id = e.team_id
     WHERE e.stage_id IN (p_stage_id, p_source_id)),
    (SELECT jsonb_agg(jsonb_build_array(player.id, player.row_version) ORDER BY player.id)
     FROM public.results_entrants AS player JOIN destination ON destination.edition_id = player.edition_id
     WHERE player.name_key IN (SELECT name_key FROM source_names)),
    (SELECT jsonb_agg(jsonb_build_array(team.id, team.team_key, team.name) ORDER BY team.id)
     FROM public.results_teams AS team JOIN destination ON destination.edition_id = team.edition_id
     WHERE team.team_key IN (SELECT team_key FROM source_names))
  )::text)
$$;
REVOKE ALL ON FUNCTION private.results_team_import_snapshot(bigint,bigint) FROM PUBLIC, anon, authenticated;

-- Only the versioned import may apply a confirmed plan.
DROP FUNCTION public.results_admin_import_stage_teams(bigint, bigint);
CREATE FUNCTION public.results_admin_import_stage_teams(p_stage_id bigint, p_source_stage_id bigint, p_expected_snapshot text)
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
  source_stage public.results_stages%ROWTYPE;
  source_edition public.results_editions%ROWTYPE;
  team public.results_teams%ROWTYPE;
  team_entry public.results_stage_entries%ROWTYPE;
  entrant public.results_entrants%ROWTYPE;
  entry public.results_stage_entries%ROWTYPE;
  plan record;
  block record;
  stage_kind text;
  planned_source bigint;
  team_changes jsonb := '[]'::jsonb;
  team_entry_changes jsonb := '[]'::jsonb;
  entrant_changes jsonb := '[]'::jsonb;
  player_changes jsonb := '[]'::jsonb;
  player_before jsonb := '{}'::jsonb;
  player_ids bigint[] := ARRAY[]::bigint[];
  player_id bigint;
  teams_added integer := 0;
  players_added integer := 0;
  players_moved integer := 0;
  captains_assigned integer := 0;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR p_source_stage_id IS NULL THEN
    RAISE EXCEPTION 'Stage and the stage to import from are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  stage_kind := private.results_team_stage_kind(p_stage_id);
  IF NOT FOUND OR stage_kind IS NULL THEN
    RAISE EXCEPTION 'Teams can be imported into Pro League season stages only.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  -- Roster matches can reuse a player or team from another stage in the
  -- same season. Keep those identities stable from confirmation to commit.
  PERFORM id FROM public.results_editions
    WHERE id IN (SELECT edition_id FROM public.results_stages WHERE id IN (p_stage_id, p_source_stage_id))
    ORDER BY id FOR UPDATE NOWAIT;
  -- Take stage locks in the same order for overlapping imports. Parent row
  -- locks also serialize inserts through the stage foreign key, while entry
  -- locks protect existing players and captains until the import finishes.
  FOR player_id IN SELECT id FROM public.results_stages WHERE id IN (p_stage_id, p_source_stage_id) ORDER BY id LOOP
    IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || player_id, 0)) THEN
      RAISE EXCEPTION 'A roster is being edited. Review the import again.' USING ERRCODE = 'PT409';
    END IF;
  END LOOP;
  PERFORM id FROM public.results_stages WHERE id IN (p_stage_id, p_source_stage_id) ORDER BY id FOR UPDATE NOWAIT;
  -- Other editors can lock entries in a different order (for example, a new
  -- captain and then their predecessor). A busy row invalidates this attempt.
  PERFORM id FROM public.results_stage_entries WHERE stage_id IN (p_stage_id, p_source_stage_id) ORDER BY stage_id, id FOR UPDATE NOWAIT;

  SELECT listed.source_stage_id INTO planned_source FROM private.results_team_import_plan(stage.id) AS listed LIMIT 1;
  IF planned_source IS NULL THEN
    RAISE EXCEPTION '%', CASE WHEN stage_kind = 'championship'
      THEN 'Create the championship teams before importing their players.'
      ELSE 'There is no earlier stage with teams to import from.' END
      USING ERRCODE = '55000';
  END IF;
  IF private.results_team_import_snapshot(p_stage_id, planned_source) IS DISTINCT FROM p_expected_snapshot
    OR p_expected_snapshot IS NULL THEN
    RAISE EXCEPTION 'The roster preview changed. Review the import again.' USING ERRCODE = 'PT409';
  END IF;
  IF planned_source <> p_source_stage_id THEN
    RAISE EXCEPTION 'The stage to import from changed. Reload before importing.' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO source_stage FROM public.results_stages WHERE id = planned_source;
  SELECT * INTO source_edition FROM public.results_editions WHERE id = source_stage.edition_id;

  -- Teams first, in the order the source lists them.
  FOR plan IN
    SELECT DISTINCT listed.team_key, listed.team_name, listed.team_slot, listed.team_id, listed.team_listed
    FROM private.results_team_roster_from_stage(stage.id, planned_source) AS listed
    ORDER BY listed.team_slot
  LOOP
    IF plan.team_listed THEN
      CONTINUE;
    END IF;
    IF plan.team_id IS NULL THEN
      INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
      VALUES (
        stage.edition_id, plan.team_key, plan.team_name,
        (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_teams AS other
         WHERE other.edition_id = stage.edition_id)
      )
      RETURNING * INTO team;
      team_changes := team_changes || private.results_change('results_teams', team.id, NULL, to_jsonb(team));
    ELSE
      SELECT * INTO team FROM public.results_teams WHERE id = plan.team_id;
    END IF;

    SELECT * INTO block FROM private.results_free_team_block(stage.id, stage_kind);
    IF block.slot IS NULL THEN
      RAISE EXCEPTION '% has no room for %.', stage.label, team.name USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, team_id, slot, seed)
    VALUES (stage.edition_id, stage.id, 'team:' || team.team_key, team.id, block.slot, block.seed)
    RETURNING * INTO team_entry;
    team_entry_changes := team_entry_changes
      || private.results_change('results_stage_entries', team_entry.id, NULL, to_jsonb(team_entry));
    teams_added := teams_added + 1;
  END LOOP;

  -- Free all outgoing slots before placing anyone in a destination block.
  -- Log each original row once so that a full-team exchange can also be undone.
  FOR entry IN
    SELECT current_entry.*
    FROM private.results_team_roster_from_stage(stage.id, planned_source) AS listed
    JOIN public.results_stage_entries AS current_entry ON current_entry.id = listed.entry_id
    WHERE current_entry.team_id IS NOT NULL AND current_entry.team_id IS DISTINCT FROM listed.team_id
    ORDER BY current_entry.id FOR UPDATE OF current_entry
  LOOP
    player_before := player_before || jsonb_build_object(entry.id::text, to_jsonb(entry));
    UPDATE public.results_stage_entries SET team_id = NULL, is_captain = false WHERE id = entry.id;
  END LOOP;

  -- Then each team's players: added to the stage, or moved onto the team.
  FOR plan IN
    SELECT * FROM private.results_team_roster_from_stage(stage.id, planned_source) AS listed
    WHERE listed.name_key IS NOT NULL
    ORDER BY listed.team_slot, listed.player_slot
  LOOP
    IF plan.entry_id IS NOT NULL AND plan.current_team_id IS NOT DISTINCT FROM plan.team_id THEN
      CONTINUE;
    END IF;

    IF plan.entry_id IS NULL THEN
      IF plan.entrant_id IS NULL THEN
        INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, sort_order)
        VALUES (
          stage.edition_id, plan.name_key, plan.display_name, plan.discord_user_id,
          (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_entrants AS other
           WHERE other.edition_id = stage.edition_id)
        )
        RETURNING * INTO entrant;
        entrant_changes := entrant_changes
          || private.results_change('results_entrants', entrant.id, NULL, to_jsonb(entrant));
      ELSE
        SELECT * INTO entrant FROM public.results_entrants WHERE id = plan.entrant_id;
      END IF;
      INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id)
      VALUES (stage.edition_id, stage.id, 'entrant:' || entrant.name_key, entrant.id, plan.team_id)
      RETURNING * INTO entry;
      player_before := player_before || jsonb_build_object(entry.id::text, NULL);
      players_added := players_added + 1;
    ELSE
      SELECT * INTO entry FROM public.results_stage_entries WHERE id = plan.entry_id FOR UPDATE;
      IF NOT player_before ? entry.id::text THEN
        player_before := player_before || jsonb_build_object(entry.id::text, to_jsonb(entry));
      END IF;
      UPDATE public.results_stage_entries SET team_id = plan.team_id, is_captain = false
      WHERE id = entry.id;
      players_moved := players_moved + 1;
    END IF;
    player_ids := array_append(player_ids, entry.id);
  END LOOP;

  -- A team without a captain here takes the captain it had in the source.
  FOR plan IN
    SELECT * FROM private.results_team_roster_from_stage(stage.id, planned_source) AS listed
    WHERE listed.is_captain AND listed.entry_id IS NOT NULL
      AND listed.current_team_id = listed.team_id
      AND NOT EXISTS (
        SELECT 1 FROM public.results_stage_entries AS captain
        WHERE captain.stage_id = stage.id AND captain.team_id = listed.team_id AND captain.is_captain
      )
  LOOP
    SELECT * INTO entry FROM public.results_stage_entries WHERE id = plan.entry_id FOR UPDATE;
    IF NOT player_before ? entry.id::text THEN
      player_before := player_before || jsonb_build_object(entry.id::text, to_jsonb(entry));
      player_ids := array_append(player_ids, entry.id);
    END IF;
    UPDATE public.results_stage_entries SET is_captain = true WHERE id = entry.id;
    captains_assigned := captains_assigned + 1;
  END LOOP;

  FOREACH player_id IN ARRAY player_ids LOOP
    SELECT * INTO entry FROM public.results_stage_entries WHERE id = player_id;
    player_changes := player_changes || private.results_change(
      'results_stage_entries', player_id,
      CASE WHEN jsonb_typeof(player_before->(player_id::text)) = 'object' THEN player_before->(player_id::text) END,
      to_jsonb(entry)
    );
  END LOOP;

  IF teams_added = 0 AND jsonb_array_length(player_changes) = 0 THEN
    RAISE EXCEPTION 'Every team and player from % % is already in %.',
      source_edition.label, source_stage.label, stage.label USING ERRCODE = '55000';
  END IF;

  -- Logged in creation order, so undo removes players before their teams.
  action_id := private.results_admin_log(
    'teams_imported', edition,
    format('%s · imported from %s %s: %s',
      stage.label, source_edition.label, source_stage.label,
      array_to_string(ARRAY[
        CASE WHEN teams_added + players_added > 0 THEN array_to_string(ARRAY[
          CASE teams_added WHEN 0 THEN NULL WHEN 1 THEN '1 team' ELSE teams_added || ' teams' END,
          CASE players_added WHEN 0 THEN NULL WHEN 1 THEN '1 player' ELSE players_added || ' players' END
        ], ' and ') || ' added' END,
        CASE players_moved WHEN 0 THEN NULL WHEN 1 THEN '1 player moved onto a team'
          ELSE players_moved || ' players moved onto their teams' END,
        CASE captains_assigned WHEN 0 THEN NULL WHEN 1 THEN '1 captain assigned' ELSE captains_assigned || ' captains assigned' END
      ], ', ')),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    team_changes || team_entry_changes || entrant_changes || player_changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'teams_added', teams_added,
    'players_added', players_added, 'players_moved', players_moved, 'captains_assigned', captains_assigned
  );
EXCEPTION
  WHEN lock_not_available OR unique_violation THEN
    RAISE EXCEPTION 'This stage changed while importing. Reload and try again.' USING ERRCODE = 'PT409';
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_import_stage_teams(bigint,bigint,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_import_stage_teams(bigint,bigint,text) TO authenticated;

-- An active name resolves every entrant with that name and no explicit ID.
-- Check the projected identities before mapping, roster creation, or undo.
CREATE FUNCTION private.results_check_pro_league_mapping(p_alias_key text, p_discord_user_id text, p_entrant_id bigint DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  conflicting_player text;
  conflicting_season text;
BEGIN
  SELECT other.display_name, edition.label INTO conflicting_player, conflicting_season
  FROM public.results_editions AS edition
  JOIN public.results_entrants AS affected ON affected.edition_id = edition.id
  JOIN public.results_entrants AS other ON other.edition_id = edition.id AND other.id <> affected.id
  LEFT JOIN public.player_league_aliases AS alias
    ON alias.league_key = 'shotgun_pro_league' AND alias.active
    AND alias.league_player_key = public.normalize_player_alias_key(other.display_name)
  WHERE edition.competition_key = 'proleague'
    AND ((p_entrant_id IS NOT NULL AND affected.id = p_entrant_id)
      OR (p_entrant_id IS NULL AND affected.discord_user_id IS NULL
          AND public.normalize_player_alias_key(affected.display_name) = p_alias_key))
    AND (COALESCE(other.discord_user_id, alias.discord_user_id) = p_discord_user_id
      OR (p_entrant_id IS NULL AND other.discord_user_id IS NULL AND public.normalize_player_alias_key(other.display_name) = p_alias_key))
  ORDER BY edition.id, other.id LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'This mapping would also assign % to the same Discord member in %.', conflicting_player, conflicting_season USING ERRCODE = '55000';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.results_check_pro_league_mapping(text, text, bigint) FROM PUBLIC, anon, authenticated;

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

CREATE OR REPLACE FUNCTION private.published_player_results(p_discord_user_id text, p_proleague_names text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  discord_id text := NULLIF(btrim(p_discord_user_id), '');
  name_keys text[];
  ed record;
  player_team_ids bigint[];
  team_ids bigint[];
  entrant_ids bigint[];
  match_ids bigint[];
  stroke_stage_ids bigint[];
  phase_stage_ids bigint[];
  states jsonb;
  result jsonb := '[]'::jsonb;
BEGIN
  IF discord_id IS NOT NULL AND discord_id !~ '^[0-9]{5,25}$' THEN
    RAISE EXCEPTION 'A Discord user ID is 5 to 25 digits.' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_proleague_names) > 20
    OR EXISTS (SELECT 1 FROM unnest(p_proleague_names) AS name WHERE length(name) > 100) THEN
    RAISE EXCEPTION 'At most 20 Pro League names of up to 100 characters.' USING ERRCODE = '22023';
  END IF;

  -- The profile's own name rule: lower case, letters and digits only.
  name_keys := ARRAY(
    SELECT DISTINCT regexp_replace(lower(name), '[^a-z0-9]+', '', 'g')
    FROM unnest(COALESCE(p_proleague_names, '{}'::text[])) AS name
  );
  name_keys := array_remove(name_keys, '');
  IF discord_id IS NULL AND cardinality(name_keys) = 0 THEN
    RETURN result;
  END IF;

  FOR ed IN
    SELECT edition.*, competition.sort_order AS competition_order,
      array_agg(entrant.id ORDER BY entrant.id) AS player_ids
    FROM public.results_entrants AS entrant
    JOIN public.results_editions AS edition
      ON edition.id = entrant.edition_id AND edition.status = 'published' AND edition.deleted_at IS NULL
    JOIN public.results_competitions AS competition
      ON competition.competition_key = edition.competition_key
    WHERE entrant.discord_user_id = discord_id
      OR (cardinality(name_keys) > 0 AND edition.competition_key = 'proleague'
        AND entrant.discord_user_id IS NULL
        AND (regexp_replace(lower(entrant.display_name), '[^a-z0-9]+', '', 'g') = ANY (name_keys)
          OR EXISTS (
            SELECT 1 FROM public.results_stage_entries AS spelling
            WHERE spelling.entrant_id = entrant.id
              AND regexp_replace(lower(spelling.display_name), '[^a-z0-9]+', '', 'g') = ANY (name_keys))))
    GROUP BY edition.id, competition.sort_order
    ORDER BY competition.sort_order, edition.competition_key, edition.ordinal, edition.edition_key
  LOOP
    -- The player's teams: the edition team on the entrant (World Cup) and the
    -- team of each stage entry (Pro League rosters change between stages).
    player_team_ids := ARRAY(
      SELECT entrant.team_id FROM public.results_entrants AS entrant
      WHERE entrant.id = ANY (ed.player_ids) AND entrant.team_id IS NOT NULL
      UNION
      SELECT entry.team_id FROM public.results_stage_entries AS entry
      WHERE entry.edition_id = ed.id AND entry.entrant_id = ANY (ed.player_ids) AND entry.team_id IS NOT NULL
    );

    -- Bracket sides are resolved through feeder links, so a player's later
    -- matches are found in the resolved state, not in the match rows.
    states := '[]'::jsonb;
    match_ids := '{}';
    IF EXISTS (SELECT 1 FROM public.results_matches AS match WHERE match.edition_id = ed.id) THEN
      SELECT COALESCE(jsonb_agg(to_jsonb(row_data) ORDER BY row_data.stage_id, row_data.sort_order, row_data.match_id), '[]'::jsonb),
        COALESCE(array_agg(row_data.match_id), '{}')
      INTO states, match_ids
      FROM (
        SELECT r.match_id, r.stage_id, r.match_key, r.sort_order, r.a_entrant_id, r.a_team_id, r.a_is_bye, r.a_pending_match_id, r.a_pending_outcome, r.b_entrant_id, r.b_team_id, r.b_is_bye, r.b_pending_match_id, r.b_pending_outcome, r.status, r.winner_side, r.winner_entrant_id, r.winner_team_id, r.winner_is_bye, r.loser_entrant_id, r.loser_team_id, r.loser_is_bye, r.display_number
        FROM public.results_bracket_state(ed.id) AS r
        WHERE r.a_entrant_id = ANY (ed.player_ids) OR r.b_entrant_id = ANY (ed.player_ids)
          OR r.a_team_id = ANY (player_team_ids) OR r.b_team_id = ANY (player_team_ids)
      ) AS row_data;
    END IF;

    -- Opponents and team-mates are named on the profile.
    entrant_ids := ARRAY(
      SELECT unnest(ed.player_ids)
      UNION
      SELECT side.id FROM jsonb_array_elements(states) AS state,
        LATERAL (VALUES ((state->>'a_entrant_id')::bigint), ((state->>'b_entrant_id')::bigint)) AS side(id)
      WHERE side.id IS NOT NULL
      UNION
      SELECT entrant.id FROM public.results_entrants AS entrant
      WHERE entrant.edition_id = ed.id AND entrant.team_id = ANY (player_team_ids)
    );
    team_ids := ARRAY(
      SELECT unnest(player_team_ids)
      UNION
      SELECT side.id FROM jsonb_array_elements(states) AS state,
        LATERAL (VALUES ((state->>'a_team_id')::bigint), ((state->>'b_team_id')::bigint)) AS side(id)
      WHERE side.id IS NOT NULL
    );
    stroke_stage_ids := ARRAY(
      SELECT DISTINCT entry.stage_id FROM public.results_stage_entries AS entry
      JOIN public.results_stages AS stage ON stage.id = entry.stage_id AND stage.format = 'stroke' AND stage.deleted_at IS NULL
      WHERE entry.edition_id = ed.id AND entry.entrant_id = ANY (ed.player_ids)
    );
    -- A stage with no overall total (the Pro League Championship) is scored
    -- by phase, so its phase totals are its result. Other stages' weekly and
    -- level totals are not part of a player's history.
    phase_stage_ids := ARRAY(
      SELECT stage.id FROM public.results_stages AS stage
      WHERE stage.id = ANY (stroke_stage_ids) AND stage.rules->>'total_scoring' = 'none'
    );

    result := result || jsonb_build_array(jsonb_build_object(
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
      'player_entrant_ids', to_jsonb(ed.player_ids),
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
          WHERE r.edition_id = ed.id AND r.deleted_at IS NULL
          ORDER BY r.sort_order, r.id
        ) row_data
      ),
      'teams', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.team_key, r.name, r.sort_order, brand.color_bg, brand.color_fg, brand.logo_path
          FROM public.results_teams r
          LEFT JOIN public.results_team_brands brand
            ON brand.competition_key = ed.competition_key AND brand.team_name = r.name
          WHERE r.edition_id = ed.id AND r.id = ANY (team_ids)
          ORDER BY r.sort_order, r.id
        ) row_data
      ),
      'entrants', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.name_key, r.display_name, r.discord_user_id, r.team_id, r.seed, r.sort_order
          FROM public.results_entrants r
          WHERE r.edition_id = ed.id AND r.id = ANY (entrant_ids)
          ORDER BY r.sort_order, r.id
        ) row_data
      ),
      -- The player's own entries, their teams' entries (team totals, group
      -- standings) and each opponent's entry in the stage of a match shown.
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
          WHERE r.edition_id = ed.id AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL) AND (
            r.entrant_id = ANY (ed.player_ids)
            OR (r.entrant_id IS NULL AND r.team_id = ANY (player_team_ids))
            OR (r.entrant_id = ANY (entrant_ids) AND r.stage_id IN (
              SELECT (state->>'stage_id')::bigint FROM jsonb_array_elements(states) AS state)))
          ORDER BY r.stage_id, r.slot NULLS LAST, r.id
        ) row_data
      ),
      'matches', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.id, r.stage_id, r.match_key, r.sort_order, r.match_number, r.round_code, r.group_key, r.week, r.a_entrant_id, r.a_team_id, r.a_from_match_id, r.a_from_outcome, r.a_is_bye, r.b_entrant_id, r.b_team_id, r.b_from_match_id, r.b_from_outcome, r.b_is_bye, r.score_a, r.score_b, r.score_a_text, r.score_b_text, r.outcome, r.forfeit_side, r.winner_override,
            jsonb_strip_nulls(jsonb_build_object('a_seed',r.details->'a_seed','b_seed',r.details->'b_seed',
              'a_label',r.details->>'a_label','b_label',r.details->>'b_label')) AS details
          FROM public.results_matches r
          WHERE r.edition_id = ed.id AND r.id = ANY (match_ids)
          ORDER BY r.stage_id, r.sort_order, r.id
        ) row_data
      ),
      'match_games', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.match_id, r.kind, r.game_number, r.score_a, r.score_b, r.score_a_text, r.score_b_text
          FROM public.results_match_games r
          WHERE r.match_id = ANY (match_ids)
          ORDER BY r.match_id, r.kind, r.game_number
        ) row_data
      ),
      'match_game_results', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.match_id, r.stage_id, r.match_key, r.is_pending, r.is_void, r.games_won_a, r.games_won_b, r.diff_a, r.diff_b, r.result_a, r.result_b
          FROM public.results_match_game_results r
          WHERE r.match_id = ANY (match_ids)
          ORDER BY r.stage_id, r.sort_order, r.match_id
        ) row_data
      ),
      'bracket_state', states,
      'stage_rounds', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_id, r.round_key, r.round_group, r.round_order, r.label
          FROM public.results_stage_rounds r
          WHERE r.stage_id = ANY (stroke_stage_ids)
          ORDER BY r.stage_id, r.round_order
        ) row_data
      ),
      'stroke_rounds', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_id, r.entrant_id, r.round_key, r.score
          FROM public.results_stroke_rounds r
          WHERE r.edition_id = ed.id AND r.entrant_id = ANY (ed.player_ids) AND r.stage_id NOT IN (SELECT gone.id FROM public.results_stages AS gone WHERE gone.edition_id = ed.id AND gone.deleted_at IS NOT NULL)
          ORDER BY r.stage_id, r.entrant_id, r.round_key
        ) row_data
      ),
      -- The calculation views rank within a stage, so they are filtered by
      -- stage first: only the player's stroke stages are calculated.
      'stroke_player_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.rounds_played, r.counting_scores, r.total, r.total_rank, r.list_position, r.team_total
          FROM public.results_stroke_player_totals r
          WHERE r.stage_id = ANY (stroke_stage_ids) AND r.entrant_id = ANY (ed.player_ids)
          ORDER BY r.stage_id, r.list_position
        ) row_data
      ),
      'stroke_player_group_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.team_id, r.slot, r.round_group, r.group_order, r.rounds_played, r.group_total, r.group_rank, r.list_position
          FROM public.results_stroke_player_group_totals r
          WHERE r.stage_id = ANY (phase_stage_ids) AND r.entrant_id = ANY (ed.player_ids)
          ORDER BY r.stage_id, r.group_order, r.list_position
        ) row_data
      ),
      -- The same rows as results_stroke_team_totals. That view recalculates
      -- the stage's player totals once per team; here they are calculated
      -- once per stage and summed by team, with the view's rules for the
      -- total, rank and list position. The database test compares the two.
      'stroke_team_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.players, r.counted_rounds, r.total, r.total_rank, r.list_position
          FROM (
            SELECT totals.*,
              CASE
                WHEN totals.total IS NOT NULL
                  THEN rank() OVER (PARTITION BY totals.stage_id, (totals.total IS NULL) ORDER BY totals.total)::integer
              END AS total_rank,
              row_number() OVER (
                PARTITION BY totals.stage_id
                ORDER BY totals.total NULLS LAST, totals.slot NULLS LAST, totals.stage_entry_id
              )::integer AS list_position
            FROM (
              SELECT team_entry.id AS stage_entry_id, team_entry.stage_id, team_entry.team_id, team_entry.slot,
                count(player.stage_entry_id)::integer AS players,
                COALESCE(sum(cardinality(player.counting_scores)), 0)::integer AS counted_rounds,
                CASE
                  WHEN COALESCE(stage.rules->>'total_scoring', 'counting') = 'none' THEN NULL
                  ELSE COALESCE(sum(player.team_total), 0)::integer
                END AS total
              FROM public.results_stage_entries AS team_entry
              JOIN public.results_stages AS stage ON stage.id = team_entry.stage_id
              LEFT JOIN public.results_stroke_player_totals AS player
                ON player.stage_id = team_entry.stage_id AND player.team_id = team_entry.team_id
                AND player.stage_id = ANY (stroke_stage_ids)
              WHERE team_entry.stage_id = ANY (stroke_stage_ids)
                AND stage.format = 'stroke'
                AND team_entry.entrant_id IS NULL
                AND team_entry.from_match_id IS NULL
                AND team_entry.team_id IS NOT NULL
              GROUP BY team_entry.id, stage.rules
            ) AS totals
          ) AS r
          WHERE r.team_id = ANY (player_team_ids)
          ORDER BY r.stage_id, r.list_position
        ) row_data
      ),
      'stroke_team_group_totals', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.team_id, r.slot, r.round_group, r.group_order, r.group_total
          FROM public.results_stroke_team_group_totals r
          WHERE r.stage_id = ANY (phase_stage_ids) AND r.team_id = ANY (player_team_ids)
          ORDER BY r.stage_id, r.group_order, r.stage_entry_id
        ) row_data
      ),
      'round_robin_standings', ARRAY(
        SELECT to_jsonb(row_data) FROM (
          SELECT r.stage_entry_id, r.stage_id, r.entrant_id, r.group_key, r.slot, r.withdrawn, r.matches_played, r.match_wins, r.match_losses, r.games_won, r.games_lost, r.diff
          FROM public.results_round_robin_standings r
          WHERE r.edition_id = ed.id AND r.entrant_id = ANY (ed.player_ids)
          ORDER BY r.stage_id, r.slot, r.stage_entry_id
        ) row_data
      )
    ));
  END LOOP;

  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.results_admin_remove_stage_team(
  p_stage_id bigint,
  p_team_id bigint,
  p_expected_version bigint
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
  team public.results_teams%ROWTYPE;
  team_entry public.results_stage_entries%ROWTYPE;
  player public.results_stage_entries%ROWTYPE;
  moved public.results_stage_entries%ROWTYPE;
  moved_count integer := 0;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR p_team_id IS NULL THEN
    RAISE EXCEPTION 'Stage and team are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.format <> 'stroke' THEN
    RAISE EXCEPTION 'Unknown stroke stage.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  SELECT * INTO team_entry FROM public.results_stage_entries AS listed
  WHERE listed.stage_id = stage.id AND listed.team_id = p_team_id
    AND listed.entrant_id IS NULL AND listed.from_match_id IS NULL
  FOR UPDATE;
  IF NOT FOUND OR team_entry.row_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'This team changed since it was loaded. Reload before removing it.' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO team FROM public.results_teams WHERE id = p_team_id;
  IF stage.stage_key = 'championship' AND (
    edition.settings->'championship'->>'champion' = team.name
    OR (edition.settings->'championship'->'finalists') ? team.name
  ) THEN
    RAISE EXCEPTION 'Clear the championship wins for % before removing this team.', team.name USING ERRCODE = '55000';
  END IF;

  FOR player IN
    SELECT * FROM public.results_stage_entries AS listed
    WHERE listed.stage_id = stage.id AND listed.team_id = p_team_id AND listed.entrant_id IS NOT NULL
    ORDER BY listed.slot NULLS LAST, listed.id
    FOR UPDATE
  LOOP
    UPDATE public.results_stage_entries SET team_id = NULL, is_captain = false
    WHERE id = player.id
    RETURNING * INTO moved;
    changes := changes || private.results_change('results_stage_entries', moved.id, to_jsonb(player), to_jsonb(moved));
    moved_count := moved_count + 1;
  END LOOP;

  DELETE FROM public.results_stage_entries WHERE id = team_entry.id;
  changes := changes || private.results_change('results_stage_entries', team_entry.id, to_jsonb(team_entry), NULL);

  action_id := private.results_admin_log(
    'team_removed', edition,
    stage.label || ' · ' || team.name || ' removed' || CASE moved_count
      WHEN 0 THEN ''
      WHEN 1 THEN '; 1 player is now a solo player'
      ELSE '; ' || moved_count || ' players are now solo players'
    END,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'players_moved', moved_count);
END;
$$;

CREATE OR REPLACE FUNCTION public.results_admin_delete_stage(p_stage_id bigint, p_confirmation text)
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
  later public.results_stages%ROWTYPE;
  saved public.results_stages%ROWTYPE;
  updated_edition public.results_editions%ROWTYPE;
  stage_number integer;
  later_number integer;
  renamed text[] := ARRAY[]::text[];
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL THEN
    RAISE EXCEPTION 'Stage is required.' USING ERRCODE = '22023';
  END IF;
  IF p_confirmation IS DISTINCT FROM 'DELETE' THEN
    RAISE EXCEPTION 'Type DELETE to delete the stage.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Unknown stage.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  IF edition.competition_key <> 'proleague' OR edition.edition_key !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'Stages are deleted from Pro League seasons only.' USING ERRCODE = '22023';
  END IF;
  -- The same lock as Add stage, so numbers never cross.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-stage:' || edition.id, 0));

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id FOR UPDATE;
  IF (SELECT count(*) FROM public.results_stages AS other
      WHERE other.edition_id = edition.id AND other.deleted_at IS NULL) < 2 THEN
    RAISE EXCEPTION '% has one stage. Delete the season instead.', edition.label USING ERRCODE = '55000';
  END IF;

  UPDATE public.results_stages
  SET stage_key = 'deleted-' || stage.id, deleted_at = statement_timestamp()
  WHERE id = stage.id
  RETURNING * INTO saved;
  changes := changes || private.results_change('results_stages', saved.id, to_jsonb(stage), to_jsonb(saved));

  -- A replacement championship starts without finalists or a champion. Other
  -- edition settings, including stage qualifications, stay with the season.
  IF stage.stage_key = 'championship' AND (edition.settings->'championship') ?| ARRAY['champion','finalists'] THEN
    UPDATE public.results_editions SET settings = settings #- '{championship,champion}' #- '{championship,finalists}'
    WHERE id = edition.id RETURNING * INTO updated_edition;
    changes := changes || private.results_change('results_editions', edition.id, to_jsonb(edition), to_jsonb(updated_edition));
  END IF;

  stage_number := substring(stage.stage_key FROM '^stage-([0-9]+)$')::integer;
  IF stage_number IS NOT NULL THEN
    FOR later IN
      SELECT * FROM public.results_stages AS other
      WHERE other.edition_id = edition.id AND other.deleted_at IS NULL
        AND other.stage_key ~ '^stage-[0-9]+$'
        AND substring(other.stage_key FROM '^stage-([0-9]+)$')::integer > stage_number
      ORDER BY substring(other.stage_key FROM '^stage-([0-9]+)$')::integer
      FOR UPDATE
    LOOP
      later_number := substring(later.stage_key FROM '^stage-([0-9]+)$')::integer;
      UPDATE public.results_stages
      SET stage_key = 'stage-' || (later_number - 1),
          label = CASE WHEN later.label = 'Stage ' || later_number THEN 'Stage ' || (later_number - 1) ELSE later.label END
      WHERE id = later.id
      RETURNING * INTO saved;
      changes := changes || private.results_change('results_stages', saved.id, to_jsonb(later), to_jsonb(saved));
      renamed := array_append(renamed, later.label || ' is now ' || saved.label);
    END LOOP;
  END IF;

  action_id := private.results_admin_log(
    'stage_deleted', edition,
    edition.label || ' · ' || stage.label || ' deleted'
      || CASE WHEN cardinality(renamed) > 0 THEN '; ' || array_to_string(renamed, ', ') ELSE '' END,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );
  RETURN jsonb_build_object('action_id', action_id, 'stage_id', stage.id, 'renumbered', cardinality(renamed));
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Another admin changed this season at the same moment. Reload to see it.' USING ERRCODE = 'PT409';
END;
$$;

-- The staged format begins with Season 6. A published numbered stage can be
-- selected as the current stage using the same range as a season number.
ALTER TABLE public.season_configuration
  DROP CONSTRAINT season_configuration_pro_stage_check,
  ADD CONSTRAINT season_configuration_pro_stage_check CHECK (shotgun_pro_league_stage BETWEEN 1 AND 99);

CREATE OR REPLACE FUNCTION public.update_season_configuration(
  p_ranked_league_season integer,
  p_nssr_ranked_league_season integer,
  p_shotgun_pro_league_season integer,
  p_shotgun_pro_league_stage integer,
  p_super_league_season integer,
  p_expected_configuration jsonb
)
RETURNS TABLE(
  action_id uuid,
  ranked_league_season smallint,
  nssr_ranked_league_season smallint,
  shotgun_pro_league_season smallint,
  shotgun_pro_league_stage smallint,
  super_league_season smallint,
  updated_at timestamp with time zone
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  current_configuration public.season_configuration%ROWTYPE;
  saved_configuration public.season_configuration%ROWTYPE;
  inserted_action private.season_configuration_action_logs%ROWTYPE;
  before_configuration jsonb;
  after_configuration jsonb;
  configuration_changes jsonb := '[]'::jsonb;
  item record;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_ranked_league_season IS NULL
    OR p_nssr_ranked_league_season IS NULL
    OR p_shotgun_pro_league_season IS NULL
    OR p_shotgun_pro_league_stage IS NULL
    OR p_super_league_season IS NULL
    OR p_ranked_league_season NOT BETWEEN 7 AND 99
    OR p_nssr_ranked_league_season NOT BETWEEN 1 AND 99
    OR p_shotgun_pro_league_season NOT BETWEEN 1 AND 99
    OR p_shotgun_pro_league_stage NOT BETWEEN 1 AND 99
    OR p_super_league_season NOT BETWEEN 1 AND 99
  THEN
    RAISE EXCEPTION 'Use 7–99 for the NSS Ranked League season and 1–99 for the other seasons and the Pro League stage.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('season-configuration', 0));

  SELECT configuration.*
  INTO current_configuration
  FROM public.season_configuration AS configuration
  WHERE configuration.id = 'current'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Season configuration is unavailable.' USING ERRCODE = '55000';
  END IF;

  before_configuration := jsonb_build_object(
    'rankedLeagueSeason', current_configuration.ranked_league_season,
    'nssrRankedLeagueSeason', current_configuration.nssr_ranked_league_season,
    'shotgunProLeagueSeason', current_configuration.shotgun_pro_league_season,
    'shotgunProLeagueStage', current_configuration.shotgun_pro_league_stage,
    'superLeagueSeason', current_configuration.super_league_season
  );
  IF p_expected_configuration IS NULL
    OR jsonb_typeof(p_expected_configuration) <> 'object'
    OR before_configuration IS DISTINCT FROM p_expected_configuration
  THEN
    RAISE EXCEPTION 'Season configuration changed since this page was loaded. Reload before saving.'
      USING ERRCODE = '55000';
  END IF;
  after_configuration := jsonb_build_object(
    'rankedLeagueSeason', p_ranked_league_season,
    'nssrRankedLeagueSeason', p_nssr_ranked_league_season,
    'shotgunProLeagueSeason', p_shotgun_pro_league_season,
    'shotgunProLeagueStage', p_shotgun_pro_league_stage,
    'superLeagueSeason', p_super_league_season
  );

  -- One logged change per value that changes, in the order the editor lists them.
  FOR item IN
    SELECT *
    FROM (VALUES
      (1, 'rankedLeagueSeason', 'season-configuration:ranked-league-season', 'NSS Ranked League', 'Season'),
      (2, 'nssrRankedLeagueSeason', 'season-configuration:nssr-ranked-league-season', 'NSSR Ranked League', 'Season'),
      (3, 'shotgunProLeagueSeason', 'season-configuration:shotgun-pro-league-season', 'Shotgun Pro League', 'Season'),
      (4, 'shotgunProLeagueStage', 'season-configuration:shotgun-pro-league-stage', 'Shotgun Pro League', 'Stage'),
      (5, 'superLeagueSeason', 'season-configuration:super-league-season', 'Super League', 'Season')
    ) AS field(position, field_key, range_key, league, header)
    ORDER BY field.position
  LOOP
    IF before_configuration->item.field_key IS DISTINCT FROM after_configuration->item.field_key THEN
      configuration_changes := configuration_changes || jsonb_build_array(jsonb_build_object(
        'range', item.range_key,
        'before', jsonb_build_array(jsonb_build_array(before_configuration->item.field_key)),
        'after', jsonb_build_array(jsonb_build_array(after_configuration->item.field_key)),
        'playerName', item.league,
        'headers', jsonb_build_array(item.header)
      ));
    END IF;
  END LOOP;

  IF jsonb_array_length(configuration_changes) = 0 THEN
    RAISE EXCEPTION 'There are no season configuration changes to save.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.season_configuration AS configuration
  SET
    ranked_league_season = p_ranked_league_season,
    nssr_ranked_league_season = p_nssr_ranked_league_season,
    shotgun_pro_league_season = p_shotgun_pro_league_season,
    shotgun_pro_league_stage = p_shotgun_pro_league_stage,
    super_league_season = p_super_league_season,
    updated_at = statement_timestamp(),
    updated_by_user_id = actor.actor_user_id
  WHERE configuration.id = 'current'
  RETURNING configuration.* INTO saved_configuration;

  INSERT INTO private.season_configuration_action_logs (
    action_type,
    actor_user_id,
    actor_discord_user_id,
    actor_username,
    changes,
    before_configuration,
    after_configuration
  ) VALUES (
    'configuration',
    actor.actor_user_id,
    actor.actor_discord_user_id,
    actor.actor_username,
    configuration_changes,
    before_configuration,
    after_configuration
  )
  RETURNING * INTO inserted_action;

  RETURN QUERY SELECT
    inserted_action.id,
    saved_configuration.ranked_league_season,
    saved_configuration.nssr_ranked_league_season,
    saved_configuration.shotgun_pro_league_season,
    saved_configuration.shotgun_pro_league_stage,
    saved_configuration.super_league_season,
    saved_configuration.updated_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.results_admin_add_stage(p_edition_id bigint, p_kind text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  created record;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_edition_id IS NULL THEN
    RAISE EXCEPTION 'Season is required.' USING ERRCODE = '22023';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('regular', 'championship') THEN
    RAISE EXCEPTION 'A new stage is a regular-season stage or the championship.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(p_edition_id);
  IF edition.competition_key <> 'proleague' OR edition.edition_key !~ '^[0-9]+$' THEN
    RAISE EXCEPTION 'Stages can be added to Pro League seasons only.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-stage:' || edition.id, 0));

  IF edition.edition_key::numeric < 6 OR EXISTS (
    SELECT 1 FROM public.results_stages AS s WHERE s.edition_id = edition.id AND s.stage_key = 'season'
  ) THEN
    RAISE EXCEPTION '% is played as a single stage.', edition.label USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'regular' AND EXISTS (
    SELECT 1 FROM public.results_stages AS s WHERE s.edition_id = edition.id AND s.stage_key = 'stage-99'
  ) THEN
    RAISE EXCEPTION '% has reached Stage 99.', edition.label USING ERRCODE = '22023';
  END IF;

  SELECT * INTO created FROM private.results_create_stage(edition.id, p_kind);

  action_id := private.results_admin_log(
    'stage_added', edition, edition.label || ' · ' || created.stage_label || ' added',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, created.changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'stage_id', created.stage_id, 'stage_key', created.stage_key
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Another admin added this stage at the same moment. Reload to see it.' USING ERRCODE = 'PT409';
END;
$$;

CREATE OR REPLACE FUNCTION public.results_admin_map_player(p_entrant_id bigint, p_discord_user_id text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  entrant public.results_entrants%ROWTYPE;
  alias_key text;
  member public.discord_guild_members%ROWTYPE;
  before_alias public.player_league_aliases%ROWTYPE;
  after_alias public.player_league_aliases%ROWTYPE;
  had_alias boolean;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_discord_user_id IS NULL OR p_discord_user_id !~ '^[0-9]{5,25}$' THEN
    RAISE EXCEPTION 'A Discord user ID is 5 to 25 digits.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_alias_edition(p_entrant_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-pro-league-aliases', 0));
  SELECT * INTO entrant FROM public.results_entrants WHERE id = p_entrant_id FOR UPDATE;
  alias_key := public.normalize_player_alias_key(entrant.display_name);
  IF alias_key = '' THEN
    RAISE EXCEPTION 'This player has no name to map.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO before_alias FROM public.player_league_aliases AS alias
  WHERE alias.league_key = 'shotgun_pro_league' AND alias.league_player_key = alias_key
  FOR UPDATE;
  had_alias := FOUND;
  IF entrant.discord_user_id IS NOT NULL OR (had_alias AND before_alias.active) THEN
    RAISE EXCEPTION '% is already mapped to a Discord user. Remove that mapping first.', entrant.display_name
      USING ERRCODE = '55000';
  END IF;

  member := private.results_discord_member(p_discord_user_id);
  IF member.discord_user_id IS NULL THEN
    RAISE EXCEPTION 'That Discord user is not a member of the server.' USING ERRCODE = '22023';
  END IF;

  PERFORM private.results_check_pro_league_mapping(alias_key, p_discord_user_id);

  IF had_alias THEN
    UPDATE public.player_league_aliases AS alias
    SET guild_id = member.guild_id, discord_user_id = member.discord_user_id, active = true
    WHERE alias.league_key = before_alias.league_key AND alias.league_player_key = before_alias.league_player_key
    RETURNING * INTO after_alias;
  ELSE
    INSERT INTO public.player_league_aliases (league_key, league_player_name, guild_id, discord_user_id, active, source)
    VALUES ('shotgun_pro_league', entrant.display_name, member.guild_id, member.discord_user_id, true, 'results_editor')
    RETURNING * INTO after_alias;
  END IF;

  action_id := private.results_admin_log(
    'player_alias', edition,
    format('%s mapped to %s in every Pro League season', entrant.display_name, member.display_name),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('player_league_aliases', 0, CASE WHEN had_alias THEN to_jsonb(before_alias) END, to_jsonb(after_alias))
  );
  RETURN jsonb_build_object('action_id', action_id);
END;
$$;

CREATE OR REPLACE FUNCTION private.results_member_entrant(
  p_edition public.results_editions,
  p_member public.discord_guild_members,
  OUT entrant_id bigint,
  OUT changes jsonb
)
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $$
DECLARE
  entrant public.results_entrants%ROWTYPE;
  before_alias public.player_league_aliases%ROWTYPE;
  after_alias public.player_league_aliases%ROWTYPE;
  had_alias boolean;
  clean_name text;
  entrant_key text;
  alias_key text;
  mapped_id bigint;
  league_name text;
BEGIN
  changes := '[]'::jsonb;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-pro-league-aliases', 0));
  -- The season's player already mapped to this member.
  SELECT other.id INTO mapped_id
  FROM public.results_entrants AS other
  LEFT JOIN public.player_league_aliases AS alias
    ON alias.league_key = 'shotgun_pro_league' AND alias.active
   AND alias.league_player_key = public.normalize_player_alias_key(other.display_name)
  WHERE other.edition_id = p_edition.id
    AND COALESCE(other.discord_user_id, alias.discord_user_id) = p_member.discord_user_id
  ORDER BY other.id
  LIMIT 1;

  IF mapped_id IS NOT NULL THEN
    SELECT * INTO entrant FROM public.results_entrants WHERE id = mapped_id FOR UPDATE;
  ELSE
    SELECT alias.league_player_name INTO league_name
    FROM public.player_league_aliases AS alias
    WHERE alias.league_key = 'shotgun_pro_league' AND alias.active AND alias.discord_user_id = p_member.discord_user_id
    ORDER BY alias.updated_at DESC, alias.league_player_key
    LIMIT 1;
    clean_name := btrim(pg_catalog.regexp_replace(COALESCE(league_name, p_member.display_name, ''), '\s+', ' ', 'g'));
    clean_name := btrim(pg_catalog.regexp_replace(clean_name, '[[:cntrl:]]', '', 'g'));
    alias_key := public.normalize_player_alias_key(clean_name);
    IF clean_name = '' OR length(clean_name) > 64 OR alias_key = '' THEN
      RAISE EXCEPTION '%''s server name cannot be a player name. Add the player by name, then map them.', COALESCE(p_member.username, 'This member')
        USING ERRCODE = '22023';
    END IF;
    entrant_key := lower(pg_catalog.normalize(clean_name, 'NFKC'));

    SELECT * INTO entrant FROM public.results_entrants AS known
    WHERE known.edition_id = p_edition.id AND known.name_key = entrant_key
    FOR UPDATE;
    IF FOUND AND entrant.discord_user_id IS NOT NULL THEN
      RAISE EXCEPTION '% in % is mapped to another Discord user.', entrant.display_name, p_edition.label USING ERRCODE = '55000';
    END IF;

    -- A server name's league alias: every Pro League season with the name links to the member.
    IF league_name IS NULL THEN
      SELECT * INTO before_alias FROM public.player_league_aliases AS alias
      WHERE alias.league_key = 'shotgun_pro_league' AND alias.league_player_key = alias_key
      FOR UPDATE;
      had_alias := FOUND;
      IF had_alias AND before_alias.active THEN
        RAISE EXCEPTION 'The name % is mapped to another Discord user.', clean_name USING ERRCODE = '55000';
      END IF;
    END IF;

    IF entrant.id IS NULL THEN
      INSERT INTO public.results_entrants (edition_id, name_key, display_name, sort_order)
      VALUES (
        p_edition.id, entrant_key, clean_name,
        (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_entrants AS other
         WHERE other.edition_id = p_edition.id)
      )
      RETURNING * INTO entrant;
      changes := changes || private.results_change('results_entrants', entrant.id, NULL, to_jsonb(entrant));
    END IF;

    IF league_name IS NULL THEN
      PERFORM private.results_check_pro_league_mapping(alias_key, p_member.discord_user_id);
    END IF;
    IF league_name IS NULL AND had_alias THEN
      UPDATE public.player_league_aliases AS alias
      SET guild_id = p_member.guild_id, discord_user_id = p_member.discord_user_id, active = true
      WHERE alias.league_key = before_alias.league_key AND alias.league_player_key = before_alias.league_player_key
      RETURNING * INTO after_alias;
    ELSIF league_name IS NULL THEN
      INSERT INTO public.player_league_aliases (league_key, league_player_name, guild_id, discord_user_id, active, source)
      VALUES ('shotgun_pro_league', entrant.display_name, p_member.guild_id, p_member.discord_user_id, true, 'results_editor')
      RETURNING * INTO after_alias;
    END IF;
    IF league_name IS NULL THEN
      changes := changes || private.results_change('player_league_aliases', 0, CASE WHEN had_alias THEN to_jsonb(before_alias) END, to_jsonb(after_alias));
    END IF;
  END IF;

  entrant_id := entrant.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.results_admin_stage_team_import_preview(p_stage_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  stage_kind text;
  source_id bigint;
  preview jsonb;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  stage_kind := private.results_team_stage_kind(p_stage_id);
  IF stage_kind IS NULL THEN
    RAISE EXCEPTION 'Teams can be imported into Pro League season stages only.' USING ERRCODE = '22023';
  END IF;

  SELECT plan.source_stage_id INTO source_id FROM private.results_team_import_plan(p_stage_id) AS plan LIMIT 1;

  preview := jsonb_build_object(
    'kind', stage_kind,
    'source', (
      SELECT jsonb_build_object('stage_id', stage.id, 'stage_label', stage.label, 'edition_label', edition.label)
      FROM public.results_stages AS stage
      JOIN public.results_editions AS edition ON edition.id = stage.edition_id
      WHERE stage.id = source_id
    ),
    'teams', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('name', team.team_name, 'listed', team.team_listed) ORDER BY team.team_slot)
      FROM (
        SELECT DISTINCT plan.team_name, plan.team_slot, plan.team_listed
        FROM private.results_team_import_plan(p_stage_id) AS plan
      ) AS team
    ), '[]'::jsonb),
    'players', COALESCE((
      WITH roster AS MATERIALIZED (SELECT * FROM private.results_team_import_plan(p_stage_id))
      SELECT jsonb_agg(jsonb_build_object(
        'name', plan.display_name,
        'team', plan.team_name,
        'captain', plan.is_captain,
        'assign_captain', plan.is_captain AND NOT EXISTS (
          SELECT 1 FROM public.results_stage_entries AS incumbent
          WHERE incumbent.stage_id = p_stage_id AND incumbent.team_id = plan.team_id AND incumbent.is_captain
            AND NOT EXISTS (
              SELECT 1 FROM roster AS outgoing
              WHERE outgoing.entry_id = incumbent.id AND outgoing.team_id IS DISTINCT FROM incumbent.team_id
            )
        ),
        'action', CASE
          WHEN plan.entry_id IS NULL THEN 'add'
          WHEN plan.team_id IS NULL OR plan.current_team_id IS DISTINCT FROM plan.team_id THEN 'move'
          ELSE 'keep'
        END
      ) ORDER BY plan.team_slot, plan.player_slot)
      FROM roster AS plan
      WHERE plan.name_key IS NOT NULL
    ), '[]'::jsonb)
  );
  RETURN preview || jsonb_build_object('snapshot', private.results_team_import_snapshot(p_stage_id, source_id));
END;
$$;

-- Carry the direct ID and active alias version through the admin's confirmation.
CREATE FUNCTION private.results_mapping_snapshot(p_row_version bigint, p_direct_id text, p_alias_id text, p_alias_updated timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_array(p_row_version::text, p_direct_id, p_alias_id, extract(epoch FROM p_alias_updated)::text)
$$;
REVOKE ALL ON FUNCTION private.results_mapping_snapshot(bigint,text,text,timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.results_admin_entrant_identities(p_edition_id bigint)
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

  SELECT * INTO ed FROM public.results_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown edition.' USING ERRCODE = '22023';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'entrant_id', entrant.id,
      'row_version', entrant.row_version,
      'discord_user_id', entrant.discord_user_id,
      'resolved_discord_user_id', resolved.discord_user_id,
      'mapping_snapshot', private.results_mapping_snapshot(entrant.row_version, entrant.discord_user_id, alias.discord_user_id, alias.updated_at),
      'mapped_by', CASE
        WHEN entrant.discord_user_id IS NOT NULL THEN 'entrant'
        WHEN alias.discord_user_id IS NOT NULL THEN 'alias'
      END,
      'member_display_name', member.display_name,
      'member_username', member.username,
      'avatar_url', COALESCE(member.server_avatar_url, member.avatar_url)
    ) ORDER BY entrant.sort_order, entrant.id)
    FROM public.results_entrants AS entrant
    LEFT JOIN LATERAL (
      SELECT aliases.discord_user_id, aliases.updated_at
      FROM public.player_league_aliases AS aliases
      WHERE ed.competition_key = 'proleague'
        AND aliases.league_key = 'shotgun_pro_league'
        AND aliases.active
        AND aliases.league_player_key = public.normalize_player_alias_key(entrant.display_name)
      ORDER BY aliases.updated_at DESC
      LIMIT 1
    ) AS alias ON true
    CROSS JOIN LATERAL (SELECT COALESCE(entrant.discord_user_id, alias.discord_user_id) AS discord_user_id) AS resolved
    LEFT JOIN LATERAL private.results_discord_member(resolved.discord_user_id) AS member
      ON resolved.discord_user_id IS NOT NULL AND member.discord_user_id IS NOT NULL
    WHERE entrant.edition_id = ed.id
  ), '[]'::jsonb);
END;
$$;

DROP FUNCTION public.results_admin_unmap_player(bigint);
CREATE FUNCTION public.results_admin_unmap_player(p_entrant_id bigint, p_expected_mapping jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  entrant public.results_entrants%ROWTYPE;
  alias_key text;
  before_alias public.player_league_aliases%ROWTYPE;
  after_alias public.player_league_aliases%ROWTYPE;
  after_entrant public.results_entrants%ROWTYPE;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();
  edition := private.results_alias_edition(p_entrant_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-pro-league-aliases', 0));
  SELECT * INTO entrant FROM public.results_entrants WHERE id = p_entrant_id FOR UPDATE;
  alias_key := public.normalize_player_alias_key(entrant.display_name);

  SELECT * INTO before_alias FROM public.player_league_aliases AS alias
  WHERE alias.league_key = 'shotgun_pro_league' AND alias.league_player_key = alias_key AND alias.active
  FOR UPDATE;
  IF private.results_mapping_snapshot(entrant.row_version, entrant.discord_user_id, before_alias.discord_user_id, before_alias.updated_at)
    IS DISTINCT FROM p_expected_mapping THEN
    RAISE EXCEPTION 'This player mapping changed. Reload before removing it.' USING ERRCODE = 'PT409';
  END IF;
  IF before_alias.league_key IS NOT NULL THEN
    UPDATE public.player_league_aliases AS alias SET active = false
    WHERE alias.league_key = before_alias.league_key AND alias.league_player_key = before_alias.league_player_key
    RETURNING * INTO after_alias;
    changes := changes || private.results_change('player_league_aliases', 0, to_jsonb(before_alias), to_jsonb(after_alias));
  END IF;

  IF entrant.discord_user_id IS NOT NULL THEN
    UPDATE public.results_entrants SET discord_user_id = NULL
    WHERE id = entrant.id
    RETURNING * INTO after_entrant;
    changes := changes || private.results_change('results_entrants', after_entrant.id, to_jsonb(entrant), to_jsonb(after_entrant));
  END IF;

  IF jsonb_array_length(changes) = 0 THEN
    RAISE EXCEPTION '% is not mapped to a Discord user.', entrant.display_name USING ERRCODE = '55000';
  END IF;

  action_id := private.results_admin_log(
    'player_alias', edition,
    format('Discord mapping removed from %s in every Pro League season', entrant.display_name),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );
  RETURN jsonb_build_object('action_id', action_id);
END;
$$;
REVOKE ALL ON FUNCTION public.results_admin_unmap_player(bigint,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_unmap_player(bigint,jsonb) TO authenticated;
