-- Pro League seasons, stages and teams from the Results Editor.
--
--   results_admin_add_season            a new season with a blank Stage 1
--   results_admin_add_stage             the next regular-season stage of one
--                                       season, or its championship
--   results_admin_set_championship_seed a team of the season at one seed of its
--                                       championship, with its latest roster
--   results_admin_set_championship_winner
--                                       a semifinal winner (who plays the final)
--                                       or the champion
--   results_admin_add_stage_team        a team in one stage (Create team)
--   results_admin_add_team_member       a Discord server member onto a team's
--                                       roster in one stage (Edit roster)
--   results_admin_add_stage_members     Discord server members into one
--                                       regular-season stage, without a team
--                                       (Add player)
--   results_admin_remove_stage_team     a team out of one stage; its players
--                                       stay in the stage as solo players
--   results_admin_stage_team_import_preview / results_admin_import_stage_teams
--                                       every team of the most recent earlier
--                                       stage, with its players, into a stage
--
-- The public page reads a team stage as a sheet: up to twelve teams at rows
-- 4, 9, 14 ... 59, each followed by its four players, and solo players from
-- row 66. A trigger now keeps a player's row in that layout whenever the
-- player joins, leaves or changes team, so every edit (including the existing
-- team assignment and import) places players where the page reads them.
--
-- The championship is single elimination: seeds 1 v 4 and 2 v 3 play the
-- semifinal week, and their winners the final week. Each player counts the
-- lower of a week's two rounds; a team's week total is the sum of its players'.
-- The admin ticks each winner. The season's settings keep them, beside the
-- champion the public pages already read: championship.finalists (the
-- semifinal winners) and championship.champion.
--
-- A season cannot be undone: its log rows keep the edition. Every other
-- action here can be.

ALTER TABLE private.results_admin_action_logs
  DROP CONSTRAINT results_admin_action_logs_action_type_check,
  ADD CONSTRAINT results_admin_action_logs_action_type_check
    CHECK (action_type IN (
      'match_result', 'match_games', 'stroke_rounds', 'entry_withdrawal', 'entry_standings',
      'stage_entry_added', 'edition_status', 'edition_completion', 'undo',
      'entry_team', 'player_alias', 'team_details', 'entry_captain',
      'edition_added', 'stage_added', 'team_added', 'team_removed', 'teams_imported',
      'championship_winner'
    ));

-- ---------------------------------------------------------------------------
-- Team stages and their layout
-- ---------------------------------------------------------------------------

-- 'regular' for a Pro League regular-season stage, 'championship' for its
-- championship, null for any other stage (All-Stars, other competitions).
CREATE FUNCTION private.results_team_stage_kind(p_stage_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN stage.stage_key = 'championship' THEN 'championship'
    WHEN stage.stage_key ~ '^(season|stage-[0-9]+)$' THEN 'regular'
  END
  FROM public.results_stages AS stage
  JOIN public.results_editions AS edition ON edition.id = stage.edition_id
  WHERE stage.id = p_stage_id AND stage.format = 'stroke' AND edition.competition_key = 'proleague'
$$;

-- The first free team block of a stage: its team row and, in a championship,
-- the first unused seed. Null when the stage has no room for another team.
CREATE FUNCTION private.results_free_team_block(
  p_stage_id bigint,
  p_kind text,
  OUT slot integer,
  OUT seed integer
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
BEGIN
  IF p_kind = 'championship' AND (
    SELECT count(*) FROM public.results_stage_entries AS team_entry
    WHERE team_entry.stage_id = p_stage_id AND team_entry.entrant_id IS NULL
      AND team_entry.from_match_id IS NULL AND team_entry.team_id IS NOT NULL
  ) >= 4 THEN
    RETURN;
  END IF;

  SELECT 4 + 5 * block INTO slot
  FROM generate_series(0, CASE WHEN p_kind = 'championship' THEN 3 ELSE 11 END) AS block
  WHERE NOT EXISTS (
    SELECT 1 FROM public.results_stage_entries AS listed
    WHERE listed.stage_id = p_stage_id AND listed.slot BETWEEN 4 + 5 * block AND 8 + 5 * block
  )
  ORDER BY block
  LIMIT 1;

  IF slot IS NOT NULL AND p_kind = 'championship' THEN
    SELECT candidate INTO seed
    FROM generate_series(1, 4) AS candidate
    WHERE NOT EXISTS (
      SELECT 1 FROM public.results_stage_entries AS team_entry
      WHERE team_entry.stage_id = p_stage_id AND team_entry.entrant_id IS NULL AND team_entry.seed = candidate
    )
    ORDER BY candidate
    LIMIT 1;
  END IF;
END;
$$;

-- Places a player's row when the player is added without one, or joins,
-- leaves or changes team. A row that already fits (as undo restores it) stays.
-- In a Pro League team stage a team player takes the first free row of the
-- four under the team, and a solo player a row from 66 on; anywhere else an
-- added player takes the next row. Runs for every writer, so it reads only
-- public tables.
CREATE FUNCTION private.results_place_stage_player()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  stage_kind text;
  team_slot integer;
  team_name text;
  stage_label text;
  free_slot integer;
BEGIN
  IF NEW.entrant_id IS NULL
    OR (TG_OP = 'INSERT' AND NEW.slot IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND NEW.team_id IS NOT DISTINCT FROM OLD.team_id) THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || NEW.stage_id, 0));

  SELECT
    CASE
      WHEN stage.stage_key = 'championship' THEN 'championship'
      WHEN stage.stage_key ~ '^(season|stage-[0-9]+)$' THEN 'regular'
    END,
    stage.label
  INTO stage_kind, stage_label
  FROM public.results_stages AS stage
  JOIN public.results_editions AS edition ON edition.id = stage.edition_id
  WHERE stage.id = NEW.stage_id AND stage.format = 'stroke' AND edition.competition_key = 'proleague';

  IF stage_kind IS NULL THEN
    IF NEW.slot IS NULL THEN
      SELECT COALESCE(max(other.slot), 0) + 1 INTO NEW.slot
      FROM public.results_stage_entries AS other
      WHERE other.stage_id = NEW.stage_id AND other.id IS DISTINCT FROM NEW.id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.team_id IS NOT NULL THEN
    SELECT team_entry.slot, team.name INTO team_slot, team_name
    FROM public.results_stage_entries AS team_entry
    JOIN public.results_teams AS team ON team.id = team_entry.team_id
    WHERE team_entry.stage_id = NEW.stage_id AND team_entry.team_id = NEW.team_id
      AND team_entry.entrant_id IS NULL AND team_entry.from_match_id IS NULL;
    IF team_slot IS NOT NULL THEN
      IF NEW.slot BETWEEN team_slot + 1 AND team_slot + 4 AND NOT EXISTS (
        SELECT 1 FROM public.results_stage_entries AS other
        WHERE other.stage_id = NEW.stage_id AND other.slot = NEW.slot AND other.id IS DISTINCT FROM NEW.id
      ) THEN
        RETURN NEW;
      END IF;
      SELECT candidate INTO free_slot
      FROM generate_series(team_slot + 1, team_slot + 4) AS candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM public.results_stage_entries AS other
        WHERE other.stage_id = NEW.stage_id AND other.slot = candidate AND other.id IS DISTINCT FROM NEW.id
      )
      ORDER BY candidate
      LIMIT 1;
      IF free_slot IS NULL THEN
        RAISE EXCEPTION '% already has four players in %.', team_name, stage_label USING ERRCODE = '22023';
      END IF;
      NEW.slot := free_slot;
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.slot >= 66 AND NOT EXISTS (
    SELECT 1 FROM public.results_stage_entries AS other
    WHERE other.stage_id = NEW.stage_id AND other.slot = NEW.slot AND other.id IS DISTINCT FROM NEW.id
  ) THEN
    RETURN NEW;
  END IF;
  SELECT greatest(66, COALESCE(max(other.slot), 0) + 1) INTO NEW.slot
  FROM public.results_stage_entries AS other
  WHERE other.stage_id = NEW.stage_id AND other.id IS DISTINCT FROM NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER results_stage_entries_place_player
