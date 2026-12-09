\set ON_ERROR_STOP on
\echo 1..5

-- World Cup rosters: the editor's Rosters tab reads a year's teams, adds the
-- next year as a draft and creates two-player teams. The signed-in users are
-- the local fixture users created by npm run dev:reset (Avery Admin holds the
-- Discord administrator role, Parker Player does not); the extra server
-- members below are invented. The whole file runs in one transaction that is
-- rolled back.

BEGIN;

INSERT INTO public.discord_guild_members (
  guild_id, discord_user_id, username, global_name, display_name, is_bot, is_current_member, last_scanned_at
)
VALUES
  ('980000000000000001', '990000000000000011', 'local-ace', 'Ace Archer', 'Ace Archer', false, true, '2026-08-24T00:00:00Z'),
  ('980000000000000001', '990000000000000012', 'local-birdie', 'Birdie Brook', 'Birdie Brook', false, true, '2026-08-24T00:00:00Z'),
  ('980000000000000001', '990000000000000013', 'local-bot', 'Score Bot', 'Score Bot', true, true, '2026-08-24T00:00:00Z'),
  ('980000000000000001', '990000000000000014', 'local-former', 'Former Fran', 'Former Fran', false, false, '2026-08-24T00:00:00Z'),
  -- A stand-in server member for a USA 1 player of the 2026 import.
  ('980000000000000001', '1060731947812388915', 'local-usa', 'Una Usa', 'Una Usa', false, true, '2026-08-24T00:00:00Z');

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000c001', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000c002', '10000000-0000-4000-8000-000000000002');

CREATE FUNCTION pg_temp.login(p_user uuid, p_session uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claim.session_id', p_session::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'session_id', p_session, 'role', 'authenticated')::text, true);
END;
$$;

CREATE FUNCTION pg_temp.call(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  result jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  EXECUTE p_sql INTO result;
  RESET ROLE;
  RETURN result;
END;
$$;

CREATE FUNCTION pg_temp.refused(p_sql text, p_state text, p_label text, p_message text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  got text := 'no error';
  message text;
BEGIN
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    got := SQLSTATE;
    message := SQLERRM;
  END;
  RESET ROLE;
  IF got IS DISTINCT FROM p_state THEN
    RAISE EXCEPTION '%: expected SQLSTATE %, got % (%)', p_label, p_state, got, message;
  END IF;
  IF p_message IS NOT NULL AND strpos(message, p_message) = 0 THEN
    RAISE EXCEPTION '%: expected message containing %, got %', p_label, p_message, message;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.edition(p_competition text, p_key text) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT id FROM public.results_editions WHERE competition_key = p_competition AND edition_key = p_key);

CREATE FUNCTION pg_temp.add_team(p_edition bigint, p_name text, p_flag text, p_first text, p_second text) RETURNS text LANGUAGE sql
RETURN format('SELECT public.results_admin_add_world_cup_team(%s, %L, %L, ARRAY[%L, %L]::text[])',
  p_edition, p_name, p_flag, p_first, p_second);

-- ---------------------------------------------------------------------------
-- 1. Grants and admin only
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.results_admin_add_world_cup_team(bigint, text, text, text[])',
    'public.results_admin_add_world_cup_year()',
    'public.results_admin_world_cup_rosters(bigint)'
  ] LOOP
    IF has_function_privilege('anon', fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION '% grants are wrong', fn;
    END IF;
  END LOOP;

  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000c002');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_world_cup_rosters(%s)', pg_temp.edition('worldcup', '2026')), '42501', 'non-admin read');
  PERFORM pg_temp.refused('SELECT public.results_admin_add_world_cup_year()', '42501', 'non-admin year');
  PERFORM pg_temp.refused(pg_temp.add_team(pg_temp.edition('worldcup', '2026'), 'Japan 1', 'jp',
    '990000000000000011', '990000000000000012'), '42501', 'non-admin team');
  IF EXISTS (SELECT 1 FROM public.results_teams WHERE team_key = 'japan 1') THEN
    RAISE EXCEPTION 'a non-admin created a team';
  END IF;
