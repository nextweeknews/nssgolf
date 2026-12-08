-- Results editor: team rosters and player mapping for stroke-play stages.
--
-- The Pro League editor shows each player's team, and the Discord member a
-- player is mapped to, with that member's server name and avatar. A player is
-- mapped by results_entrants.discord_user_id, or, for Pro League (whose
-- workbooks carry no Discord IDs), by an active player_league_aliases row for
-- the same league name, as the player profile already resolves it.
--
-- A roster belongs to one stage: a player's team is the team_id of their
-- entry in that stage, so changing it leaves every other stage and season as
-- it was. A player joins only a team that plays in the stage (one with its own
-- team entry there), since team totals are built from those entries. Admins
-- can move one player, import the stage's rosters from each player's most
-- recent earlier stage, and map a Pro League player to a member or remove
-- that mapping. A mapping is the player's league alias, so it applies to
-- every Pro League season and the player's profile at once. Each is an
-- ordinary results edit: admin only, checked against the current rows,
-- logged with the rows before and after, and undoable.
--
-- Compatible with the current editor: nothing existing changes shape.

-- ---------------------------------------------------------------------------
-- Entrants carry a row version, like every other row an admin can edit
-- ---------------------------------------------------------------------------

ALTER TABLE public.results_entrants
  ADD COLUMN row_version bigint NOT NULL DEFAULT pg_catalog.nextval('private.results_row_version_seq');
ALTER TABLE public.results_entrants ALTER COLUMN row_version DROP DEFAULT;
CREATE TRIGGER results_entrants_set_row_version
BEFORE INSERT OR UPDATE ON public.results_entrants
FOR EACH ROW EXECUTE FUNCTION private.results_set_row_version();

ALTER TABLE private.results_admin_action_logs
  DROP CONSTRAINT results_admin_action_logs_action_type_check,
  ADD CONSTRAINT results_admin_action_logs_action_type_check
    CHECK (action_type IN (
      'match_result', 'match_games', 'stroke_rounds', 'entry_withdrawal', 'entry_standings',
      'stage_entry_added', 'edition_status', 'edition_completion', 'undo',
      'entry_team', 'player_alias'
    ));

-- ---------------------------------------------------------------------------
-- Read: who each entrant of an edition is
-- ---------------------------------------------------------------------------

-- The Discord member of a mapped player: the newest scan of a current member
-- first, so a member who left still shows their last known name.
CREATE FUNCTION private.results_discord_member(p_discord_user_id text)
RETURNS public.discord_guild_members
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT member.*
  FROM public.discord_guild_members AS member
  WHERE member.discord_user_id = p_discord_user_id
  ORDER BY member.is_current_member DESC, member.last_scanned_at DESC NULLS LAST
  LIMIT 1;
$$;

-- One row per entrant: its own Discord ID and row version (for a mapping
-- save), the Discord user it resolves to, how (entrant or alias), and that
-- member's names and avatar.
CREATE FUNCTION public.results_admin_entrant_identities(p_edition_id bigint)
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
      SELECT aliases.discord_user_id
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

-- ---------------------------------------------------------------------------
-- Team assignment (results_stage_entries.team_id) in a stroke-play stage
-- ---------------------------------------------------------------------------