BEFORE INSERT OR UPDATE OF team_id ON public.results_stage_entries
FOR EACH ROW EXECUTE FUNCTION private.results_place_stage_player();

-- An added player no longer takes the row after the last one: the trigger
-- places it, below the teams in a Pro League team stage.
CREATE OR REPLACE FUNCTION public.results_admin_add_stroke_player(p_stage_id bigint, p_display_name text)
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

  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id)
  VALUES (stage.edition_id, stage.id, 'entrant:' || entrant.name_key, entrant.id)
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
-- Seasons and stages
-- ---------------------------------------------------------------------------

-- Creates the next regular-season stage, or the championship, of a season,
-- with the rules and rounds of the most recent stage of that kind (or the
-- Pro League defaults). The championship stays after every regular stage.
-- Returns the logged changes; the caller logs them.
CREATE FUNCTION private.results_create_stage(
  p_edition_id bigint,
  p_kind text,
  OUT stage_id bigint,
  OUT stage_key text,
  OUT stage_label text,
  OUT changes jsonb
)
LANGUAGE plpgsql
VOLATILE
SET search_path = ''
AS $$
DECLARE
  edition public.results_editions%ROWTYPE;
  template public.results_stages%ROWTYPE;
  championship public.results_stages%ROWTYPE;
  moved public.results_stages%ROWTYPE;
  created public.results_stages%ROWTYPE;
  stage_number integer;
  new_sort integer;
  default_rules jsonb;
