\set ON_ERROR_STOP on
\echo 1..11

-- Results editor seasons, stages and stage teams: authorization, a new season
-- and its stages, Create team, Remove team, Import teams, the player layout
-- the public page reads, a seeded championship and its winners, Delete stage,
-- Delete season and their restore, and undo. Every results row here is invented or made
-- by the functions under test. The signed-in users are the local fixture users
-- created by `npm run dev:reset` (Avery Admin holds the Discord administrator
-- role; Parker Player does not). The whole file runs in one transaction that
-- is rolled back.

BEGIN;

CREATE TEMPORARY TABLE test_ids (name text PRIMARY KEY, id bigint NOT NULL);

CREATE FUNCTION pg_temp.tid(p_name text) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT id FROM test_ids WHERE name = p_name);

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

CREATE FUNCTION pg_temp.refused(p_sql text, p_state text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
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
END;
$$;

-- The call that ticks or clears a championship winner at the season's current version.
CREATE FUNCTION pg_temp.win_sql(p_team_id bigint, p_group text, p_won boolean) RETURNS text LANGUAGE sql STABLE
RETURN format('SELECT public.results_admin_set_championship_winner(%s, %s, %L, %L::boolean, %s)',
  pg_temp.tid('championship'), p_team_id, p_group, p_won,
  (SELECT row_version FROM public.results_editions WHERE id = pg_temp.tid('season')));

CREATE FUNCTION pg_temp.winners() RETURNS jsonb LANGUAGE sql STABLE
RETURN (SELECT (settings->'championship') - 'qualified'::text FROM public.results_editions WHERE id = pg_temp.tid('season'));

CREATE FUNCTION pg_temp.undo(p_saved jsonb) RETURNS jsonb LANGUAGE sql
RETURN pg_temp.call(format('SELECT public.results_admin_undo(%L)', p_saved->>'action_id'));

-- The stage's rows as "slot:name" for teams (T) and players (P, * captain).
CREATE FUNCTION pg_temp.layout(p_stage_id bigint) RETURNS text LANGUAGE sql STABLE
RETURN (
  SELECT string_agg(
    entry.slot || ':' || CASE WHEN entry.entrant_id IS NULL THEN 'T ' || team.name
      ELSE 'P ' || entrant.display_name || CASE WHEN entry.is_captain THEN '*' ELSE '' END END,
    ' ' ORDER BY entry.slot)
  FROM public.results_stage_entries AS entry
  LEFT JOIN public.results_teams AS team ON team.id = entry.team_id
  LEFT JOIN public.results_entrants AS entrant ON entrant.id = entry.entrant_id
  WHERE entry.stage_id = p_stage_id
);

CREATE FUNCTION pg_temp.entry(p_stage_id bigint, p_name text) RETURNS public.results_stage_entries LANGUAGE sql STABLE
RETURN (
  SELECT entry FROM public.results_stage_entries AS entry
  LEFT JOIN public.results_entrants AS entrant ON entrant.id = entry.entrant_id
  LEFT JOIN public.results_teams AS team ON team.id = entry.team_id AND entry.entrant_id IS NULL
  WHERE entry.stage_id = p_stage_id AND (entrant.display_name = p_name OR team.name = p_name)
);

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000cf01', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000cf02', '10000000-0000-4000-8000-000000000002');

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('proleague', 'Shotgun Pro League', 'league')
ON CONFLICT (competition_key) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. Grants and authorization
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.results_admin_add_season(text)',
    'public.results_admin_add_stage(bigint,text)',
    'public.results_admin_set_championship_seed(bigint,integer,bigint)',
    'public.results_admin_set_championship_winner(bigint,bigint,text,boolean,bigint)',
    'public.results_admin_add_stage_team(bigint,text)',
    'public.results_admin_remove_stage_team(bigint,bigint,bigint)',
    'public.results_admin_stage_team_import_preview(bigint)',
    'public.results_admin_import_stage_teams(bigint,bigint,text)',
    'public.results_admin_add_team_member(bigint,bigint,text)',
    'public.results_admin_add_stage_members(bigint,text[])',
    'public.results_admin_delete_stage(bigint,text)',
    'public.results_admin_delete_season(bigint,text)'
  ] LOOP
    IF has_function_privilege('anon', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon can execute %', signature;
    END IF;
    IF NOT has_function_privilege('authenticated', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated cannot execute %', signature;
    END IF;
    IF NOT (SELECT prosecdef AND proconfig @> ARRAY['search_path=""']
            FROM pg_proc WHERE oid = signature::regprocedure) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER with an empty search path', signature;
    END IF;
  END LOOP;
  FOREACH signature IN ARRAY ARRAY[
    'private.results_team_stage_kind(bigint)',
    'private.results_free_team_block(bigint,text)',
    'private.results_place_stage_player()',
    'private.results_create_stage(bigint,text)',
    'private.results_team_import_plan(bigint)',
    'private.results_team_played_final(bigint,bigint)',
    'private.results_member_entrant(public.results_editions,public.discord_guild_members)'
  ] LOOP
    IF has_function_privilege('anon', signature, 'EXECUTE')
      OR has_function_privilege('authenticated', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'an API role can execute the private helper %', signature;
    END IF;
  END LOOP;

  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000cf02');
  PERFORM pg_temp.refused($q$SELECT public.results_admin_add_season('proleague')$q$, '42501', 'non-admin season');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage(%s, %L)',
    (SELECT id FROM public.results_editions WHERE competition_key = 'proleague' AND edition_key = '7'), 'regular'),
    '42501', 'non-admin stage');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage_team(%s, %L)',
    (SELECT stage.id FROM public.results_stages AS stage JOIN public.results_editions AS edition ON edition.id = stage.edition_id
     WHERE edition.competition_key = 'proleague' AND edition.edition_key = '7' AND stage.stage_key = 'stage-3'), 'Nope'),
    '42501', 'non-admin team');
  PERFORM pg_temp.refused('SELECT public.results_admin_add_team_member(1, 1, ''990000000000000001'')', '42501', 'non-admin roster');
  PERFORM pg_temp.refused('SELECT public.results_admin_set_championship_seed(1, 1, 1)', '42501', 'non-admin seed');
  PERFORM pg_temp.refused('SELECT public.results_admin_add_stage_members(1, ''{990000000000000001}'')', '42501', 'non-admin add player');
  PERFORM pg_temp.refused('SELECT public.results_admin_delete_stage(1, ''DELETE'')', '42501', 'non-admin delete stage');
  PERFORM pg_temp.refused('SELECT public.results_admin_delete_season(1, ''DELETE'')', '42501', 'non-admin delete season');
END;
$$;
\echo ok 1 - only admins may add or delete seasons, stages and teams, through definer functions

