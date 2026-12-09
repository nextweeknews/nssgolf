-- Results editor: World Cup rosters.
--
--   results_admin_add_world_cup_team  creates a team in a World Cup year: its
--                                     name, its flag and its two players,
--                                     each a Discord server member
--   results_admin_world_cup_rosters   lists a year's teams, flags and players
--   results_admin_add_world_cup_year  adds the next World Cup year as a
--                                     draft, so its rosters can be built
--                                     before it is played
--
-- The editor's Rosters tab lists a year's teams from the stored results (for
-- 2026, the teams of the 2026 import) and creates new ones here. A team is
-- made whole, with both players, so a roster never stands half built; there
-- is no swap or removal of players. A created team is undone from the action
-- logs (team_added), which removes the team and its two players while nothing
-- else refers to them. Adding a year cannot be undone, as for a Pro League
-- season, and the year stays a draft, hidden from the public pages.
--
-- Each player is stored as the 2026 import stores them: linked by Discord
-- user ID, with their Discord username as the fallback name (the pages show
-- the member's server name and avatar). A member already playing in the
-- year, a bot, or someone no longer in the server is refused.
--
-- Refusals an admin can act on use PT422, which PostgREST passes to the
-- editor with the message.
--
-- Additive: no existing function, payload or table changes.

CREATE FUNCTION public.results_admin_add_world_cup_team(
  p_edition_id bigint,
  p_name text,
  p_flag text,
  p_discord_user_ids text[]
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
  team public.results_teams%ROWTYPE;
  entrant public.results_entrants%ROWTYPE;
  member public.discord_guild_members%ROWTYPE;
  clean_name text := btrim(pg_catalog.regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  clean_flag text := lower(btrim(COALESCE(p_flag, '')));
  player_id text;
  player_name text;
  player_names text[] := ARRAY[]::text[];
  taken_by text;
  changes jsonb := '[]'::jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();

  IF p_edition_id IS NULL THEN
    RAISE EXCEPTION 'Year is required.' USING ERRCODE = '22023';
  END IF;
  IF clean_name = '' OR length(clean_name) > 60 OR clean_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'A team name of 1 to 60 characters is required.' USING ERRCODE = 'PT422';
  END IF;
  IF clean_flag !~ '^[a-z]{2}(-[a-z]{3})?$' THEN
    RAISE EXCEPTION 'Choose the team''s flag.' USING ERRCODE = 'PT422';
  END IF;
  IF p_discord_user_ids IS NULL OR cardinality(p_discord_user_ids) <> 2
    OR array_position(p_discord_user_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'A World Cup team has two players.' USING ERRCODE = 'PT422';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_discord_user_ids) AS listed(id) WHERE listed.id !~ '^[0-9]{5,25}$') THEN
    RAISE EXCEPTION 'A Discord user ID is 5 to 25 digits.' USING ERRCODE = '22023';
  END IF;
  IF p_discord_user_ids[1] = p_discord_user_ids[2] THEN
    RAISE EXCEPTION 'Choose two different players.' USING ERRCODE = 'PT422';
  END IF;

  SELECT * INTO edition FROM public.results_editions WHERE id = p_edition_id;
  IF NOT FOUND OR edition.competition_key <> 'worldcup' THEN
    RAISE EXCEPTION 'Rosters are created for a World Cup year only.' USING ERRCODE = '22023';
  END IF;
  edition := private.results_admin_edition_for_edit(p_edition_id);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-world-cup-roster:' || edition.id, 0));

  IF EXISTS (
    SELECT 1 FROM public.results_teams AS known
    WHERE known.edition_id = edition.id AND known.team_key = lower(clean_name)
  ) THEN
    RAISE EXCEPTION '% is already a team in %.', clean_name, edition.label USING ERRCODE = 'PT422';
  END IF;

  FOREACH player_id IN ARRAY p_discord_user_ids LOOP
    member := private.results_discord_member(player_id);
    IF member.discord_user_id IS NULL OR NOT member.is_current_member OR member.is_bot THEN
      RAISE EXCEPTION 'A chosen player is not a member of the server.' USING ERRCODE = 'PT422';
    END IF;
    player_name := btrim(pg_catalog.regexp_replace(COALESCE(NULLIF(btrim(member.username), ''), member.display_name, ''), '[[:cntrl:][:space:]]+', ' ', 'g'));
    IF player_name = '' OR length(player_name) > 64 THEN
      RAISE EXCEPTION '%''s Discord name cannot be stored as a player name.', COALESCE(member.display_name, 'A chosen player')
        USING ERRCODE = 'PT422';
    END IF;
    SELECT COALESCE(on_team.name, 'no team') INTO taken_by
    FROM public.results_entrants AS known
    LEFT JOIN public.results_teams AS on_team ON on_team.id = known.team_id
    WHERE known.edition_id = edition.id
      AND (known.discord_user_id = member.discord_user_id OR known.name_key = lower(player_name))
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '% already has a place in % (%).', COALESCE(member.display_name, player_name), edition.label, taken_by
        USING ERRCODE = 'PT422';
    END IF;
    player_names := player_names || player_name;
  END LOOP;

  INSERT INTO public.results_teams (edition_id, team_key, name, sort_order, details)
  VALUES (
    edition.id, lower(clean_name), clean_name,
    (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_teams AS other WHERE other.edition_id = edition.id),
    jsonb_build_object('flag', clean_flag)
  )
  RETURNING * INTO team;
  changes := changes || private.results_change('results_teams', team.id, NULL, to_jsonb(team));

  FOR i IN 1..2 LOOP
    INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, team_id, sort_order)
    VALUES (
      edition.id, lower(player_names[i]), player_names[i], p_discord_user_ids[i], team.id,
      (SELECT COALESCE(max(other.sort_order), 0) + 1 FROM public.results_entrants AS other WHERE other.edition_id = edition.id)
    )
    RETURNING * INTO entrant;
    changes := changes || private.results_change('results_entrants', entrant.id, NULL, to_jsonb(entrant));
  END LOOP;

  action_id := private.results_admin_log(
    'team_added', edition, edition.label || ' · ' || team.name || ' created with 2 players',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username, changes
  );

  RETURN jsonb_build_object('action_id', action_id, 'team_id', team.id, 'name', team.name);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This roster changed at the same moment. Reload to see the latest teams.' USING ERRCODE = 'PT409';
END;
$$;

-- Add year: the year after the latest World Cup, as a draft with no stages.
CREATE FUNCTION public.results_admin_add_world_cup_year()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor record;
  edition public.results_editions%ROWTYPE;
  next_year integer;
  action_id uuid;
BEGIN
  SELECT * INTO actor FROM private.require_admin_actor();
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('results-add-season:worldcup', 0));

  SELECT COALESCE(max(other.edition_key::integer), 0) + 1 INTO next_year
  FROM public.results_editions AS other
  WHERE other.competition_key = 'worldcup' AND other.edition_key ~ '^[0-9]{4}$';
  IF next_year < 2000 OR next_year > 9999 THEN
    RAISE EXCEPTION 'The next World Cup year cannot be worked out.' USING ERRCODE = 'PT422';
  END IF;

  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('worldcup', next_year::text, next_year::text, next_year, 'draft')
  RETURNING * INTO edition;

  action_id := private.results_admin_log(
    'edition_added', edition, edition.label || ' added as a draft',
    actor.actor_user_id, actor.actor_discord_user_id, actor.actor_username,
    private.results_change('results_editions', edition.id, NULL, to_jsonb(edition))
  );

  RETURN jsonb_build_object('action_id', action_id, 'edition_id', edition.id, 'edition_key', edition.edition_key);
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'Another admin added this year at the same moment. Reload to see it.' USING ERRCODE = 'PT409';
END;
$$;