BEGIN
  SELECT * INTO edition FROM public.results_editions WHERE id = p_edition_id;

  IF p_kind = 'regular' THEN
    IF EXISTS (
      SELECT 1 FROM public.results_stages AS stage
      WHERE stage.edition_id = edition.id AND stage.stage_key = 'season'
    ) THEN
      RAISE EXCEPTION '% is played as a single stage.', edition.label USING ERRCODE = '55000';
    END IF;
    SELECT COALESCE(max(substring(stage.stage_key FROM '^stage-([0-9]+)$')::integer), 0) + 1,
           COALESCE(max(stage.sort_order), 0) + 1
    INTO stage_number, new_sort
    FROM public.results_stages AS stage
    WHERE stage.edition_id = edition.id AND stage.stage_key ~ '^stage-[0-9]+$';
    new_sort := greatest(stage_number, new_sort);
    stage_key := 'stage-' || stage_number;
    stage_label := 'Stage ' || stage_number;
    default_rules := '{"counting_rounds": 3, "blank_unplayed_total": true, "group_scoring": "sum"}'::jsonb;

    SELECT stage.* INTO template
    FROM public.results_stages AS stage
    JOIN public.results_editions AS other ON other.id = stage.edition_id
    WHERE other.competition_key = edition.competition_key AND stage.format = 'stroke'
      AND stage.stage_key ~ '^(season|stage-[0-9]+)$'
    ORDER BY other.ordinal DESC, stage.sort_order DESC, stage.id DESC
    LIMIT 1;
  ELSIF p_kind = 'championship' THEN
    IF EXISTS (
      SELECT 1 FROM public.results_stages AS stage
      WHERE stage.edition_id = edition.id AND stage.stage_key = 'championship'
    ) THEN
      RAISE EXCEPTION '% already has a championship.', edition.label USING ERRCODE = '55000';
    END IF;
    stage_key := 'championship';
    stage_label := 'Championship';
    SELECT greatest(9, COALESCE(max(stage.sort_order), 0) + 1) INTO new_sort
    FROM public.results_stages AS stage
    WHERE stage.edition_id = edition.id;
    default_rules := '{"group_scoring": "min", "total_scoring": "none", "blank_unplayed_team_group": true}'::jsonb;

    SELECT stage.* INTO template
    FROM public.results_stages AS stage
    JOIN public.results_editions AS other ON other.id = stage.edition_id
    WHERE other.competition_key = edition.competition_key AND stage.format = 'stroke'
      AND stage.stage_key = 'championship'
    ORDER BY other.ordinal DESC, stage.sort_order DESC, stage.id DESC
    LIMIT 1;
  ELSE
    RAISE EXCEPTION 'A new stage is a regular-season stage or the championship.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (edition.id, stage_key, stage_label, 'stroke', new_sort, COALESCE(template.rules, default_rules))
  RETURNING * INTO created;
  stage_id := created.id;
  changes := private.results_change('results_stages', created.id, NULL, to_jsonb(created));

  IF template.id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.results_stage_rounds AS round WHERE round.stage_id = template.id
  ) THEN
    INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
    SELECT created.id, round.round_key, round.round_group, round.round_order, round.label
    FROM public.results_stage_rounds AS round
    WHERE round.stage_id = template.id;
  ELSIF p_kind = 'regular' THEN
    INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
    SELECT created.id, week || '-' || game, 'w' || week, (week - 1) * 2 + game, week || '-' || game
    FROM generate_series(1, 4) AS week, generate_series(1, 2) AS game;
  ELSE
    INSERT INTO public.results_stage_rounds (stage_id, round_key, round_group, round_order, label)
    VALUES (created.id, 'sf-1', 'sf', 1, 'SF-1'), (created.id, 'sf-2', 'sf', 2, 'SF-2'),
           (created.id, 'f-1', 'f', 3, 'F-1'), (created.id, 'f-2', 'f', 4, 'F-2');
  END IF;

  -- A regular stage added after the championship goes before it.
  IF p_kind = 'regular' THEN
    SELECT * INTO championship FROM public.results_stages AS stage
    WHERE stage.edition_id = edition.id AND stage.stage_key = 'championship'
    FOR UPDATE;
    IF FOUND AND championship.sort_order <= new_sort THEN
      UPDATE public.results_stages SET sort_order = new_sort + 1
      WHERE id = championship.id
      RETURNING * INTO moved;
      changes := changes || private.results_change('results_stages', moved.id, to_jsonb(championship), to_jsonb(moved));
    END IF;
  END IF;
END;
$$;