-- ---------------------------------------------------------------------------
-- 2. A season, its stages, and undo
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  next_number integer;
  saved jsonb;
  edition public.results_editions;
  stage public.results_stages;
  log_row private.results_admin_action_logs;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  SELECT max(edition_key::integer) + 1 INTO next_number
  FROM public.results_editions WHERE competition_key = 'proleague' AND edition_key ~ '^[0-9]+$';

  PERFORM pg_temp.refused($q$SELECT public.results_admin_add_season('nssr')$q$, '22023', 'season outside the Pro League');

  saved := pg_temp.call($q$SELECT public.results_admin_add_season('proleague')$q$);
  SELECT * INTO edition FROM public.results_editions WHERE id = (saved->>'edition_id')::bigint;
  IF edition.edition_key <> next_number::text OR edition.label <> 'Season ' || next_number
    OR edition.ordinal <> next_number OR edition.status <> 'published'
    OR edition.settings <> '{"championship": {"qualified": []}}'::jsonb THEN
    RAISE EXCEPTION 'the new season is not the next published season: %', to_jsonb(edition);
  END IF;
  INSERT INTO test_ids VALUES ('season', edition.id), ('stage-1', (saved->>'stage_id')::bigint);

  SELECT * INTO stage FROM public.results_stages WHERE id = pg_temp.tid('stage-1');
  IF stage.stage_key <> 'stage-1' OR stage.label <> 'Stage 1' OR stage.sort_order <> 1 OR stage.format <> 'stroke'
    OR stage.rules <> '{"counting_rounds": 3, "blank_unplayed_total": true, "group_scoring": "sum"}'::jsonb
    OR (SELECT string_agg(round_key || '/' || round_group, ',' ORDER BY round_order)
        FROM public.results_stage_rounds WHERE stage_id = stage.id)
       <> '1-1/w1,1-2/w1,2-1/w2,2-2/w2,3-1/w3,3-2/w3,4-1/w4,4-2/w4'
    OR EXISTS (SELECT 1 FROM public.results_stage_entries WHERE stage_id = stage.id) THEN
    RAISE EXCEPTION 'Stage 1 is not a blank regular-season stage: %', to_jsonb(stage);
  END IF;

  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.action_type <> 'edition_added' OR log_row.edition_id <> edition.id OR jsonb_array_length(log_row.changes) <> 2 THEN
    RAISE EXCEPTION 'the season was not logged: %', to_jsonb(log_row);
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', log_row.id), '55000', 'undo a season');

  -- Historical single-stage editions cannot publish a numbered stage or a championship.
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage(%s, %L)',
    (SELECT id FROM public.results_editions WHERE competition_key = 'proleague' AND edition_key = '1'), 'championship'),
    '22023', 'a championship in Season 1');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage(%s, %L)',
    (SELECT id FROM public.results_editions WHERE competition_key = 'proleague' AND edition_key = '1'), 'regular'),
    '22023', 'a regular stage in Season 1');

  -- Stage 2, then Stage 3.
  saved := pg_temp.call(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'regular'));
  INSERT INTO test_ids VALUES ('stage-2', (saved->>'stage_id')::bigint);
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'playoff'),
    '22023', 'an unknown kind of stage');

  saved := pg_temp.call(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'regular'));
  IF (SELECT label || '@' || sort_order FROM public.results_stages WHERE id = (saved->>'stage_id')::bigint) <> 'Stage 3@3' THEN
    RAISE EXCEPTION 'the third stage is not Stage 3';
  END IF;
  -- Undo removes a blank stage.
  PERFORM pg_temp.undo(saved);
  IF EXISTS (SELECT 1 FROM public.results_stages WHERE id = (saved->>'stage_id')::bigint) THEN
    RAISE EXCEPTION 'undo did not remove the added stage';
  END IF;
END;
$$;
\echo ok 2 - a season starts with a blank Stage 1, stages follow in order, and only stages undo

-- ---------------------------------------------------------------------------
-- 3. Create team
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  stage_one bigint := pg_temp.tid('stage-1');
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  saved := pg_temp.call(format('SELECT public.results_admin_add_stage_team(%s, %L)', stage_one, '  Test   Comets '));
  INSERT INTO test_ids VALUES ('comets', (saved->>'team_id')::bigint);
  PERFORM pg_temp.call(format('SELECT public.results_admin_add_stage_team(%s, %L)', stage_one, 'Test Meteors'));
  IF pg_temp.layout(stage_one) <> '4:T Test Comets 9:T Test Meteors' THEN
    RAISE EXCEPTION 'teams did not take the first team rows: %', pg_temp.layout(stage_one);
  END IF;
  IF (SELECT team_key FROM public.results_teams WHERE id = pg_temp.tid('comets')) <> 'test comets' THEN
    RAISE EXCEPTION 'the team key is not the lower-case name';
  END IF;
  IF (SELECT action_type || ' ' || summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
     <> 'team_added Stage 1 · Test Comets created' THEN
    RAISE EXCEPTION 'Create team was not logged';
  END IF;

  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage_team(%s, %L)', stage_one, 'test comets'),
    '55000', 'the same team twice in a stage');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage_team(%s, %L)', stage_one, ''),
    '22023', 'a blank team name');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage_team(%s, %L)', stage_one, repeat('x', 61)),
    '22023', 'a long team name');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage_team(%s, %L)',
    (SELECT stage.id FROM public.results_stages AS stage JOIN public.results_editions AS edition ON edition.id = stage.edition_id
     WHERE edition.edition_key = 'all-stars-2026' AND stage.stage_key = 'all-stars'), 'Stars'),
    '22023', 'a team in All-Stars');

  -- The season's team is reused in another stage, and only that stage gains it.
  saved := pg_temp.call(format('SELECT public.results_admin_add_stage_team(%s, %L)', pg_temp.tid('stage-2'), 'Test Comets'));
  IF (saved->>'team_id')::bigint <> pg_temp.tid('comets') OR pg_temp.layout(pg_temp.tid('stage-2')) <> '4:T Test Comets' THEN
    RAISE EXCEPTION 'Create team did not reuse the season team in this stage only';
  END IF;
  -- Undo removes the stage entry; the season keeps a team it already had.
  PERFORM pg_temp.undo(saved);
  IF pg_temp.layout(pg_temp.tid('stage-2')) IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.results_teams WHERE id = pg_temp.tid('comets')) THEN
    RAISE EXCEPTION 'undo did not remove only the stage entry';
  END IF;
  -- Undo of a created team removes the team too.
  saved := pg_temp.call(format('SELECT public.results_admin_add_stage_team(%s, %L)', pg_temp.tid('stage-2'), 'Test Quasars'));
  PERFORM pg_temp.undo(saved);
  IF EXISTS (SELECT 1 FROM public.results_teams WHERE edition_id = pg_temp.tid('season') AND name = 'Test Quasars') THEN
    RAISE EXCEPTION 'undo did not remove the created team';
  END IF;

  -- Two more teams of the season, in no stage yet.
  WITH inserted AS (
    INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
    VALUES (pg_temp.tid('season'), 'test novas', 'Test Novas', 10), (pg_temp.tid('season'), 'test pulsars', 'Test Pulsars', 11)
    RETURNING team_key, id
  )
  INSERT INTO test_ids SELECT replace(team_key, 'test ', ''), id FROM inserted;