END;
$$;
\echo ok 1 - only an admin reads rosters, adds a year or creates a team

-- ---------------------------------------------------------------------------
-- 2. The 2026 rosters as the Rosters tab reads them
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  rosters jsonb;
  usa jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');
  rosters := pg_temp.call(format('SELECT public.results_admin_world_cup_rosters(%s)', pg_temp.edition('worldcup', '2026')));
  IF jsonb_array_length(rosters) <> 24 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(rosters) AS team
    WHERE team->>'flag' IS NULL OR jsonb_array_length(team->'players') <> 2
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(team->'players') AS player
                 WHERE player->>'discord_user_id' !~ '^[0-9]{17,20}$')
  ) THEN
    RAISE EXCEPTION 'expected 24 flagged two-player teams, got %', rosters;
  END IF;
  SELECT team INTO usa FROM jsonb_array_elements(rosters) AS team WHERE team->>'name' = 'USA 1';
  IF usa->>'flag' <> 'us' OR usa->'players'->0->>'discord_user_id' <> '1060731947812388915'
    OR usa->'players'->1->>'discord_user_id' <> '1201659929421959222' THEN
    RAISE EXCEPTION 'USA 1 is not read as stored: %', usa;
  END IF;
  -- Years imported before flags were stored read without one.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(pg_temp.call(format('SELECT public.results_admin_world_cup_rosters(%s)',
      pg_temp.edition('worldcup', '2025')))) AS team WHERE team->>'flag' IS NOT NULL
  ) THEN
    RAISE EXCEPTION '2025 teams should have no stored flag';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_world_cup_rosters(%s)',
    (SELECT id FROM public.results_editions WHERE competition_key = 'proleague' LIMIT 1)), '22023', 'not a World Cup');
END;
$$;
\echo ok 2 - the Rosters tab reads each 2026 team with its flag and two players

-- ---------------------------------------------------------------------------
-- 3. The next year, as a draft
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  added public.results_editions%ROWTYPE;
  log private.results_admin_action_logs%ROWTYPE;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');
  saved := pg_temp.call('SELECT public.results_admin_add_world_cup_year()');
  SELECT * INTO added FROM public.results_editions WHERE id = (saved->>'edition_id')::bigint;
  IF added.edition_key <> '2027' OR added.label <> '2027' OR added.ordinal <> 2027 OR added.status <> 'draft'
    OR EXISTS (SELECT 1 FROM public.results_stages WHERE edition_id = added.id) THEN
    RAISE EXCEPTION 'expected a draft 2027 with no stages, got %', to_jsonb(added);
  END IF;
  SELECT * INTO log FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log.action_type <> 'edition_added' OR log.edition_id <> added.id THEN
    RAISE EXCEPTION 'adding the year was not logged';
  END IF;
  -- A draft stays off the public read.
  SET LOCAL ROLE anon;
  IF public.published_tournament_results('worldcup', '2027') IS NOT NULL THEN
    RAISE EXCEPTION 'a draft year is public';
  END IF;
  RESET ROLE;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', saved->>'action_id'), '55000', 'undo adding a year');
END;
$$;
\echo ok 3 - an admin adds the next World Cup year as a logged draft that stays private