-- The next Pro League season, with a blank Stage 1. Published, like every
-- season, but the public page lists it only once Season Configuration reaches
-- it. A season cannot be undone.
CREATE FUNCTION public.results_admin_add_season(p_competition text)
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
  season_number integer;
  changes jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_competition IS DISTINCT FROM 'proleague' THEN
    RAISE EXCEPTION 'Seasons can be added to the Pro League only.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-season:' || p_competition, 0));

  SELECT COALESCE(max(other.edition_key::integer), 0) + 1 INTO season_number
  FROM public.results_editions AS other
  WHERE other.competition_key = p_competition AND other.edition_key ~ '^[0-9]{1,6}$';

  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status, settings)
  VALUES (
    p_competition, season_number::text, 'Season ' || season_number, season_number, 'published',
    '{"championship": {"qualified": []}}'::jsonb
  )
  RETURNING * INTO edition;
  changes := private.results_change('results_editions', edition.id, NULL, to_jsonb(edition));

  SELECT * INTO created FROM private.results_create_stage(edition.id, 'regular');
  changes := changes || created.changes;

  action_id := private.results_admin_log(
    'edition_added', edition, edition.label || ' added with a blank ' || created.stage_label,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'edition_id', edition.id, 'edition_key', edition.edition_key,
    'stage_id', created.stage_id, 'stage_key', created.stage_key
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Another admin added this season at the same moment. Reload to see it.' USING ERRCODE = 'PT409';
END;
$$;

-- The next regular-season stage ('regular') or the championship
-- ('championship') of a Pro League season, with a blank roster. The
-- championship's teams are then chosen, one seed at a time, on its page.
CREATE FUNCTION public.results_admin_add_stage(p_edition_id bigint, p_kind text)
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

-- A championship seed (1 to 4): a team of the season at the seed's team row
-- (4, 9, 14, 19), with the players it had in its most recent regular-season
-- stage of the season. A player already on another team of the championship
-- stays there; a solo player of the championship joins the team.
CREATE FUNCTION public.results_admin_set_championship_seed(p_stage_id bigint, p_seed integer, p_team_id bigint)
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
  source_player public.results_stage_entries%ROWTYPE;
  listed public.results_stage_entries%ROWTYPE;
  entry public.results_stage_entries%ROWTYPE;
  entrant_key text;
  source_stage_id bigint;
  team_slot integer;
  players integer := 0;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR p_team_id IS NULL THEN
    RAISE EXCEPTION 'Stage and team are required.' USING ERRCODE = '22023';
  END IF;
  IF p_seed IS NULL OR p_seed NOT BETWEEN 1 AND 4 THEN
    RAISE EXCEPTION 'A championship seed is 1, 2, 3 or 4.' USING ERRCODE = '22023';
  END IF;
  IF private.results_team_stage_kind(p_stage_id) IS DISTINCT FROM 'championship' THEN
    RAISE EXCEPTION 'Seeds are chosen in a Pro League championship only.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  SELECT * INTO team FROM public.results_teams AS known
  WHERE known.id = p_team_id AND known.edition_id = stage.edition_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose the championship teams from %.', edition.label USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.results_stage_entries AS other
    WHERE other.stage_id = stage.id AND other.team_id = team.id
      AND other.entrant_id IS NULL AND other.from_match_id IS NULL
  ) THEN
    RAISE EXCEPTION '% is already in the championship.', team.name USING ERRCODE = '55000';
  END IF;
  team_slot := 4 + 5 * (p_seed - 1);
  IF EXISTS (
    SELECT 1 FROM public.results_stage_entries AS other
    WHERE other.stage_id = stage.id
      AND ((other.entrant_id IS NULL AND other.seed = p_seed) OR other.slot BETWEEN team_slot AND team_slot + 4)
  ) THEN
    RAISE EXCEPTION 'Seed % already has a team. Reload to see it.', p_seed USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, team_id, slot, seed)
  VALUES (edition.id, stage.id, 'team:' || team.team_key, team.id, team_slot, p_seed)
  RETURNING * INTO team_entry;
  changes := changes || private.results_change('results_stage_entries', team_entry.id, NULL, to_jsonb(team_entry));

  SELECT source.id INTO source_stage_id
  FROM public.results_stages AS source
  JOIN public.results_stage_entries AS other
    ON other.stage_id = source.id AND other.team_id = team.id
   AND other.entrant_id IS NULL AND other.from_match_id IS NULL
  WHERE source.edition_id = edition.id AND source.format = 'stroke'
    AND source.stage_key ~ '^(season|stage-[0-9]+)$'
  ORDER BY source.sort_order DESC, source.id DESC
  LIMIT 1;

  FOR source_player IN
    SELECT * FROM public.results_stage_entries AS other
    WHERE other.stage_id = source_stage_id AND other.team_id = team.id AND other.entrant_id IS NOT NULL
    ORDER BY other.slot NULLS LAST, other.id
  LOOP
    SELECT * INTO listed FROM public.results_stage_entries AS other
    WHERE other.stage_id = stage.id AND other.entrant_id = source_player.entrant_id
    FOR UPDATE;
    IF FOUND THEN
      CONTINUE WHEN listed.team_id IS NOT NULL;
      UPDATE public.results_stage_entries
      SET team_id = team.id, is_captain = source_player.is_captain
      WHERE id = listed.id
      RETURNING * INTO entry;
      changes := changes || private.results_change('results_stage_entries', entry.id, to_jsonb(listed), to_jsonb(entry));
    ELSE
      SELECT known.name_key INTO entrant_key FROM public.results_entrants AS known WHERE known.id = source_player.entrant_id;
      INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id, is_captain)
      VALUES (edition.id, stage.id, 'entrant:' || entrant_key, source_player.entrant_id, team.id, source_player.is_captain)
      RETURNING * INTO entry;
      changes := changes || private.results_change('results_stage_entries', entry.id, NULL, to_jsonb(entry));
    END IF;
    players := players + 1;
  END LOOP;

  action_id := private.results_admin_log(
    'team_added', edition,
    format('%s · %s seed: %s, with %s %s', stage.label, p_seed, team.name, players,
      CASE WHEN players = 1 THEN 'player' ELSE 'players' END),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'team_id', team.id, 'stage_entry_id', team_entry.id,
    'name', team.name, 'seed', p_seed, 'players', players
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This team or seed is already taken. Reload to see the latest teams.' USING ERRCODE = '55000';
END;
$$;

-- ---------------------------------------------------------------------------
-- Championship winners
-- ---------------------------------------------------------------------------

-- Whether a team of a championship has a final-week score for any of its players.
CREATE FUNCTION private.results_team_played_final(p_stage_id bigint, p_team_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.results_stroke_rounds AS round
    JOIN public.results_stage_rounds AS stage_round
      ON stage_round.stage_id = round.stage_id AND stage_round.round_key = round.round_key
    JOIN public.results_stage_entries AS player
      ON player.stage_id = round.stage_id AND player.entrant_id = round.entrant_id
    WHERE round.stage_id = p_stage_id AND stage_round.round_group = 'f' AND player.team_id = p_team_id
  )
$$;

-- Ticks or clears a winner: p_round_group 'sf' for a semifinal (the winner
-- plays the final), 'f' for the final (the champion). A semifinal has one
-- winner, so ticking a team replaces its opponent; the final has one champion,
-- and only a semifinal winner can be it. A winner that has played the final
-- keeps its semifinal win until those scores are cleared.
CREATE FUNCTION public.results_admin_set_championship_winner(
  p_stage_id bigint,
  p_team_id bigint,
  p_round_group text,
  p_won boolean,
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
  saved public.results_editions%ROWTYPE;
  stage public.results_stages%ROWTYPE;
  team_entry public.results_stage_entries%ROWTYPE;
  opponent public.results_stage_entries%ROWTYPE;
  team_name text;
  opponent_name text;
  championship jsonb;
  finalists jsonb;
  champion text;
  summary text;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR p_team_id IS NULL OR p_won IS NULL OR p_round_group IS NULL
    OR p_round_group NOT IN ('sf', 'f') THEN
    RAISE EXCEPTION 'A team, its week (sf or f) and whether it won are required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF private.results_team_stage_kind(p_stage_id) IS DISTINCT FROM 'championship' THEN
    RAISE EXCEPTION 'Winners are chosen in a Pro League championship only.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  SELECT * INTO edition FROM public.results_editions WHERE id = edition.id FOR UPDATE;
  IF edition.row_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION '% changed since it was loaded. Reload before choosing a winner.', edition.label USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO team_entry FROM public.results_stage_entries AS listed
  WHERE listed.stage_id = stage.id AND listed.team_id = p_team_id
    AND listed.entrant_id IS NULL AND listed.from_match_id IS NULL;
  IF NOT FOUND OR team_entry.seed IS NULL OR team_entry.seed NOT BETWEEN 1 AND 4 THEN
    RAISE EXCEPTION 'Only a seeded team of this championship can win.' USING ERRCODE = '22023';
  END IF;
  SELECT name INTO team_name FROM public.results_teams WHERE id = p_team_id;
  SELECT * INTO opponent FROM public.results_stage_entries AS listed
  WHERE listed.stage_id = stage.id AND listed.entrant_id IS NULL AND listed.from_match_id IS NULL
    AND listed.team_id IS NOT NULL AND listed.id <> team_entry.id
    -- Seeds 1 and 4 meet, and 2 and 3.
    AND listed.seed = 5 - team_entry.seed;
  SELECT name INTO opponent_name FROM public.results_teams WHERE id = opponent.team_id;

  championship := CASE WHEN jsonb_typeof(edition.settings->'championship') = 'object'
    THEN edition.settings->'championship' ELSE '{}'::jsonb END;
  finalists := CASE WHEN jsonb_typeof(championship->'finalists') = 'array'
    THEN championship->'finalists' ELSE '[]'::jsonb END;
  champion := championship->>'champion';

  IF p_round_group = 'sf' AND p_won THEN
    IF finalists ? team_name THEN
      RAISE EXCEPTION '% already won its semifinal.', team_name USING ERRCODE = '55000';
    END IF;
    IF opponent_name IS NOT NULL AND finalists ? opponent_name THEN
      IF champion IS NOT DISTINCT FROM opponent_name OR private.results_team_played_final(stage.id, opponent.team_id) THEN
        RAISE EXCEPTION '% has played the final. Clear its final scores and champion before changing this semifinal.', opponent_name
          USING ERRCODE = '55000';
      END IF;
      finalists := finalists - opponent_name;
    END IF;
    finalists := finalists || to_jsonb(team_name);
    summary := format('%s · %s won the semifinal%s', stage.label, team_name,
      CASE WHEN opponent_name IS NOT NULL THEN ' against ' || opponent_name ELSE '' END);
  ELSIF p_round_group = 'sf' THEN
    IF NOT finalists ? team_name THEN
      RAISE EXCEPTION '% has not won its semifinal.', team_name USING ERRCODE = '55000';
    END IF;
    IF champion IS NOT DISTINCT FROM team_name OR private.results_team_played_final(stage.id, p_team_id) THEN
      RAISE EXCEPTION '% has played the final. Clear its final scores and champion before changing this semifinal.', team_name
        USING ERRCODE = '55000';
    END IF;
    finalists := finalists - team_name;
    summary := format('%s · %s no longer won the semifinal', stage.label, team_name);
  ELSIF p_won THEN
    IF NOT finalists ? team_name THEN
      RAISE EXCEPTION 'Only a team that won its semifinal can win the final.' USING ERRCODE = '55000';
    END IF;
    IF champion IS NOT DISTINCT FROM team_name THEN
      RAISE EXCEPTION '% is already the champion.', team_name USING ERRCODE = '55000';
    END IF;
    champion := team_name;
    summary := format('%s · %s won the championship', stage.label, team_name);
  ELSE
    IF champion IS DISTINCT FROM team_name THEN
      RAISE EXCEPTION '% is not the champion.', team_name USING ERRCODE = '55000';
    END IF;
    champion := NULL;
    summary := format('%s · %s is no longer the champion', stage.label, team_name);
  END IF;

  UPDATE public.results_editions
  SET settings = settings || jsonb_build_object(
    'championship', championship || jsonb_build_object('finalists', finalists, 'champion', champion)
  )
  WHERE id = edition.id
  RETURNING * INTO saved;

  action_id := private.results_admin_log(
    'championship_winner', saved, summary,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_editions', saved.id, to_jsonb(edition), to_jsonb(saved))
  );

  RETURN jsonb_build_object('action_id', action_id, 'row_version', saved.row_version);
END;
$$;

-- The semifinal winners of the championships already played: the teams with
-- final-week scores.
UPDATE public.results_editions AS edition
SET settings = edition.settings || jsonb_build_object('championship',
  CASE WHEN jsonb_typeof(edition.settings->'championship') = 'object' THEN edition.settings->'championship' ELSE '{}'::jsonb END
  || jsonb_build_object('finalists', played.names))
FROM (
  SELECT stage.edition_id, jsonb_agg(team.name ORDER BY team_entry.seed, team_entry.slot) AS names
  FROM public.results_stages AS stage
  JOIN public.results_editions AS owner ON owner.id = stage.edition_id AND owner.competition_key = 'proleague'
  JOIN public.results_stage_entries AS team_entry
    ON team_entry.stage_id = stage.id AND team_entry.entrant_id IS NULL
   AND team_entry.from_match_id IS NULL AND team_entry.team_id IS NOT NULL
  JOIN public.results_teams AS team ON team.id = team_entry.team_id
  WHERE stage.stage_key = 'championship' AND stage.format = 'stroke'
    AND private.results_team_played_final(stage.id, team.id)
  GROUP BY stage.edition_id
) AS played
WHERE edition.id = played.edition_id
  AND NOT COALESCE(edition.settings->'championship' ? 'finalists', false);

-- ---------------------------------------------------------------------------
-- Teams in one stage
-- ---------------------------------------------------------------------------

-- Create team: a team in this stage only. A team of the same name already in
-- the season is reused; otherwise the season gains the team.
CREATE FUNCTION public.results_admin_add_stage_team(p_stage_id bigint, p_name text)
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
  entry public.results_stage_entries%ROWTYPE;
  block record;
  stage_kind text;
  clean_name text := btrim(pg_catalog.regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  new_team boolean := false;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL THEN
    RAISE EXCEPTION 'Stage is required.' USING ERRCODE = '22023';
  END IF;
  IF clean_name = '' OR length(clean_name) > 60 OR clean_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'A team name of 1 to 60 characters is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  stage_kind := private.results_team_stage_kind(p_stage_id);
  IF NOT FOUND OR stage_kind IS NULL THEN
    RAISE EXCEPTION 'Teams can be added to Pro League season stages only.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  SELECT * INTO team FROM public.results_teams AS known
  WHERE known.edition_id = stage.edition_id AND known.team_key = lower(clean_name)
  FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (
      SELECT 1 FROM public.results_stage_entries AS listed
      WHERE listed.stage_id = stage.id AND listed.team_id = team.id
        AND listed.entrant_id IS NULL AND listed.from_match_id IS NULL
    ) THEN
      RAISE EXCEPTION '% is already in %.', team.name, stage.label USING ERRCODE = '55000';
    END IF;
  ELSE
    INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
    VALUES (
      stage.edition_id, lower(clean_name), clean_name,
      (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_teams AS other
       WHERE other.edition_id = stage.edition_id)
    )
    RETURNING * INTO team;
    new_team := true;
    changes := changes || private.results_change('results_teams', team.id, NULL, to_jsonb(team));
  END IF;

  SELECT * INTO block FROM private.results_free_team_block(stage.id, stage_kind);
  IF block.slot IS NULL THEN
    RAISE EXCEPTION '% has no room for another team.', stage.label USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, team_id, slot, seed)
  VALUES (stage.edition_id, stage.id, 'team:' || team.team_key, team.id, block.slot, block.seed)
  RETURNING * INTO entry;
  changes := changes || private.results_change('results_stage_entries', entry.id, NULL, to_jsonb(entry));

  action_id := private.results_admin_log(
    'team_added', edition,
    stage.label || ' · ' || team.name || CASE WHEN new_team THEN ' created' ELSE ' added' END,
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'team_id', team.id, 'stage_entry_id', entry.id,
    'name', team.name, 'row_version', entry.row_version
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This team is already in this stage. Reload to see the latest teams.' USING ERRCODE = '55000';
END;
$$;

-- Remove team: the team leaves this stage only. Its players stay in the stage,
-- with their scores, as solo players; the season keeps the team.
CREATE FUNCTION public.results_admin_remove_stage_team(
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

-- ---------------------------------------------------------------------------
-- Import teams from the most recent earlier stage
-- ---------------------------------------------------------------------------

-- One row per player of each team in the source stage (a team without
-- players has one row with no player), with what the target stage already
-- holds. The source is the most recent earlier Pro League regular-season stage
-- with teams: in this season before this stage, or in an earlier season. A
-- regular-season stage takes every team; the championship takes the rosters
-- of the teams already in it.
CREATE FUNCTION private.results_team_import_plan(p_stage_id bigint)
RETURNS TABLE (
  source_stage_id bigint,
  team_key text,
  team_name text,
  team_slot integer,
  team_id bigint,
  team_listed boolean,
  name_key text,
  display_name text,
  discord_user_id text,
  is_captain boolean,
  player_slot integer,
  entrant_id bigint,
  entry_id bigint,
  current_team_id bigint
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH target AS (
    SELECT stage.id, stage.edition_id, stage.sort_order, edition.competition_key, edition.ordinal,
           private.results_team_stage_kind(stage.id) AS kind
    FROM public.results_stages AS stage
    JOIN public.results_editions AS edition ON edition.id = stage.edition_id
    WHERE stage.id = p_stage_id
  ),
  source AS (
    SELECT candidate.id
    FROM target
    CROSS JOIN public.results_stages AS candidate
    JOIN public.results_editions AS candidate_edition ON candidate_edition.id = candidate.edition_id
    WHERE target.kind IS NOT NULL
      AND candidate_edition.competition_key = target.competition_key
      AND candidate.format = 'stroke'
      AND candidate.stage_key ~ '^(season|stage-[0-9]+)$'
      AND candidate.id <> target.id
      AND (
        candidate_edition.ordinal < target.ordinal
        OR (candidate.edition_id = target.edition_id AND candidate.sort_order < target.sort_order)
      )
      AND EXISTS (
        SELECT 1 FROM public.results_stage_entries AS listed
        WHERE listed.stage_id = candidate.id AND listed.entrant_id IS NULL
          AND listed.from_match_id IS NULL AND listed.team_id IS NOT NULL
      )
    ORDER BY candidate_edition.ordinal DESC, candidate.sort_order DESC, candidate.id DESC
    LIMIT 1
  ),
  source_team AS (
    SELECT source.id AS stage_id, team.id, team.team_key, team.name, listed.slot
    FROM source
    JOIN public.results_stage_entries AS listed
      ON listed.stage_id = source.id AND listed.entrant_id IS NULL
     AND listed.from_match_id IS NULL AND listed.team_id IS NOT NULL
    JOIN public.results_teams AS team ON team.id = listed.team_id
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
$$;

-- What Import teams would do to a stage, for the editor to confirm.
CREATE FUNCTION public.results_admin_stage_team_import_preview(p_stage_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  stage_kind text;
  source_id bigint;
BEGIN
  PERFORM 1 FROM private.require_admin_actor();

  stage_kind := private.results_team_stage_kind(p_stage_id);
  IF stage_kind IS NULL THEN
    RAISE EXCEPTION 'Teams can be imported into Pro League season stages only.' USING ERRCODE = '22023';
  END IF;

  SELECT plan.source_stage_id INTO source_id FROM private.results_team_import_plan(p_stage_id) AS plan LIMIT 1;

  RETURN jsonb_build_object(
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
      SELECT jsonb_agg(jsonb_build_object(
        'name', plan.display_name,
        'team', plan.team_name,
        'captain', plan.is_captain,
        'action', CASE
          WHEN plan.entry_id IS NULL THEN 'add'
          WHEN plan.team_id IS NULL OR plan.current_team_id IS DISTINCT FROM plan.team_id THEN 'move'
          ELSE 'keep'
        END
      ) ORDER BY plan.team_slot, plan.player_slot)
      FROM private.results_team_import_plan(p_stage_id) AS plan
      WHERE plan.name_key IS NOT NULL
    ), '[]'::jsonb)
  );
END;
$$;

-- Import teams: brings the plan above into the stage. p_source_stage_id is the
-- stage the preview named, so a changed source is refused rather than applied.
CREATE FUNCTION public.results_admin_import_stage_teams(p_stage_id bigint, p_source_stage_id bigint)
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
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  SELECT listed.source_stage_id INTO planned_source FROM private.results_team_import_plan(stage.id) AS listed LIMIT 1;
  IF planned_source IS NULL THEN
    RAISE EXCEPTION '%', CASE WHEN stage_kind = 'championship'
      THEN 'Create the championship teams before importing their players.'
      ELSE 'There is no earlier stage with teams to import from.' END
      USING ERRCODE = '55000';
  END IF;
  IF planned_source <> p_source_stage_id THEN
    RAISE EXCEPTION 'The stage to import from changed. Reload before importing.' USING ERRCODE = 'PT409';
  END IF;
  SELECT * INTO source_stage FROM public.results_stages WHERE id = planned_source;
  SELECT * INTO source_edition FROM public.results_editions WHERE id = source_stage.edition_id;

  -- Teams first, in the order the source lists them.
  FOR plan IN
    SELECT DISTINCT listed.team_key, listed.team_name, listed.team_slot, listed.team_id, listed.team_listed
    FROM private.results_team_import_plan(stage.id) AS listed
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

  -- Then each team's players: added to the stage, or moved onto the team.
  FOR plan IN
    SELECT * FROM private.results_team_import_plan(stage.id) AS listed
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
    SELECT * FROM private.results_team_import_plan(stage.id) AS listed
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
          ELSE players_moved || ' players moved onto their teams' END
      ], ', ')),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    team_changes || team_entry_changes || entrant_changes || player_changes
  );

  RETURN jsonb_build_object(
    'action_id', action_id, 'teams_added', teams_added,
    'players_added', players_added, 'players_moved', players_moved
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This stage changed while importing. Reload and try again.' USING ERRCODE = 'PT409';
END;
$$;

-- ---------------------------------------------------------------------------
-- Undo: stages, teams, removed team entries and player rows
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
  IF target.action_type = 'edition_added' THEN
    RAISE EXCEPTION 'Adding a season cannot be undone.' USING ERRCODE = '55000';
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
            completed_at = (before_row->>'completed_at')::timestamp with time zone,
            -- Championship winners live in the settings.
            settings = COALESCE(before_row->'settings', ed.settings)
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
          UPDATE public.results_stages AS stage
          SET sort_order = (before_row->>'sort_order')::integer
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
-- Edit roster: a Discord server member onto a team in one stage
-- ---------------------------------------------------------------------------

-- The player a Discord server member plays as in one Pro League season: the
-- season's player already mapped to them. Otherwise the player named by the
-- member's Pro League name (their latest league alias), or by their server
-- name, created if the season has no player with that name; a server name is
-- then mapped to the member, as results_admin_map_player maps it. Returns the
-- logged changes; the caller logs them.
CREATE FUNCTION private.results_member_entrant(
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

-- Edit roster: the member's player in this season (private.results_member_entrant) joins
-- the team: added to the stage, or moved from the solo players or another
-- team. One logged action, so one undo reverses it.
CREATE FUNCTION public.results_admin_add_team_member(p_stage_id bigint, p_team_id bigint, p_discord_user_id text)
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
  member public.discord_guild_members%ROWTYPE;
  resolved record;
  entrant public.results_entrants%ROWTYPE;
  entry public.results_stage_entries%ROWTYPE;
  before_entry public.results_stage_entries%ROWTYPE;
  changes jsonb;
  outcome text;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL OR p_team_id IS NULL THEN
    RAISE EXCEPTION 'Stage and team are required.' USING ERRCODE = '22023';
  END IF;
  IF p_discord_user_id IS NULL OR p_discord_user_id !~ '^[0-9]{5,25}$' THEN
    RAISE EXCEPTION 'A Discord user ID is 5 to 25 digits.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR private.results_team_stage_kind(stage.id) IS NULL THEN
    RAISE EXCEPTION 'Rosters are edited in a Pro League stage only.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  SELECT * INTO team FROM public.results_teams WHERE id = p_team_id AND edition_id = stage.edition_id;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.results_stage_entries AS listed
    WHERE listed.stage_id = stage.id AND listed.team_id = team.id
      AND listed.entrant_id IS NULL AND listed.from_match_id IS NULL
  ) THEN
    RAISE EXCEPTION 'That team is not in %.', stage.label USING ERRCODE = '22023';
  END IF;

  member := private.results_discord_member(p_discord_user_id);
  IF member.discord_user_id IS NULL OR NOT member.is_current_member OR member.is_bot THEN
    RAISE EXCEPTION 'That Discord user is not a member of the server.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO resolved FROM private.results_member_entrant(edition, member);
  changes := resolved.changes;
  SELECT * INTO entrant FROM public.results_entrants WHERE id = resolved.entrant_id;

  SELECT * INTO before_entry FROM public.results_stage_entries AS listed
  WHERE listed.stage_id = stage.id AND listed.entrant_id = entrant.id
  FOR UPDATE;
  IF FOUND THEN
    IF before_entry.team_id = team.id THEN
      RAISE EXCEPTION '% is already on %.', entrant.display_name, team.name USING ERRCODE = '55000';
    END IF;
    UPDATE public.results_stage_entries SET team_id = team.id WHERE id = before_entry.id
    RETURNING * INTO entry;
    changes := changes || private.results_change('results_stage_entries', entry.id, to_jsonb(before_entry), to_jsonb(entry));
    outcome := CASE WHEN before_entry.team_id IS NULL THEN 'moved from the solo players' ELSE 'moved from another team' END;
  ELSE
    INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id)
    VALUES (stage.edition_id, stage.id, 'entrant:' || entrant.name_key, entrant.id, team.id)
    RETURNING * INTO entry;
    changes := changes || private.results_change('results_stage_entries', entry.id, NULL, to_jsonb(entry));
    outcome := 'added';
  END IF;

  action_id := private.results_admin_log(
    'stage_entry_added', edition,
    format('%s · %s (@%s) %s to %s', stage.label, entrant.display_name, member.username, outcome, team.name),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );
  RETURN jsonb_build_object(
    'action_id', action_id, 'entrant_id', entrant.id, 'stage_entry_id', entry.id,
    'display_name', entrant.display_name, 'moved', before_entry.id IS NOT NULL
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This roster changed at the same moment. Reload to see the latest players.' USING ERRCODE = 'PT409';
END;
$$;

-- ---------------------------------------------------------------------------
-- Add player: Discord server members into a regular-season stage
-- ---------------------------------------------------------------------------

-- Each member's player in this season (private.results_member_entrant) joins
-- the stage as a solo player. A member whose player is already in the stage
-- is refused, and so is the whole addition. One logged action, so one undo
-- reverses it.
CREATE FUNCTION public.results_admin_add_stage_members(p_stage_id bigint, p_discord_user_ids text[])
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
  member public.discord_guild_members%ROWTYPE;
  resolved record;
  entrant public.results_entrants%ROWTYPE;
  entry public.results_stage_entries%ROWTYPE;
  member_id text;
  changes jsonb := '[]'::jsonb;
  added text[] := ARRAY[]::text[];
  names jsonb := '[]'::jsonb;
  entrants jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_stage_id IS NULL THEN
    RAISE EXCEPTION 'Stage is required.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(p_discord_user_ids), 0) NOT BETWEEN 1 AND 20
    OR array_position(p_discord_user_ids, NULL) IS NOT NULL
    OR (SELECT count(DISTINCT chosen) FROM unnest(p_discord_user_ids) AS chosen) <> cardinality(p_discord_user_ids)
    OR EXISTS (SELECT 1 FROM unnest(p_discord_user_ids) AS chosen WHERE chosen !~ '^[0-9]{5,25}$') THEN
    RAISE EXCEPTION 'Choose 1 to 20 different server members.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO stage FROM public.results_stages WHERE id = p_stage_id;
  IF NOT FOUND OR private.results_team_stage_kind(stage.id) IS DISTINCT FROM 'regular' THEN
    RAISE EXCEPTION 'Server members are added to a Pro League regular-season stage only.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(stage.edition_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-stroke-stage:' || stage.id, 0));

  FOREACH member_id IN ARRAY p_discord_user_ids LOOP
    member := private.results_discord_member(member_id);
    IF member.discord_user_id IS NULL OR NOT member.is_current_member OR member.is_bot THEN
      RAISE EXCEPTION 'That Discord user is not a member of the server.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO resolved FROM private.results_member_entrant(edition, member);
    changes := changes || resolved.changes;
    SELECT * INTO entrant FROM public.results_entrants WHERE id = resolved.entrant_id;
    IF EXISTS (
      SELECT 1 FROM public.results_stage_entries AS listed
      WHERE listed.stage_id = stage.id AND listed.entrant_id = entrant.id
    ) THEN
      RAISE EXCEPTION '% is already in %.', entrant.display_name, stage.label USING ERRCODE = '55000';
    END IF;
    INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id)
    VALUES (stage.edition_id, stage.id, 'entrant:' || entrant.name_key, entrant.id)
    RETURNING * INTO entry;
    changes := changes || private.results_change('results_stage_entries', entry.id, NULL, to_jsonb(entry));
    added := array_append(added, format('%s (@%s)', entrant.display_name, member.username));
    names := names || to_jsonb(entrant.display_name);
    entrants := entrants || jsonb_build_object('discord_user_id', member.discord_user_id, 'entrant_id', entrant.id);
  END LOOP;

  action_id := private.results_admin_log(
    'stage_entry_added', edition,
    format('%s · %s added', stage.label, array_to_string(added, ', ')),
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );
  -- Each member's player, so the editor can save the scores typed for them.
  RETURN jsonb_build_object('action_id', action_id, 'players', names, 'entrants', entrants);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This stage changed at the same moment. Reload to see the latest players.' USING ERRCODE = 'PT409';
END;
$$;

-- ---------------------------------------------------------------------------
-- Grants: authenticated may call; each function refuses a non-admin itself.
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION private.results_team_stage_kind(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_free_team_block(bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_place_stage_player() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_create_stage(bigint, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.results_team_import_plan(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_admin_add_season(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_add_stage(bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_set_championship_seed(bigint, integer, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.results_team_played_final(bigint, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_admin_set_championship_winner(bigint, bigint, text, boolean, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_add_stage_team(bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_remove_stage_team(bigint, bigint, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_stage_team_import_preview(bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_import_stage_teams(bigint, bigint) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.results_member_entrant(public.results_editions, public.discord_guild_members) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.results_admin_add_team_member(bigint, bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_add_stage_members(bigint, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_add_season(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_add_stage(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_championship_seed(bigint, integer, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_set_championship_winner(bigint, bigint, text, boolean, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_add_stage_team(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_remove_stage_team(bigint, bigint, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_stage_team_import_preview(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_import_stage_teams(bigint, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_add_team_member(bigint, bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_add_stage_members(bigint, text[]) TO authenticated;