END;
$$;
\echo ok 3 - Create team adds a team to one stage at the next team rows

-- ---------------------------------------------------------------------------
-- 4. Player rows follow the team layout
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  stage_one bigint := pg_temp.tid('stage-1');
  player record;
  saved jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  FOR player IN SELECT * FROM (VALUES ('Ann Comet'), ('Bo Comet'), ('Cy Comet'), ('Di Comet'), ('Ed Comet'), ('Mo Meteor')) AS names(name) LOOP
    saved := pg_temp.call(format('SELECT public.results_admin_add_stroke_player(%s, %L)', stage_one, player.name));
    INSERT INTO test_ids VALUES (player.name, (saved->>'stage_entry_id')::bigint);
  END LOOP;
  IF pg_temp.layout(stage_one) <> '4:T Test Comets 9:T Test Meteors 66:P Ann Comet 67:P Bo Comet 68:P Cy Comet 69:P Di Comet 70:P Ed Comet 71:P Mo Meteor' THEN
    RAISE EXCEPTION 'added players did not start below the teams: %', pg_temp.layout(stage_one);
  END IF;

  FOR player IN SELECT * FROM (VALUES ('Ann Comet'), ('Bo Comet'), ('Cy Comet'), ('Di Comet')) AS names(name) LOOP
    PERFORM pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
      pg_temp.tid(player.name), (SELECT row_version FROM public.results_stage_entries WHERE id = pg_temp.tid(player.name)),
      pg_temp.tid('comets')));
  END LOOP;
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    pg_temp.tid('Mo Meteor'), (SELECT row_version FROM public.results_stage_entries WHERE id = pg_temp.tid('Mo Meteor')),
    (pg_temp.entry(stage_one, 'Test Meteors')).team_id));
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_captain(%s, %s, true)',
    pg_temp.tid('Bo Comet'), (SELECT row_version FROM public.results_stage_entries WHERE id = pg_temp.tid('Bo Comet'))));
  IF pg_temp.layout(stage_one) <> '4:T Test Comets 5:P Ann Comet 6:P Bo Comet* 7:P Cy Comet 8:P Di Comet 9:T Test Meteors 10:P Mo Meteor 70:P Ed Comet' THEN
    RAISE EXCEPTION 'players did not move under their teams: %', pg_temp.layout(stage_one);
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    pg_temp.tid('Ed Comet'), (SELECT row_version FROM public.results_stage_entries WHERE id = pg_temp.tid('Ed Comet')),
    pg_temp.tid('comets')), '22023', 'a fifth player on a team');
  INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
  VALUES (pg_temp.tid('season'), stage_one, (SELECT entrant_id FROM public.results_stage_entries WHERE id = pg_temp.tid('Bo Comet')), '1-1', 70);
END;
$$;
\echo ok 4 - added players start below the teams and move into the four rows under their team