-- The Rosters tab: every team of a World Cup year in its order, with its
-- stored flag (null for a year imported without one) and its players.
CREATE FUNCTION public.results_admin_world_cup_rosters(p_edition_id bigint)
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

  SELECT * INTO ed FROM public.results_editions WHERE id = p_edition_id AND deleted_at IS NULL;
  IF NOT FOUND OR ed.competition_key <> 'worldcup' THEN
    RAISE EXCEPTION 'Unknown World Cup year.' USING ERRCODE = '22023';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', team.id, 'name', team.name, 'flag', NULLIF(team.details->>'flag', ''),
      'players', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'entrant_id', entrant.id, 'display_name', entrant.display_name, 'discord_user_id', entrant.discord_user_id
        ) ORDER BY entrant.sort_order, entrant.id)
        FROM public.results_entrants AS entrant
        WHERE entrant.edition_id = ed.id AND entrant.team_id = team.id
      ), '[]'::jsonb)
    ) ORDER BY team.sort_order, team.id)
    FROM public.results_teams AS team
    WHERE team.edition_id = ed.id
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.results_admin_world_cup_rosters(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_world_cup_rosters(bigint) TO authenticated;
REVOKE ALL ON FUNCTION public.results_admin_add_world_cup_team(bigint, text, text, text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.results_admin_add_world_cup_year() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.results_admin_add_world_cup_team(bigint, text, text, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.results_admin_add_world_cup_year() TO authenticated;