-- The name of a team that plays in this stage, or null if it does not.
CREATE FUNCTION private.results_stage_team_name(p_stage_id bigint, p_team_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT team.name
  FROM public.results_teams AS team
  WHERE team.id = p_team_id
    AND EXISTS (
      SELECT 1 FROM public.results_stage_entries AS entry
      WHERE entry.stage_id = p_stage_id AND entry.team_id = team.id
        AND entry.entrant_id IS NULL AND entry.from_match_id IS NULL
    );
$$;

-- Puts a player on a team of the same edition for this stage, or with a null
-- team makes them a solo player. Team totals follow from the views.
CREATE FUNCTION public.results_admin_set_entry_team(
  p_stage_entry_id bigint,
  p_expected_version bigint,
  p_team_id bigint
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
  player_name text;
  old_team text;
  new_team text;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_entry_id IS NULL OR p_expected_version IS NULL THEN
    RAISE EXCEPTION 'Stage entry and expected version are required.' USING ERRCODE = '22023';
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
  IF stage.format <> 'stroke' OR before_entry.entrant_id IS NULL THEN
    RAISE EXCEPTION 'Teams are assigned to a player in a stroke-play stage.' USING ERRCODE = '22023';
  END IF;
  IF p_team_id IS NOT NULL THEN
    new_team := private.results_stage_team_name(stage.id, p_team_id);
    IF new_team IS NULL THEN
      RAISE EXCEPTION 'That team does not play in %.', stage.label USING ERRCODE = '22023';
    END IF;
  END IF;
  IF before_entry.team_id IS NOT DISTINCT FROM p_team_id THEN
    RAISE EXCEPTION 'This player is already %.',
      CASE WHEN p_team_id IS NULL THEN 'a solo player' ELSE 'on ' || new_team END
      USING ERRCODE = '55000';
  END IF;

  SELECT team.name INTO old_team FROM public.results_teams AS team WHERE team.id = before_entry.team_id;
  SELECT COALESCE(before_entry.display_name, entrant.display_name) INTO player_name
  FROM public.results_entrants AS entrant WHERE entrant.id = before_entry.entrant_id;

  UPDATE public.results_stage_entries SET team_id = p_team_id
  WHERE id = p_stage_entry_id
  RETURNING * INTO after_entry;

  action_id := private.results_admin_log(
    'entry_team', edition,
    format('%s: %s %s', stage.label, player_name, CASE
      WHEN p_team_id IS NULL THEN 'removed from ' || old_team
      WHEN old_team IS NULL THEN 'added to ' || new_team
      ELSE 'moved from ' || old_team || ' to ' || new_team
    END),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_stage_entries', after_entry.id, to_jsonb(before_entry), to_jsonb(after_entry))
  );

  RETURN jsonb_build_object('action_id', action_id, 'row_version', after_entry.row_version);
END;
$$;

-- The rosters an import would set: for each player of the stage, their entry
-- in the most recent earlier stroke-play stage of this competition (an earlier
-- stage of this season, or any stage of an earlier season). The same player is
-- found by their resolved Discord user when both are mapped, otherwise by name.
-- A team carries over to the team of the same key in this season when that
-- team plays in this stage; otherwise the player is reported and left alone.
CREATE FUNCTION public.results_admin_stage_team_import(p_stage_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  stage public.results_stages%ROWTYPE;
  ed public.results_editions%ROWTYPE;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.format <> 'stroke' THEN
    RAISE EXCEPTION 'Teams are imported into a stroke-play stage.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO ed FROM public.results_editions WHERE id = stage.edition_id;

  RETURN COALESCE((
    WITH resolved AS (
      SELECT entry.id AS entry_id, entry.stage_id, entry.team_id, entry.row_version, entry.slot,
             COALESCE(entry.display_name, entrant.display_name) AS name, entrant.name_key,
             edition.ordinal, edition.label AS edition_label, edition.id AS edition_id,
             stage_row.sort_order AS stage_order, stage_row.label AS stage_label,
             COALESCE(entrant.discord_user_id, (
               SELECT aliases.discord_user_id
               FROM public.player_league_aliases AS aliases
               WHERE edition.competition_key = 'proleague'
                 AND aliases.league_key = 'shotgun_pro_league'
                 AND aliases.active
                 AND aliases.league_player_key = public.normalize_player_alias_key(entrant.display_name)
               ORDER BY aliases.updated_at DESC
               LIMIT 1
             )) AS discord_id
      FROM public.results_stage_entries AS entry
      JOIN public.results_entrants AS entrant ON entrant.id = entry.entrant_id
      JOIN public.results_stages AS stage_row ON stage_row.id = entry.stage_id
      JOIN public.results_editions AS edition ON edition.id = entry.edition_id
      WHERE edition.competition_key = ed.competition_key
        AND stage_row.format = 'stroke'
        AND (entry.stage_id = stage.id
          OR edition.ordinal < ed.ordinal
          OR (edition.id = ed.id AND stage_row.sort_order < stage.sort_order))
    )
    SELECT jsonb_agg(jsonb_build_object(
      'stage_entry_id', player.entry_id,
      'expected_version', player.row_version,
      'name', player.name,
      'current_team_id', player.team_id,
      'source', previous.edition_label || ', ' || previous.stage_label,
      'previous_team', previous_team.name,
      'team_id', target.id,
      'available', previous.team_id IS NULL OR target.id IS NOT NULL
    ) ORDER BY player.slot NULLS LAST, player.entry_id)
    FROM resolved AS player
    CROSS JOIN LATERAL (
      SELECT history.*
      FROM resolved AS history
      WHERE history.stage_id <> stage.id
        AND (
          (player.discord_id IS NOT NULL AND history.discord_id = player.discord_id)
          OR (history.name_key = player.name_key AND (player.discord_id IS NULL OR history.discord_id IS NULL))
        )
      ORDER BY history.ordinal DESC, history.stage_order DESC
      LIMIT 1
    ) AS previous
    LEFT JOIN public.results_teams AS previous_team ON previous_team.id = previous.team_id
    LEFT JOIN LATERAL (
      SELECT team.id
      FROM public.results_teams AS team
      WHERE team.edition_id = ed.id AND team.team_key = previous_team.team_key
        AND private.results_stage_team_name(stage.id, team.id) IS NOT NULL
    ) AS target ON true
    WHERE player.stage_id = stage.id
  ), '[]'::jsonb);
END;
$$;

-- Sets the teams of several players of one stage in one logged action (the
-- confirmed import). Each change names the entry, the version read and the
-- team, null for solo. Unchanged players are skipped.
CREATE FUNCTION public.results_admin_set_stage_teams(p_stage_id bigint, p_changes jsonb)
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
  item jsonb;
  entry_id bigint;
  new_team_id bigint;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_changes) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'A stage and 1 to 200 team changes are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR stage.format <> 'stroke' THEN
    RAISE EXCEPTION 'Teams are assigned to players in a stroke-play stage.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);

  FOR item IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    entry_id := private.results_json_integer(item->'stage_entry_id', 'Stage entry', 1, 9223372036854775807);
    new_team_id := private.results_json_integer(item->'team_id', 'Team', 1, 9223372036854775807);
    SELECT * INTO before_entry FROM public.results_stage_entries
    WHERE id = entry_id AND stage_id = stage.id AND entrant_id IS NOT NULL
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A player in these changes is not in %.', stage.label USING ERRCODE = '22023';
    END IF;
    IF before_entry.row_version IS DISTINCT FROM private.results_json_integer(item->'expected_version', 'Expected version', 1, 9223372036854775807) THEN
      RAISE EXCEPTION 'A player''s entry changed since it was loaded. Reload before saving.' USING ERRCODE = 'PT409';
    END IF;
    IF new_team_id IS NOT NULL AND private.results_stage_team_name(stage.id, new_team_id) IS NULL THEN
      RAISE EXCEPTION 'A team in these changes does not play in %.', stage.label USING ERRCODE = '22023';
    END IF;
    CONTINUE WHEN before_entry.team_id IS NOT DISTINCT FROM new_team_id;

    UPDATE public.results_stage_entries AS entry SET team_id = new_team_id
    WHERE entry.id = entry_id
    RETURNING * INTO after_entry;
    changes := changes || private.results_change('results_stage_entries', after_entry.id, to_jsonb(before_entry), to_jsonb(after_entry));
  END LOOP;

  IF jsonb_array_length(changes) = 0 THEN
    RAISE EXCEPTION 'Every player is already on that team.' USING ERRCODE = '55000';
  END IF;

  action_id := private.results_admin_log(
    'entry_team', edition,
    format('%s: imported teams for %s %s', stage.label, jsonb_array_length(changes),
      CASE WHEN jsonb_array_length(changes) = 1 THEN 'player' ELSE 'players' END),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'changed', jsonb_array_length(changes));
END;
$$;

-- ---------------------------------------------------------------------------
-- Player mapping: the league alias (player_league_aliases), league-wide
-- ---------------------------------------------------------------------------

-- The season of a Pro League player an admin is mapping, locked for the edit.
-- Only Pro League has league aliases.
CREATE FUNCTION private.results_alias_edition(p_entrant_id bigint)
RETURNS public.results_editions
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  entrant_edition_id bigint;
  edition public.results_editions%ROWTYPE;
BEGIN
  IF p_entrant_id IS NULL THEN
    RAISE EXCEPTION 'Player is required.' USING ERRCODE = '22023';
  END IF;
  SELECT entrant.edition_id INTO entrant_edition_id FROM public.results_entrants AS entrant WHERE entrant.id = p_entrant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown player.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(entrant_edition_id);
  IF edition.competition_key <> 'proleague' THEN
    RAISE EXCEPTION 'Only Pro League players are mapped through league aliases.' USING ERRCODE = '22023';
  END IF;
  RETURN edition;
END;
$$;

-- Maps an unmapped Pro League player to a server member by adding (or
-- re-activating) the active alias for their league name. A mapped player is
-- refused: remove the mapping first.
CREATE FUNCTION public.results_admin_map_player(p_entrant_id bigint, p_discord_user_id text)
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
  holder text;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_discord_user_id IS NULL OR p_discord_user_id !~ '^[0-9]{5,25}$' THEN
    RAISE EXCEPTION 'A Discord user ID is 5 to 25 digits.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_alias_edition(p_entrant_id);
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

  -- Two players of one season are never the same person.
  SELECT other.display_name INTO holder
  FROM public.results_entrants AS other
  LEFT JOIN public.player_league_aliases AS alias
    ON alias.league_key = 'shotgun_pro_league' AND alias.active
   AND alias.league_player_key = public.normalize_player_alias_key(other.display_name)
  WHERE other.edition_id = edition.id AND other.id <> entrant.id
    AND COALESCE(other.discord_user_id, alias.discord_user_id) = p_discord_user_id
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% is already mapped to % in %.', member.display_name, holder, edition.label USING ERRCODE = '55000';
  END IF;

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

-- Removes a player's Discord mapping: their league alias is deactivated, so
-- every Pro League season and their profile stop linking that name, and a
-- mapping kept on this season's player row is cleared.
CREATE FUNCTION public.results_admin_unmap_player(p_entrant_id bigint)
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
  SELECT * INTO entrant FROM public.results_entrants WHERE id = p_entrant_id FOR UPDATE;
  alias_key := public.normalize_player_alias_key(entrant.display_name);

  SELECT * INTO before_alias FROM public.player_league_aliases AS alias
  WHERE alias.league_key = 'shotgun_pro_league' AND alias.league_player_key = alias_key AND alias.active
  FOR UPDATE;
  IF FOUND THEN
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

-- ---------------------------------------------------------------------------
-- Undo restores a stage entry's team, an entrant's mapping and a league alias
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.results_admin_undo(p_action_id uuid)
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
              typed_diff = source.typed_diff, typed_record = source.typed_record,
              team_id = source.team_id
          FROM jsonb_populate_record(NULL::public.results_stage_entries, before_row) AS source
          WHERE entry.id = row_id
          RETURNING to_jsonb(entry) INTO restored_row;
        END IF;
      WHEN 'results_entrants' THEN
        IF before_row IS NULL THEN
          -- An entrant created by an add: undo removes it.
          DELETE FROM public.results_entrants WHERE id = row_id;
          restored_row := NULL;
        ELSE
          -- A player mapping: undo restores the Discord user it had.
          UPDATE public.results_entrants AS entrant
          SET discord_user_id = source.discord_user_id
          FROM jsonb_populate_record(NULL::public.results_entrants, before_row) AS source
          WHERE entrant.id = row_id
          RETURNING to_jsonb(entrant) INTO restored_row;
        END IF;
      WHEN 'results_editions' THEN
        UPDATE public.results_editions AS ed
        SET status = before_row->>'status',
            completed_at = (before_row->>'completed_at')::timestamp with time zone
        WHERE ed.id = row_id
        RETURNING to_jsonb(ed) INTO restored_row;
      WHEN 'player_league_aliases' THEN
        IF before_row IS NULL THEN
          -- An alias the editor added: undo removes it.
          DELETE FROM public.player_league_aliases AS alias
          WHERE alias.league_key = alias_row->>'league_key' AND alias.league_player_key = alias_row->>'league_player_key';
          restored_row := NULL;
        ELSE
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
$$;

-- ---------------------------------------------------------------------------
-- Grants: authenticated may call; each function refuses a non-admin itself.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION private.results_discord_member(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_stage_team_name(bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_admin_stage_team_import(bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_stage_teams(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_stage_team_import(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_stage_teams(bigint, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.results_admin_entrant_identities(bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_entry_team(bigint, bigint, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.results_alias_edition(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_admin_map_player(bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_unmap_player(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_entrant_identities(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_entry_team(bigint, bigint, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_map_player(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_unmap_player(bigint) TO authenticated;