-- ---------------------------------------------------------------------------
-- 5. Remove team
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  stage_one bigint := pg_temp.tid('stage-1');
  team_entry public.results_stage_entries := pg_temp.entry(pg_temp.tid('stage-1'), 'Test Comets');
  before_layout text := pg_temp.layout(pg_temp.tid('stage-1'));
  saved jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_remove_stage_team(%s, %s, %s)',
    stage_one, team_entry.team_id, team_entry.row_version - 1), 'PT409', 'remove with a stale version');

  saved := pg_temp.call(format('SELECT public.results_admin_remove_stage_team(%s, %s, %s)',
    stage_one, team_entry.team_id, team_entry.row_version));
  IF pg_temp.layout(stage_one) <> '9:T Test Meteors 10:P Mo Meteor 70:P Ed Comet 71:P Ann Comet 72:P Bo Comet 73:P Cy Comet 74:P Di Comet' THEN
    RAISE EXCEPTION 'the removed team''s players did not become solo players: %', pg_temp.layout(stage_one);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.results_teams WHERE id = team_entry.team_id)
    OR NOT EXISTS (SELECT 1 FROM public.results_stroke_rounds WHERE stage_id = stage_one AND score = 70) THEN
    RAISE EXCEPTION 'Remove team removed more than the team from this stage';
  END IF;
  IF (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
     <> 'Stage 1 · Test Comets removed; 4 players are now solo players' THEN
    RAISE EXCEPTION 'Remove team was not logged';
  END IF;

  PERFORM pg_temp.undo(saved);
  IF pg_temp.layout(stage_one) <> before_layout THEN
    RAISE EXCEPTION 'undo did not restore the team, its rows and its captain: %', pg_temp.layout(stage_one);
  END IF;
END;
$$;
\echo ok 5 - Remove team keeps its players and their scores in the stage as solo players, and undoes

-- ---------------------------------------------------------------------------
-- 6. Import teams
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  preview jsonb;
  saved jsonb;
  next_season jsonb;
  stage_two bigint := pg_temp.tid('stage-2');
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  UPDATE public.results_entrants SET discord_user_id = '900000000000000001'
  WHERE id = (SELECT entrant_id FROM public.results_stage_entries WHERE id = pg_temp.tid('Ann Comet'));
  -- A player already in Stage 2 on their own.
  PERFORM pg_temp.call(format('SELECT public.results_admin_add_stroke_player(%s, %L)', stage_two, 'Cy Comet'));

  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', stage_two));
  IF preview->'source'->>'stage_id' <> pg_temp.tid('stage-1')::text
    OR jsonb_array_length(preview->'teams') <> 2 OR jsonb_array_length(preview->'players') <> 5
    OR NOT preview->'players' @> '[{"name": "Cy Comet", "team": "Test Comets", "action": "move"}, {"name": "Bo Comet", "action": "add", "captain": true}]' THEN
    RAISE EXCEPTION 'the import preview is not Stage 1''s teams: %', preview;
  END IF;

  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', stage_two));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', stage_two, stage_two, preview->>'snapshot'),
    'PT409', 'import from a stage other than the previewed one');
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', stage_two));
  saved := pg_temp.call(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', stage_two, pg_temp.tid('stage-1'), preview->>'snapshot'));
  IF pg_temp.layout(stage_two) <> '4:T Test Comets 5:P Ann Comet 6:P Bo Comet* 7:P Cy Comet 8:P Di Comet 9:T Test Meteors 10:P Mo Meteor' THEN
    RAISE EXCEPTION 'the import did not copy Stage 1''s teams: %', pg_temp.layout(stage_two);
  END IF;
  IF saved->>'teams_added' <> '2' OR saved->>'players_added' <> '4' OR saved->>'players_moved' <> '1' THEN
    RAISE EXCEPTION 'the import counts are wrong: %', saved;
  END IF;
  IF (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
     NOT LIKE 'Stage 2 · imported from Season % Stage 1: 2 teams and 4 players added, 1 player moved onto a team, 1 captain assigned' THEN
    RAISE EXCEPTION 'the import was not logged';
  END IF;
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', stage_two));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', stage_two, pg_temp.tid('stage-1'), preview->>'snapshot'),
    '55000', 'a second import of the same teams');

  -- Undo puts Stage 2 back as it was.
  PERFORM pg_temp.undo(saved);
  IF pg_temp.layout(stage_two) <> '66:P Cy Comet' THEN
    RAISE EXCEPTION 'undo did not restore Stage 2: %', pg_temp.layout(stage_two);
  END IF;
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', stage_two));
  saved := pg_temp.call(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', stage_two, pg_temp.tid('stage-1'), preview->>'snapshot'));

  -- A new season imports from this one, creating its teams and players.
  next_season := pg_temp.call($q$SELECT public.results_admin_add_season('proleague')$q$);
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', next_season->>'stage_id'));
  IF preview->'source'->>'stage_id' <> stage_two::text THEN
    RAISE EXCEPTION 'the next season does not import from the latest regular stage: %', preview;
  END IF;
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', next_season->>'stage_id'));
  saved := pg_temp.call(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', next_season->>'stage_id', stage_two, preview->>'snapshot'));
  IF pg_temp.layout((next_season->>'stage_id')::bigint) <> '4:T Test Comets 5:P Ann Comet 6:P Bo Comet* 7:P Cy Comet 8:P Di Comet 9:T Test Meteors 10:P Mo Meteor'
    OR (SELECT discord_user_id FROM public.results_entrants
        WHERE edition_id = (next_season->>'edition_id')::bigint AND name_key = 'ann comet') IS DISTINCT FROM '900000000000000001'
    OR (SELECT count(*) FROM public.results_teams WHERE edition_id = (next_season->>'edition_id')::bigint) <> 2 THEN
    RAISE EXCEPTION 'the next season did not gain the teams and players: %', pg_temp.layout((next_season->>'stage_id')::bigint);
  END IF;
  PERFORM pg_temp.undo(saved);
  IF pg_temp.layout((next_season->>'stage_id')::bigint) IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.results_teams WHERE edition_id = (next_season->>'edition_id')::bigint)
    OR EXISTS (SELECT 1 FROM public.results_entrants WHERE edition_id = (next_season->>'edition_id')::bigint) THEN
    RAISE EXCEPTION 'undo did not remove the imported teams and players';
  END IF;
END;
$$;
\echo ok 6 - Import teams copies the latest earlier stage teams and players into one stage, and undoes

-- A missing captain is independently previewed, applied, and undoable.
SAVEPOINT captain_only;
DO $$
DECLARE
  dst bigint := pg_temp.tid('stage-2');
  src bigint := pg_temp.tid('stage-1');
  preview jsonb;
  saved jsonb;
  next_season jsonb;
BEGIN
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', dst));
  UPDATE public.results_stage_entries SET is_captain = false WHERE stage_id = dst AND is_captain;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', dst, src, preview->>'snapshot'),
    'PT409', 'destination changed after the roster preview');
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', dst));
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(preview->'players') AS player
                 WHERE player->>'name' = 'Bo Comet' AND player->>'action' = 'keep' AND (player->>'assign_captain')::boolean) THEN
    RAISE EXCEPTION 'preview omitted the missing captain: %', preview;
  END IF;
  -- A change on the source also invalidates the confirmation even when the
  -- same stage still supplies the roster.
  UPDATE public.results_stage_entries SET is_captain = false WHERE stage_id = src AND is_captain;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', dst, src, preview->>'snapshot'),
    'PT409', 'source changed after the roster preview');
  UPDATE public.results_stage_entries SET is_captain = true WHERE id = (pg_temp.entry(src, 'Bo Comet')).id;
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', dst));
  saved := pg_temp.call(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)', dst, src, preview->>'snapshot'));
  IF saved->>'captains_assigned' <> '1' OR saved->>'players_moved' <> '0'
    OR NOT (pg_temp.entry(dst, 'Bo Comet')).is_captain THEN
    RAISE EXCEPTION 'captain-only import did not match its preview: %', saved;
  END IF;
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', dst));
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(preview->'players') AS player WHERE (player->>'assign_captain')::boolean) THEN
    RAISE EXCEPTION 'preview would reassign the current captain: %', preview;
  END IF;
  PERFORM pg_temp.undo(saved);
  IF (pg_temp.entry(dst, 'Bo Comet')).is_captain THEN RAISE EXCEPTION 'captain-only undo failed'; END IF;

  next_season := pg_temp.call($q$SELECT public.results_admin_add_season('proleague')$q$);
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', next_season->>'stage_id'));
  INSERT INTO public.results_entrants(edition_id, name_key, display_name, discord_user_id)
    VALUES ((next_season->>'edition_id')::bigint, 'bo comet', 'Bo Comet', '990000000000000003');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_import_stage_teams(%s, %s, %L)',
    next_season->>'stage_id', dst, preview->>'snapshot'), 'PT409', 'a matching off-stage player appeared after preview');
  UPDATE public.results_editions SET deleted_at = statement_timestamp() WHERE id = pg_temp.tid('season');
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', next_season->>'stage_id'));
  IF (preview->'source'->>'stage_id')::bigint IN (src, dst) THEN RAISE EXCEPTION 'deleted season supplied a roster'; END IF;
END;
$$;
ROLLBACK TO SAVEPOINT captain_only;

-- A simultaneous exchange between two full rosters must retain slots and
-- captaincy in both directions. Keep the subsequent stage fixtures intact.
SAVEPOINT full_team_exchange;
DO $$
DECLARE
  src bigint := pg_temp.tid('stage-1');
  dst bigint := pg_temp.tid('stage-2');
  ed bigint := pg_temp.tid('season');
  comets bigint := pg_temp.tid('comets');
  meteors bigint := (pg_temp.entry(dst, 'Mo Meteor')).team_id;
  added_id bigint;
  ann bigint := (pg_temp.entry(dst, 'Bo Comet')).id;
  mo bigint := (pg_temp.entry(dst, 'Mo Meteor')).id;
  before_import text;
  expected_roster text;
  preview jsonb;
  saved jsonb;
BEGIN
  FOR i IN 1..3 LOOP
    INSERT INTO public.results_entrants (edition_id, name_key, display_name, sort_order)
    VALUES (ed, 'exchange ' || i, 'Exchange ' || i, 100+i) RETURNING id INTO added_id;
    INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id)
    VALUES (ed, src, 'entrant:exchange ' || i, added_id, meteors),
           (ed, dst, 'entrant:exchange ' || i, added_id, meteors);
  END LOOP;
  expected_roster := pg_temp.layout(dst);
  UPDATE public.results_stage_entries SET team_id = NULL, is_captain = false WHERE id IN (ann, mo);
  UPDATE public.results_stage_entries SET team_id = meteors, is_captain = true WHERE id = ann;
  UPDATE public.results_stage_entries SET team_id = comets WHERE id = mo;
  before_import := pg_temp.layout(dst);
  preview := pg_temp.call(format('SELECT public.results_admin_stage_team_import_preview(%s)', dst));
  saved := pg_temp.call(format('SELECT public.results_admin_import_stage_teams(%s,%s,%L)', dst, src, preview->>'snapshot'));
  IF pg_temp.layout(dst) IS DISTINCT FROM expected_roster OR (saved->>'players_moved')::int <> 2 THEN
    RAISE EXCEPTION 'full roster swap failed: %', pg_temp.layout(dst);
  END IF;
  PERFORM pg_temp.undo(saved);
  IF pg_temp.layout(dst) IS DISTINCT FROM before_import THEN RAISE EXCEPTION 'full roster swap undo lost its slots or captain'; END IF;