-- ---------------------------------------------------------------------------
-- 4. Creating a team, and the teams that are refused
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_year bigint := pg_temp.edition('worldcup', '2027');
  saved jsonb;
  team public.results_teams%ROWTYPE;
  log private.results_admin_action_logs%ROWTYPE;
  rosters jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');

  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_world_cup_team(%s, %L, %L, ARRAY[%L]::text[])',
    v_year, 'Japan 1', 'jp', '990000000000000011'), 'PT422', 'one player', 'two players');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'Japan 1', 'jp', '990000000000000011', '990000000000000011'),
    'PT422', 'same player twice', 'two different players');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'Japan 1', 'japan', '990000000000000011', '990000000000000012'),
    'PT422', 'bad flag', 'flag');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, '   ', 'jp', '990000000000000011', '990000000000000012'),
    'PT422', 'blank name', 'team name');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'Japan 1', 'jp', '990000000000000011', '990000000000000013'),
    'PT422', 'bot', 'not a member');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'Japan 1', 'jp', '990000000000000014', '990000000000000012'),
    'PT422', 'former member', 'not a member');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'Japan 1', 'jp', '990000000000000011', 'not-an-id'),
    '22023', 'bad Discord ID');
  PERFORM pg_temp.refused(pg_temp.add_team((SELECT id FROM public.results_editions WHERE competition_key = 'proleague' LIMIT 1),
    'Japan 1', 'jp', '990000000000000011', '990000000000000012'), '22023', 'not a World Cup', 'World Cup');
  -- A 2026 player already has a place in 2026.
  PERFORM pg_temp.refused(pg_temp.add_team(pg_temp.edition('worldcup', '2026'), 'Japan 1', 'jp',
    '1060731947812388915', '990000000000000012'), 'PT422', 'already playing', 'already has a place in 2026 (USA 1)');
  IF EXISTS (SELECT 1 FROM public.results_teams WHERE team_key = 'japan 1') THEN
    RAISE EXCEPTION 'a refused team was created';
  END IF;

  saved := pg_temp.call(pg_temp.add_team(v_year, '  Japan   1 ', 'JP', '990000000000000011', '990000000000000012'));
  SELECT * INTO team FROM public.results_teams WHERE id = (saved->>'team_id')::bigint;
  IF team.edition_id <> v_year OR team.name <> 'Japan 1' OR team.team_key <> 'japan 1' OR team.details->>'flag' <> 'jp' THEN
    RAISE EXCEPTION 'the team was not stored as entered: %', to_jsonb(team);
  END IF;
  IF (SELECT array_agg(display_name || ':' || discord_user_id ORDER BY sort_order)
      FROM public.results_entrants WHERE team_id = team.id)
     IS DISTINCT FROM ARRAY['local-ace:990000000000000011', 'local-birdie:990000000000000012'] THEN
    RAISE EXCEPTION 'the players were not stored by Discord ID and username';
  END IF;
  SELECT * INTO log FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log.action_type <> 'team_added' OR jsonb_array_length(log.changes) <> 3 THEN
    RAISE EXCEPTION 'the team was not logged with its team and two players';
  END IF;
  rosters := pg_temp.call(format('SELECT public.results_admin_world_cup_rosters(%s)', v_year));
  IF jsonb_array_length(rosters) <> 1 OR rosters->0->>'name' <> 'Japan 1' OR rosters->0->>'flag' <> 'jp'
    OR jsonb_array_length(rosters->0->'players') <> 2 THEN
    RAISE EXCEPTION 'the Rosters tab does not read the new team: %', rosters;
  END IF;

  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'JAPAN 1', 'jp', '990000000000000001', '990000000000000002'),
    'PT422', 'same name', 'already a team in 2027');
  PERFORM pg_temp.refused(pg_temp.add_team(v_year, 'Japan 2', 'jp', '990000000000000001', '990000000000000011'),
    'PT422', 'player on a team', 'already has a place in 2027 (Japan 1)');
END;
$$;
\echo ok 4 - an admin creates a two-player team with its flag, logged; incomplete and taken rosters are refused

-- ---------------------------------------------------------------------------
-- 5. Undo removes the team and its players
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  created uuid := (SELECT id FROM private.results_admin_action_logs WHERE action_type = 'team_added'
                   AND edition_id = pg_temp.edition('worldcup', '2027') ORDER BY created_at DESC, id DESC LIMIT 1);
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000c001');
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', created));
  IF EXISTS (SELECT 1 FROM public.results_teams WHERE edition_id = pg_temp.edition('worldcup', '2027'))
    OR EXISTS (SELECT 1 FROM public.results_entrants WHERE edition_id = pg_temp.edition('worldcup', '2027')) THEN
    RAISE EXCEPTION 'undo left the team or its players';
  END IF;
  -- The players are free to join a team again.
  PERFORM pg_temp.call(pg_temp.add_team(pg_temp.edition('worldcup', '2027'), 'Japan 1', 'jp',
    '990000000000000011', '990000000000000012'));
END;
$$;
\echo ok 5 - undoing a created team removes it and its two players

ROLLBACK;