END;
$$;
ROLLBACK TO SAVEPOINT full_team_exchange;

-- ---------------------------------------------------------------------------
-- 7. A seeded championship and its winners
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  stage public.results_stages;
  championship bigint;
  meteors bigint := (pg_temp.entry(pg_temp.tid('stage-2'), 'Test Meteors')).team_id;
  comets bigint := pg_temp.tid('comets');
  novas bigint := pg_temp.tid('novas');
  pulsars bigint := pg_temp.tid('pulsars');
  log_row private.results_admin_action_logs;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');

  -- The championship starts with no teams.
  saved := pg_temp.call(format('SELECT public.results_admin_add_stage(%s, %L)', pg_temp.tid('season'), 'championship'));
  championship := (saved->>'stage_id')::bigint;
  INSERT INTO test_ids VALUES ('championship', championship);
  SELECT * INTO stage FROM public.results_stages WHERE id = championship;
  IF stage.label <> 'Championship' OR stage.sort_order <> 9
    OR stage.rules <> '{"group_scoring": "min", "total_scoring": "none", "blank_unplayed_team_group": true}'::jsonb
    OR (SELECT string_agg(round_key || '/' || round_group, ',' ORDER BY round_order)
        FROM public.results_stage_rounds WHERE stage_id = stage.id) <> 'sf-1/sf,sf-2/sf,f-1/f,f-2/f' THEN
    RAISE EXCEPTION 'the championship does not have the championship rules and rounds: %', to_jsonb(stage);
  END IF;
  IF EXISTS (SELECT 1 FROM public.results_stage_entries WHERE stage_id = championship) THEN
    RAISE EXCEPTION 'the championship did not start empty';
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.summary NOT LIKE 'Season % · Championship added' THEN
    RAISE EXCEPTION 'the championship was not logged: %', log_row.summary;
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage(%s, %L)', pg_temp.tid('season'), 'championship'),
    '55000', 'a second championship');

  -- Each seed takes a team of the season with its roster from its latest regular-season stage.
  saved := pg_temp.call(format('SELECT public.results_admin_set_championship_seed(%s, 2, %s)', championship, comets));
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.action_type <> 'team_added' OR log_row.summary <> 'Championship · 2 seed: Test Comets, with 4 players'
    OR (saved->>'players')::integer <> 4 THEN
    RAISE EXCEPTION 'the seed was not logged: %', to_jsonb(log_row);
  END IF;
  PERFORM pg_temp.undo(saved);
  IF EXISTS (SELECT 1 FROM public.results_stage_entries WHERE stage_id = championship) THEN
    RAISE EXCEPTION 'undo did not clear the seed';
  END IF;
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_championship_seed(%s, 2, %s)', championship, comets));
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_championship_seed(%s, 4, %s)', championship, pulsars));
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_championship_seed(%s, 1, %s)', championship, meteors));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_seed(%s, 3, %s)', championship, comets),
    '55000', 'a team at two seeds');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_seed(%s, 1, %s)', championship, novas),
    '55000', 'a seed that has a team');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_seed(%s, 5, %s)', championship, novas),
    '22023', 'a fifth seed');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_seed(%s, 3, %s)', championship,
    (SELECT id FROM public.results_teams WHERE edition_id <> pg_temp.tid('season') LIMIT 1)),
    '22023', 'a team of another season');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_seed(%s, 3, %s)', pg_temp.tid('stage-2'), novas),
    '22023', 'a seed outside a championship');
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_championship_seed(%s, 3, %s)', championship, novas));
  IF pg_temp.layout(championship) <> '4:T Test Meteors 5:P Mo Meteor 9:T Test Comets 10:P Ann Comet 11:P Bo Comet* 12:P Cy Comet 13:P Di Comet 14:T Test Novas 19:T Test Pulsars'
    OR (SELECT string_agg(entry.slot || '#' || entry.seed, ' ' ORDER BY entry.slot) FROM public.results_stage_entries AS entry
        WHERE entry.stage_id = championship AND entry.entrant_id IS NULL) <> '4#1 9#2 14#3 19#4' THEN
    RAISE EXCEPTION 'the championship teams and rosters are wrong: %', pg_temp.layout(championship);
  END IF;
  -- A removed seed leaves its players solo; seeding the team again brings them back.
  PERFORM pg_temp.call(format('SELECT public.results_admin_remove_stage_team(%s, %s, %s)', championship, comets,
    (pg_temp.entry(championship, 'Test Comets')).row_version));
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_championship_seed(%s, 2, %s)', championship, comets));
  IF pg_temp.layout(championship) <> '4:T Test Meteors 5:P Mo Meteor 9:T Test Comets 10:P Ann Comet 11:P Bo Comet* 12:P Cy Comet 13:P Di Comet 14:T Test Novas 19:T Test Pulsars' THEN
    RAISE EXCEPTION 'seeding a removed team again did not bring back its players: %', pg_temp.layout(championship);
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage_team(%s, %L)', championship, 'Test Quasars'),
    '55000', 'a fifth championship team');

  -- Semifinals: 1 v 4 and 2 v 3. A semifinal has one winner.
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_winner(%s, %s, %L, true, %s)', championship, comets, 'sf',
    (SELECT row_version - 1 FROM public.results_editions WHERE id = pg_temp.tid('season'))), 'PT409', 'a winner at a stale version');
  PERFORM pg_temp.refused(pg_temp.win_sql(comets, 'f', true), '55000', 'a champion before its semifinal');
  PERFORM pg_temp.call(pg_temp.win_sql(comets, 'sf', true));
  PERFORM pg_temp.call(pg_temp.win_sql(novas, 'sf', true));
  IF pg_temp.winners()->'finalists' <> '["Test Novas"]'::jsonb THEN
    RAISE EXCEPTION 'the semifinal winner did not replace its opponent: %', pg_temp.winners();
  END IF;
  saved := pg_temp.call(pg_temp.win_sql(comets, 'sf', true));
  PERFORM pg_temp.refused(pg_temp.win_sql(comets, 'sf', true), '55000', 'the same winner twice');

  -- A team that has played the final keeps its semifinal win.
  INSERT INTO public.results_stroke_rounds (edition_id, stage_id, entrant_id, round_key, score)
  VALUES (pg_temp.tid('season'), championship, (pg_temp.entry(championship, 'Ann Comet')).entrant_id, 'f-1', -9);
  PERFORM pg_temp.refused(pg_temp.win_sql(novas, 'sf', true), '55000', 'replace a finalist with final scores');
  PERFORM pg_temp.refused(pg_temp.win_sql(comets, 'sf', false), '55000', 'clear a finalist with final scores');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', saved->>'action_id'),
    '55000', 'undo would withdraw a finalist with a scored final');
  IF NOT (pg_temp.winners()->'finalists' ? 'Test Comets') THEN
    RAISE EXCEPTION 'refused semifinal undo removed a finalist';
  END IF;

  -- The final: one champion, from the semifinal winners.
  PERFORM pg_temp.call(pg_temp.win_sql(meteors, 'sf', true));
  PERFORM pg_temp.call(pg_temp.win_sql(comets, 'f', true));
  saved := pg_temp.call(pg_temp.win_sql(meteors, 'f', true));
  IF pg_temp.winners() <> '{"champion": "Test Meteors", "finalists": ["Test Comets", "Test Meteors"]}'::jsonb THEN
    RAISE EXCEPTION 'the champion is wrong: %', pg_temp.winners();
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_remove_stage_team(%s,%s,%s)',championship,meteors,
    (SELECT row_version FROM public.results_stage_entries WHERE stage_id=championship AND entrant_id IS NULL AND team_id=meteors)),
    '55000', 'removing a championship winner before clearing its wins');
  IF log_row.action_type <> 'championship_winner' OR log_row.summary <> 'Championship · Test Meteors won the championship' THEN
    RAISE EXCEPTION 'the champion was not logged: %', to_jsonb(log_row);
  END IF;
  saved := pg_temp.call(pg_temp.win_sql(meteors, 'f', false));
  IF pg_temp.winners()->>'champion' IS NOT NULL THEN
    RAISE EXCEPTION 'the champion was not cleared';
  END IF;
  PERFORM pg_temp.undo(saved);
  IF pg_temp.winners()->>'champion' IS DISTINCT FROM 'Test Meteors' THEN
    RAISE EXCEPTION 'undo did not restore the champion: %', pg_temp.winners();
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_championship_winner(%s, %s, %L, true, %s)',
    pg_temp.tid('stage-1'), comets, 'sf', (SELECT row_version FROM public.results_editions WHERE id = pg_temp.tid('season'))),
    '22023', 'a winner outside a championship');

  -- Championships played before winners were ticked: the teams with final scores won their semifinals.
  IF (SELECT settings->'championship'->'finalists' FROM public.results_editions
      WHERE competition_key = 'proleague' AND edition_key = '6') <> '["Red Team"]'::jsonb THEN
    RAISE EXCEPTION 'the fixture championship finalists were not filled in';
  END IF;
END;
$$;
\echo ok 7 - a championship starts empty, takes a team and its roster at each seed, and records one winner per match

SAVEPOINT championship_replacement;
DO $$
DECLARE
  championship bigint := pg_temp.tid('championship');
  saved jsonb;
  replacement jsonb;
  original jsonb := pg_temp.winners();
BEGIN
  saved := pg_temp.call(format('SELECT public.results_admin_delete_stage(%s,%L)', championship, 'DELETE'));
  IF pg_temp.winners() ?| ARRAY['champion','finalists'] THEN RAISE EXCEPTION 'deleted championship retained winners'; END IF;
  replacement := pg_temp.call(format('SELECT public.results_admin_add_stage(%s,%L)', pg_temp.tid('season'), 'championship'));
  IF pg_temp.winners() ?| ARRAY['champion','finalists'] THEN RAISE EXCEPTION 'replacement inherited winners'; END IF;
  PERFORM pg_temp.undo(replacement);
  PERFORM pg_temp.undo(saved);
  IF pg_temp.winners() IS DISTINCT FROM original THEN RAISE EXCEPTION 'stage restoration lost winners'; END IF;
END;
$$;
ROLLBACK TO SAVEPOINT championship_replacement;

-- ---------------------------------------------------------------------------
-- 8. Undo refuses to drop a stage or team that is in use
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  log_id uuid;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  SELECT id INTO log_id FROM private.results_admin_action_logs
  WHERE action_type = 'stage_added' AND edition_id = pg_temp.tid('season') AND undone_at IS NULL
    AND changes->0->>'id' = pg_temp.tid('stage-2')::text;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', log_id), '55000', 'undo a stage with teams');

  SELECT id INTO log_id FROM private.results_admin_action_logs
  WHERE action_type = 'team_added' AND summary = 'Stage 1 · Test Comets created';
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', log_id), '55000', 'undo a team with players');

  SELECT id INTO log_id FROM private.results_admin_action_logs
  WHERE action_type = 'stage_added' AND changes->0->>'id' = pg_temp.tid('championship')::text;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', log_id), '55000', 'undo a championship with scores');
END;
$$;
\echo ok 8 - undo keeps a stage or team that holds players or scores

-- ---------------------------------------------------------------------------
-- 9. Edit roster adds a Discord server member to a team
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  stage_one bigint := pg_temp.tid('stage-1');
  meteors bigint := (SELECT id FROM public.results_teams WHERE edition_id = pg_temp.tid('season') AND name = 'Test Meteors');
  season_seven bigint := (SELECT id FROM public.results_editions WHERE competition_key = 'proleague' AND edition_key = '7');
  stage_three bigint;
  blue bigint;
  add_sql text := 'SELECT public.results_admin_add_team_member(%s, %s, %L)';
  aliases_before jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');
  SELECT id INTO stage_three FROM public.results_stages WHERE edition_id = season_seven AND stage_key = 'stage-3';
  SELECT id INTO blue FROM public.results_teams WHERE edition_id = season_seven AND name = 'Blue Team';

  -- The member's league aliases before, so undo can be checked against them.
  SELECT COALESCE(jsonb_agg(to_jsonb(alias) ORDER BY alias.league_player_key), '[]') INTO aliases_before
  FROM public.player_league_aliases AS alias WHERE alias.discord_user_id = '990000000000000001';
  -- A member joins the team as a player of the season, mapped to them.
  saved := pg_temp.call(format(add_sql, stage_one, meteors, '990000000000000001'));
  IF (pg_temp.entry(stage_one, 'Avery Admin')).team_id IS DISTINCT FROM meteors
     OR (pg_temp.entry(stage_one, 'Avery Admin')).slot <> 11 THEN
    RAISE EXCEPTION 'the member did not join the team rows: %', pg_temp.layout(stage_one);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.player_league_aliases WHERE league_player_key = 'averyadmin'
                 AND active AND discord_user_id = '990000000000000001') THEN
    RAISE EXCEPTION 'the new player was not mapped to the member';
  END IF;
  IF (SELECT action_type || ' ' || summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
     <> 'stage_entry_added Stage 1 · Avery Admin (@local-admin) added to Test Meteors' THEN
    RAISE EXCEPTION 'the roster add was not logged';
  END IF;
  PERFORM pg_temp.refused(format(add_sql, stage_one, meteors, '990000000000000001'), '55000', 'the same member twice');
  -- One undo removes the stage entry, the mapping and the new player.
  PERFORM pg_temp.undo(saved);
  IF pg_temp.entry(stage_one, 'Avery Admin') IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.results_entrants WHERE edition_id = pg_temp.tid('season') AND display_name = 'Avery Admin')
     OR (SELECT COALESCE(jsonb_agg(to_jsonb(alias) ORDER BY alias.league_player_key), '[]')
         FROM public.player_league_aliases AS alias WHERE alias.discord_user_id = '990000000000000001') <> aliases_before THEN
    RAISE EXCEPTION 'undo did not reverse the roster add';
  END IF;

  -- A member with a Pro League name joins under that name, with no new mapping.
  saved := pg_temp.call(format(add_sql, stage_one, meteors, '990000000000000003'));
  IF saved->>'display_name' <> 'Bea Blue' OR jsonb_array_length((SELECT changes FROM private.results_admin_action_logs
       WHERE id = (saved->>'action_id')::uuid)) <> 2 THEN
    RAISE EXCEPTION 'the member did not join under their league name: %', saved;
  END IF;
  PERFORM pg_temp.undo(saved);

  -- A member already playing in the stage moves onto the team, leaving their captaincy behind.
  saved := pg_temp.call(format(add_sql, stage_three, blue, '990000000000000002'));
  IF saved->>'display_name' <> 'Rae Red' OR NOT (saved->>'moved')::boolean
     OR (pg_temp.entry(stage_three, 'Rae Red')).team_id <> blue OR (pg_temp.entry(stage_three, 'Rae Red')).is_captain THEN
    RAISE EXCEPTION 'the mapped player did not move to the team: %', pg_temp.layout(stage_three);
  END IF;
  PERFORM pg_temp.undo(saved);
  IF (pg_temp.entry(stage_three, 'Rae Red')).team_id = blue OR NOT (pg_temp.entry(stage_three, 'Rae Red')).is_captain THEN
    RAISE EXCEPTION 'undo did not move the player back';
  END IF;

  PERFORM pg_temp.refused(format(add_sql, stage_one, meteors, '12345'), '22023', 'not a server member');
  PERFORM pg_temp.refused(format(add_sql, stage_one, blue, '990000000000000001'), '22023', 'a team of another season');
  PERFORM pg_temp.refused(format(add_sql, stage_one, pg_temp.tid('novas'), '990000000000000001'), '22023', 'a team not in the stage');
END;
$$;
\echo ok 9 - Edit roster adds a server member to a team as a mapped player, or moves their player, and undoes

-- ---------------------------------------------------------------------------
-- 10. Add player adds Discord server members to a stage as solo players
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  stage_one bigint := pg_temp.tid('stage-1');
  add_sql text := 'SELECT public.results_admin_add_stage_members(%s, %L)';
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');

  -- Two members at once: each as their player of the season, without a team, in one logged action.
  saved := pg_temp.call(format(add_sql, stage_one, '{990000000000000001,990000000000000003}'));
  IF saved->'players' <> '["Avery Admin", "Bea Blue"]'::jsonb
    OR saved->'entrants'->1->>'discord_user_id' <> '990000000000000003'
    OR (saved->'entrants'->1->>'entrant_id')::bigint <> (pg_temp.entry(stage_one, 'Bea Blue')).entrant_id
    OR (pg_temp.entry(stage_one, 'Avery Admin')).team_id IS NOT NULL
    OR (pg_temp.entry(stage_one, 'Avery Admin')).slot < 66
    OR (pg_temp.entry(stage_one, 'Bea Blue')).slot < 66 THEN
    RAISE EXCEPTION 'the members were not added as solo players: % / %', saved, pg_temp.layout(stage_one);
  END IF;
  IF (SELECT action_type || ' ' || summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
     <> 'stage_entry_added Stage 1 · Avery Admin (@local-admin), Bea Blue (@local-rival) added' THEN
    RAISE EXCEPTION 'the members were not logged: %',
      (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid);
  END IF;
  -- A member whose player is already in the stage refuses the whole addition.
  PERFORM pg_temp.refused(format(add_sql, stage_one, '{990000000000000002,990000000000000001}'), '55000', 'a member already in the stage');
  IF pg_temp.entry(stage_one, 'Rae Red') IS NOT NULL THEN
    RAISE EXCEPTION 'a refused addition added a player';
  END IF;
  PERFORM pg_temp.undo(saved);
  IF pg_temp.entry(stage_one, 'Avery Admin') IS NOT NULL OR pg_temp.entry(stage_one, 'Bea Blue') IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.results_entrants WHERE edition_id = pg_temp.tid('season') AND display_name = 'Avery Admin') THEN
    RAISE EXCEPTION 'undo did not remove the added members';
  END IF;

  PERFORM pg_temp.refused(format(add_sql, stage_one, '{}'), '22023', 'no members');
  PERFORM pg_temp.refused(format(add_sql, stage_one, '{990000000000000001,990000000000000001}'), '22023', 'the same member twice');
  PERFORM pg_temp.refused(format(add_sql, stage_one, '{12345}'), '22023', 'not a server member');
  PERFORM pg_temp.refused(format(add_sql, pg_temp.tid('championship'), '{990000000000000001}'), '22023', 'a championship');
END;
$$;
\echo ok 10 - Add player adds server members to a stage as solo players in one logged action, and undoes

-- ---------------------------------------------------------------------------
-- 11. Delete stage and Delete season keep the data, hide it, and restore
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.public_stages(p_edition text) RETURNS text LANGUAGE sql STABLE
RETURN (SELECT string_agg(stage->>'stage_key' || '=' || (stage->>'label'), ',' ORDER BY (stage->>'sort_order')::integer)
        FROM jsonb_array_elements(public.published_tournament_results('proleague', p_edition)->'stages') AS stage);

CREATE FUNCTION pg_temp.admin_stages(p_edition text) RETURNS text LANGUAGE sql
RETURN (SELECT string_agg(stage->>'stage_key' || '=' || (stage->>'label'), ',' ORDER BY (stage->>'sort_order')::integer)
        FROM jsonb_array_elements(pg_temp.call(format('SELECT public.results_admin_edition(%L, %L)', 'proleague', p_edition))->'stages') AS stage);

DO $$
DECLARE
  saved jsonb;
  deleted jsonb;
  season_saved jsonb;
  edition public.results_editions;
  number text;
  one bigint;
  two bigint;
  three bigint;
  team_entries integer;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000cf01');

  -- A season with three stages, and a team in Stage 2.
  saved := pg_temp.call($q$SELECT public.results_admin_add_season('proleague')$q$);
  SELECT * INTO edition FROM public.results_editions WHERE id = (saved->>'edition_id')::bigint;
  number := edition.edition_key;
  one := (saved->>'stage_id')::bigint;
  two := (pg_temp.call(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'regular'))->>'stage_id')::bigint;
  three := (pg_temp.call(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'regular'))->>'stage_id')::bigint;
  PERFORM pg_temp.call(format('SELECT public.results_admin_add_stage_team(%s, %L)', two, 'Keepers'));
  SELECT count(*) INTO team_entries FROM public.results_stage_entries WHERE stage_id = two;

  -- The word DELETE is required, and a season with more than one stage deletes stages first.
  PERFORM pg_temp.refused(format('SELECT public.results_admin_delete_stage(%s, %L)', two, 'delete'), '22023', 'without DELETE');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_delete_stage(%s, NULL)', two), '22023', 'with no confirmation');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_delete_season(%s, %L)', edition.id, 'DELETE'), '55000', 'a season with stages');

  -- Deleting Stage 2 keeps its rows, hides it, and moves Stage 3 up.
  deleted := pg_temp.call(format('SELECT public.results_admin_delete_stage(%s, %L)', two, 'DELETE'));
  IF (SELECT stage_key || ' ' || (deleted_at IS NOT NULL) FROM public.results_stages WHERE id = two) <> 'deleted-' || two || ' true'
    OR (SELECT stage_key || '=' || label FROM public.results_stages WHERE id = three) <> 'stage-2=Stage 2'
    OR (SELECT count(*) FROM public.results_stage_entries WHERE stage_id = two) <> team_entries
    OR team_entries = 0 THEN
    RAISE EXCEPTION 'Delete stage did not keep the stage and renumber the next one: %', deleted;
  END IF;
  IF pg_temp.public_stages(number) <> 'stage-1=Stage 1,stage-2=Stage 2'
    OR pg_temp.admin_stages(number) <> 'stage-1=Stage 1,stage-2=Stage 2' THEN
    RAISE EXCEPTION 'a deleted stage is still listed: % / %', pg_temp.public_stages(number), pg_temp.admin_stages(number);
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.call(format('SELECT public.results_admin_edition(%L, %L)', 'proleague', number))->'stage_entries') AS entry
             WHERE (entry->>'stage_id')::bigint = two)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(public.published_tournament_results('proleague', number)->'stage_entries') AS entry
             WHERE (entry->>'stage_id')::bigint = two) THEN
    RAISE EXCEPTION 'a deleted stage still shows its rows';
  END IF;
  IF (SELECT action_type || ' ' || summary FROM private.results_admin_action_logs WHERE id = (deleted->>'action_id')::uuid)
     <> 'stage_deleted ' || edition.label || ' · Stage 2 deleted; Stage 3 is now Stage 2' THEN
    RAISE EXCEPTION 'Delete stage was not logged: %',
      (SELECT summary FROM private.results_admin_action_logs WHERE id = (deleted->>'action_id')::uuid);
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_delete_stage(%s, %L)', two, 'DELETE'), '22023', 'a deleted stage');

  -- Restoring it from the log gives back both numbers.
  PERFORM pg_temp.undo(deleted);
  IF pg_temp.admin_stages(number) <> 'stage-1=Stage 1,stage-2=Stage 2,stage-3=Stage 3'
    OR (SELECT stage_key FROM public.results_stages WHERE id = two) <> 'stage-2'
    OR (SELECT deleted_at FROM public.results_stages WHERE id = two) IS NOT NULL THEN
    RAISE EXCEPTION 'undo did not restore the stage: %', pg_temp.admin_stages(number);
  END IF;

  -- A restore waits while a new stage holds its number.
  deleted := pg_temp.call(format('SELECT public.results_admin_delete_stage(%s, %L)', three, 'DELETE'));
  saved := pg_temp.call(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'regular'));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', deleted->>'action_id'), '55000', 'a restore whose number is taken');
  PERFORM pg_temp.undo(saved);
  PERFORM pg_temp.undo(deleted);

  -- Down to one stage, then the season.
  PERFORM pg_temp.call(format('SELECT public.results_admin_delete_stage(%s, %L)', three, 'DELETE'));
  PERFORM pg_temp.call(format('SELECT public.results_admin_delete_stage(%s, %L)', one, 'DELETE'));
  IF pg_temp.admin_stages(number) <> 'stage-1=Stage 1' OR (SELECT stage_key FROM public.results_stages WHERE id = two) <> 'stage-1' THEN
    RAISE EXCEPTION 'Stage 2 did not become Stage 1: %', pg_temp.admin_stages(number);
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_delete_stage(%s, %L)', two, 'DELETE'), '55000', 'the last stage');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_delete_season(%s, %L)', edition.id, 'Delete'), '22023', 'a season without DELETE');

  season_saved := pg_temp.call(format('SELECT public.results_admin_delete_season(%s, %L)', edition.id, 'DELETE'));
  IF (SELECT edition_key FROM public.results_editions WHERE id = edition.id) <> 'deleted-' || edition.id
    OR (SELECT count(*) FROM public.results_stages WHERE edition_id = edition.id) <> 3
    OR pg_temp.call(format('SELECT public.results_admin_edition(%L, %L)', 'proleague', number)) IS NOT NULL
    OR public.published_tournament_results('proleague', 'deleted-' || edition.id) IS NOT NULL
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.call($q$SELECT public.results_admin_editions('proleague')$q$)) AS listed
               WHERE (listed->>'id')::bigint = edition.id) THEN
    RAISE EXCEPTION 'Delete season did not keep the season and hide it';
  END IF;
  IF (SELECT action_type || ' ' || summary FROM private.results_admin_action_logs WHERE id = (season_saved->>'action_id')::uuid)
     <> 'edition_deleted ' || edition.label || ' deleted' THEN
    RAISE EXCEPTION 'Delete season was not logged';
  END IF;
  -- A deleted season is not edited.
  PERFORM pg_temp.refused(format('SELECT public.results_admin_add_stage(%s, %L)', edition.id, 'regular'), '55000', 'a stage in a deleted season');

  -- Its number is free for a new season, and the restore waits for it.
  saved := pg_temp.call($q$SELECT public.results_admin_add_season('proleague')$q$);
  IF (SELECT edition_key FROM public.results_editions WHERE id = (saved->>'edition_id')::bigint) <> number THEN
    RAISE EXCEPTION 'the new season did not take the deleted number';
  END IF;
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', season_saved->>'action_id'), '55000', 'a restore whose season number is taken');
  PERFORM pg_temp.call(format('SELECT public.results_admin_delete_season(%s, %L)', saved->>'edition_id', 'DELETE'));

  PERFORM pg_temp.undo(season_saved);
  IF pg_temp.admin_stages(number) <> 'stage-1=Stage 1' OR pg_temp.public_stages(number) <> 'stage-1=Stage 1' THEN
    RAISE EXCEPTION 'undo did not restore the season: %', pg_temp.admin_stages(number);
  END IF;
END;
$$;
\echo ok 11 - Delete stage and Delete season keep their rows, leave every list, renumber stages, and restore from the log

ROLLBACK;
