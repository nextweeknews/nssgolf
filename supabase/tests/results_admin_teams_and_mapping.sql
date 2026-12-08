\set ON_ERROR_STOP on
\echo 1..6

-- Results editor team assignment and player mapping: authorization, the
-- identity read, validation, concurrent-change refusal, audit rows and undo.
-- Every results row here is invented. The signed-in users are the local
-- fixture users created by `npm run dev:reset` (Avery Admin holds the Discord
-- administrator role; Parker Player does not), and the seeded aliases link the
-- synthetic Pro League names Rae Red and Bea Blue to Parker and Riley. The
-- whole file runs in one transaction that is rolled back.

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

CREATE FUNCTION pg_temp.entry_version(p_id bigint) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT row_version FROM public.results_stage_entries WHERE id = p_id);

CREATE FUNCTION pg_temp.entrant_version(p_id bigint) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT row_version FROM public.results_entrants WHERE id = p_id);

CREATE FUNCTION pg_temp.team_of(p_entry bigint) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT team_id FROM public.results_stage_entries WHERE id = p_entry);

-- ---------------------------------------------------------------------------
-- Invented results: a Pro League season with two teams and a stroke stage
-- ---------------------------------------------------------------------------

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000be01', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000be02', '10000000-0000-4000-8000-000000000002');

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('proleague', 'Shotgun Pro League', 'league')
ON CONFLICT (competition_key) DO NOTHING;

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('proleague', 'mapping-test', 'Mapping Test', 990, 'published'),
         ('proleague', 'mapping-other', 'Mapping Other', 991, 'published'),
         ('proleague', 'mapping-older', 'Mapping Older', 989, 'published')
  RETURNING edition_key, id
)
INSERT INTO test_ids SELECT edition_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (pg_temp.tid('mapping-test'), 'stage-0', 'Stage 0', 'stroke', 0, '{"counting_rounds": 1}'),
         (pg_temp.tid('mapping-test'), 'stage-1', 'Stage 1', 'stroke', 1, '{"counting_rounds": 1}'),
         (pg_temp.tid('mapping-test'), 'final', 'Final', 'bracket', 2, '{}'),
         (pg_temp.tid('mapping-older'), 'old', 'Old Stage', 'stroke', 1, '{"counting_rounds": 1}')
  RETURNING stage_key, id
)
INSERT INTO test_ids SELECT 'stage-' || stage_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
  VALUES (pg_temp.tid('mapping-test'), 'animals', 'ANIMALS', 1),
         (pg_temp.tid('mapping-test'), 'breakers', 'BREAKERS', 2),
         (pg_temp.tid('mapping-test'), 'snipers', 'SNIPERS', 3),
         (pg_temp.tid('mapping-other'), 'snipers', 'SNIPERS', 1),
         (pg_temp.tid('mapping-older'), 'animals', 'Animals', 1),
         (pg_temp.tid('mapping-older'), 'breakers', 'Breakers', 2),
         (pg_temp.tid('mapping-older'), 'snipers', 'Snipers', 3)
  RETURNING edition_id, team_key, id
)
INSERT INTO test_ids
SELECT CASE edition_id WHEN pg_temp.tid('mapping-test') THEN 'team-'
                       WHEN pg_temp.tid('mapping-other') THEN 'other-team-'
                       ELSE 'older-team-' END || team_key, id
FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_entrants (edition_id, name_key, display_name, discord_user_id, sort_order)
  VALUES (pg_temp.tid('mapping-test'), 'rae red', 'Rae Red', NULL, 1),
         (pg_temp.tid('mapping-test'), 'sol one', 'Sol One', NULL, 2),
         (pg_temp.tid('mapping-test'), 'ava id', 'Ava Id', '990000000000000001', 3),
         (pg_temp.tid('mapping-test'), 'nobody', 'Nobody Known', NULL, 4),
         (pg_temp.tid('mapping-older'), 'rae red', 'Rae Red', NULL, 1),
         (pg_temp.tid('mapping-older'), 'sol one', 'Sol One', NULL, 2),
         (pg_temp.tid('mapping-older'), 'nobody', 'Nobody Known', NULL, 3)
  RETURNING edition_id, name_key, id
)
INSERT INTO test_ids
SELECT CASE WHEN edition_id = pg_temp.tid('mapping-older') THEN 'older-' ELSE '' END || replace(name_key, ' ', '-'), id
FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id, slot)
  VALUES
    -- Teams that play in Stage 1 (Snipers is in the season but not this stage).
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-1'), 'team:animals', NULL, pg_temp.tid('team-animals'), 1),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-1'), 'team:breakers', NULL, pg_temp.tid('team-breakers'), 10),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-1'), 'rae', pg_temp.tid('rae-red'), pg_temp.tid('team-animals'), 2),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-1'), 'sol', pg_temp.tid('sol-one'), NULL, 20),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-1'), 'nobody', pg_temp.tid('nobody'), NULL, 21),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-1'), 'ava', pg_temp.tid('ava-id'), NULL, 22),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-final'), 'rae', pg_temp.tid('rae-red'), NULL, 1),
    -- Earlier rosters: Rae was on Breakers in Stage 0 of this season; Sol on
    -- Animals and Nobody on Snipers in the older season.
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-0'), 'team:breakers', NULL, pg_temp.tid('team-breakers'), 1),
    (pg_temp.tid('mapping-test'), pg_temp.tid('stage-stage-0'), 'rae', pg_temp.tid('rae-red'), pg_temp.tid('team-breakers'), 2),
    (pg_temp.tid('mapping-older'), pg_temp.tid('stage-old'), 'rae', pg_temp.tid('older-rae-red'), pg_temp.tid('older-team-animals'), 1),
    (pg_temp.tid('mapping-older'), pg_temp.tid('stage-old'), 'sol', pg_temp.tid('older-sol-one'), pg_temp.tid('older-team-animals'), 2),
    (pg_temp.tid('mapping-older'), pg_temp.tid('stage-old'), 'nobody', pg_temp.tid('older-nobody'), pg_temp.tid('older-team-snipers'), 3)
  RETURNING stage_id, entry_key, id
)
INSERT INTO test_ids
SELECT 'entry-' || CASE stage_id WHEN pg_temp.tid('stage-final') THEN 'final-'
                                 WHEN pg_temp.tid('stage-stage-0') THEN 'stage0-'
                                 WHEN pg_temp.tid('stage-old') THEN 'old-' ELSE '' END || entry_key, id
FROM inserted
WHERE entry_key NOT LIKE 'team:%';

-- ---------------------------------------------------------------------------
-- 1. Grants: authenticated may call, anon may not; the member helper is private
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.results_admin_entrant_identities(bigint)',
    'public.results_admin_set_entry_team(bigint,bigint,bigint)',
    'public.results_admin_map_player(bigint,text)',
    'public.results_admin_unmap_player(bigint,jsonb)',
    'public.results_admin_stage_team_import(bigint)',
    'public.results_admin_set_stage_teams(bigint,jsonb)'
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
  FOREACH signature IN ARRAY ARRAY['private.results_discord_member(text)', 'private.results_stage_team_name(bigint,bigint)', 'private.results_alias_edition(bigint)'] LOOP
    IF has_function_privilege('anon', signature, 'EXECUTE')
      OR has_function_privilege('authenticated', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'an API role can execute the private helper %', signature;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.results_entrants', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.results_stage_entries', 'UPDATE') THEN
    RAISE EXCEPTION 'authenticated can write a results table directly';
  END IF;
END;
$$;
\echo ok 1 - only authenticated may call the team and mapping functions

-- ---------------------------------------------------------------------------
-- 2. A signed-in non-admin is refused and changes nothing
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  before_count bigint := (SELECT count(*) FROM private.results_admin_action_logs);
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000be02');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_entrant_identities(%s)', pg_temp.tid('mapping-test')),
    '42501', 'non-admin identity read');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, NULL)',
    pg_temp.tid('entry-rae'), pg_temp.entry_version(pg_temp.tid('entry-rae'))), '42501', 'non-admin team change');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$,
    pg_temp.tid('sol-one')), '42501', 'non-admin mapping');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_unmap_player(%s, NULL)', pg_temp.tid('rae-red')),
    '42501', 'non-admin unmapping');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_stage_team_import(%s)', pg_temp.tid('stage-stage-1')),
    '42501', 'non-admin import read');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_stage_teams(%s, '[{"stage_entry_id": %s, "expected_version": %s, "team_id": null}]')$q$,
    pg_temp.tid('stage-stage-1'), pg_temp.tid('entry-rae'), pg_temp.entry_version(pg_temp.tid('entry-rae'))), '42501', 'non-admin import');
  IF (SELECT count(*) FROM private.results_admin_action_logs) <> before_count
    OR pg_temp.team_of(pg_temp.tid('entry-rae')) <> pg_temp.tid('team-animals')
    OR (SELECT discord_user_id FROM public.results_entrants WHERE id = pg_temp.tid('sol-one')) IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.player_league_aliases WHERE league_player_key = 'solone')
    OR NOT (SELECT active FROM public.player_league_aliases WHERE league_key = 'shotgun_pro_league' AND league_player_key = 'raered')
  THEN
    RAISE EXCEPTION 'a refused call changed results or wrote a log row';
  END IF;
END;
$$;
\echo ok 2 - a signed-in non-admin is refused and changes nothing

-- ---------------------------------------------------------------------------
-- 3. Identities: the entrant's own ID first, then the Pro League alias
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  rows jsonb;
  row jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000be01');
  rows := pg_temp.call(format('SELECT public.results_admin_entrant_identities(%s)', pg_temp.tid('mapping-test')));
  IF jsonb_array_length(rows) <> 4 THEN
    RAISE EXCEPTION 'expected four entrants, got %', rows;
  END IF;

  SELECT value INTO row FROM jsonb_array_elements(rows) WHERE (value->>'entrant_id')::bigint = pg_temp.tid('rae-red');
  IF row->>'mapped_by' <> 'alias' OR row->>'resolved_discord_user_id' <> '990000000000000002'
    OR row->>'member_display_name' <> 'Parker Player' OR row->>'discord_user_id' IS NOT NULL
    OR (row->>'row_version')::bigint <> pg_temp.entrant_version(pg_temp.tid('rae-red'))
  THEN
    RAISE EXCEPTION 'alias mapping not resolved: %', row;
  END IF;

  SELECT value INTO row FROM jsonb_array_elements(rows) WHERE (value->>'entrant_id')::bigint = pg_temp.tid('ava-id');
  IF row->>'mapped_by' <> 'entrant' OR row->>'member_display_name' <> 'Avery Admin' THEN
    RAISE EXCEPTION 'entrant mapping not resolved: %', row;
  END IF;

  SELECT value INTO row FROM jsonb_array_elements(rows) WHERE (value->>'entrant_id')::bigint = pg_temp.tid('nobody');
  IF row->>'mapped_by' IS NOT NULL OR row->>'resolved_discord_user_id' IS NOT NULL OR row->>'member_display_name' IS NOT NULL THEN
    RAISE EXCEPTION 'an unmapped player resolved to someone: %', row;
  END IF;
END;
$$;
\echo ok 3 - identities resolve the entrant ID first, then the Pro League alias, with member names

-- ---------------------------------------------------------------------------
-- 4. Team assignment: move, remove, refusals, log and undo
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved jsonb;
  log_row private.results_admin_action_logs%ROWTYPE;
  rae bigint := pg_temp.tid('entry-rae');
  stale bigint;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000be01');
  stale := pg_temp.entry_version(rae);

  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    rae, stale, pg_temp.tid('team-animals')), '55000', 'same team');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    rae, stale, pg_temp.tid('other-team-snipers')), '22023', 'team of another edition');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    rae, stale, pg_temp.tid('team-snipers')), '22023', 'team of this season that is not in the stage');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    pg_temp.tid('entry-final-rae'), pg_temp.entry_version(pg_temp.tid('entry-final-rae')), pg_temp.tid('team-animals')),
    '22023', 'bracket stage');

  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    rae, stale, pg_temp.tid('team-breakers')));
  IF pg_temp.team_of(rae) <> pg_temp.tid('team-breakers') OR (saved->>'row_version')::bigint <> pg_temp.entry_version(rae) THEN
    RAISE EXCEPTION 'move to Breakers not saved: %', saved;
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.action_type <> 'entry_team' OR log_row.summary <> 'Stage 1: Rae Red moved from ANIMALS to BREAKERS'
    OR (log_row.changes->0->'before'->>'team_id')::bigint <> pg_temp.tid('team-animals')
  THEN
    RAISE EXCEPTION 'team log row wrong: % %', log_row.action_type, log_row.summary;
  END IF;

  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_entry_team(%s, %s, NULL)', rae, stale),
    'PT409', 'stale version');

  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, NULL)', rae, pg_temp.entry_version(rae)));
  IF pg_temp.team_of(rae) IS NOT NULL
    OR (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
      <> 'Stage 1: Rae Red removed from BREAKERS'
  THEN
    RAISE EXCEPTION 'removal not saved';
  END IF;

  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF pg_temp.team_of(rae) IS DISTINCT FROM pg_temp.tid('team-breakers') THEN
    RAISE EXCEPTION 'undo did not restore the team';
  END IF;
  -- Only this stage's roster changed.
  IF pg_temp.team_of(pg_temp.tid('entry-stage0-rae')) <> pg_temp.tid('team-breakers')
    OR pg_temp.team_of(pg_temp.tid('entry-old-rae')) <> pg_temp.tid('older-team-animals')
    OR pg_temp.team_of(pg_temp.tid('entry-final-rae')) IS NOT NULL
  THEN
    RAISE EXCEPTION 'a team change reached another stage or season';
  END IF;

  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    pg_temp.tid('entry-sol'), pg_temp.entry_version(pg_temp.tid('entry-sol')), pg_temp.tid('team-animals')));
  IF (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
    <> 'Stage 1: Sol One added to ANIMALS'
  THEN
    RAISE EXCEPTION 'adding a solo player to a team not logged';
  END IF;
  -- Back to the starting rosters for the import test: Rae on Animals, Sol solo.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  PERFORM pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    rae, pg_temp.entry_version(rae), pg_temp.tid('team-animals')));
END;
$$;
\echo ok 4 - teams move, clear and restore by undo; same team, foreign team, bracket stage and stale saves are refused

-- ---------------------------------------------------------------------------
-- 5. Player mapping is the league alias: map, remove, refusals, log and undo
-- ---------------------------------------------------------------------------

CREATE FUNCTION pg_temp.alias_of(p_key text) RETURNS public.player_league_aliases LANGUAGE sql STABLE
RETURN (SELECT alias FROM public.player_league_aliases AS alias WHERE alias.league_key = 'shotgun_pro_league' AND alias.league_player_key = p_key);

CREATE FUNCTION pg_temp.resolved(p_edition text, p_entrant text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  rows jsonb := pg_temp.call(format('SELECT public.results_admin_entrant_identities(%s)', pg_temp.tid(p_edition)));
BEGIN
  RETURN (SELECT value->>'resolved_discord_user_id' FROM jsonb_array_elements(rows)
          WHERE (value->>'entrant_id')::bigint = pg_temp.tid(p_entrant));
END;
$$;

CREATE FUNCTION pg_temp.mapping_snapshot(p_entrant_id bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT row->'mapping_snapshot' FROM public.results_entrants AS entrant
  CROSS JOIN LATERAL jsonb_array_elements(public.results_admin_entrant_identities(entrant.edition_id)) AS row
  WHERE entrant.id = p_entrant_id AND (row->>'entrant_id')::bigint = entrant.id
$$;

DO $$
DECLARE
  mapped jsonb;
  removed jsonb;
  cleared jsonb;
  snapshot jsonb;
  rival_id bigint;
  log_row private.results_admin_action_logs%ROWTYPE;
  nobody bigint := pg_temp.tid('nobody');
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000be01');

  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, 'not-an-id')$q$, nobody), '22023', 'malformed ID');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '123456789012345678')$q$, nobody), '22023', 'not a member');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '990000000000000001')$q$, nobody),
    '55000', 'member mapped on an entrant this season');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '990000000000000002')$q$, nobody),
    '55000', 'member mapped through an alias this season');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$, pg_temp.tid('rae-red')),
    '55000', 'player mapped through an alias');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$, pg_temp.tid('ava-id')),
    '55000', 'player mapped on the entrant');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_unmap_player(%s, %L)', nobody, pg_temp.mapping_snapshot(nobody)), '55000', 'unmapping an unmapped player');

  -- Only the older season contains another player already linked to this member.
  INSERT INTO public.results_entrants(edition_id, name_key, display_name, discord_user_id, sort_order)
  VALUES (pg_temp.tid('mapping-older'), 'older rival', 'Older Rival', '990000000000000003', 4);
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$, nobody),
    '55000', 'alias would assign two players to one member in an older season');
  IF (pg_temp.alias_of('nobodyknown')).league_key IS NOT NULL THEN
    RAISE EXCEPTION 'refused cross-season mapping left an alias';
  END IF;
  DELETE FROM public.results_entrants WHERE edition_id = pg_temp.tid('mapping-older') AND name_key = 'older rival';

  -- Mapping adds the league alias, so every season with that name resolves to the member.
  mapped := pg_temp.call(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$, nobody));
  IF NOT (pg_temp.alias_of('nobodyknown')).active OR (pg_temp.alias_of('nobodyknown')).discord_user_id <> '990000000000000003'
    OR (pg_temp.alias_of('nobodyknown')).source <> 'results_editor'
    OR (SELECT discord_user_id FROM public.results_entrants WHERE id = nobody) IS NOT NULL
    OR pg_temp.resolved('mapping-test', 'nobody') <> '990000000000000003'
    OR pg_temp.resolved('mapping-older', 'older-nobody') <> '990000000000000003'
  THEN
    RAISE EXCEPTION 'mapping did not add a league-wide alias: %', to_jsonb(pg_temp.alias_of('nobodyknown'));
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (mapped->>'action_id')::uuid;
  IF log_row.action_type <> 'player_alias' OR log_row.summary <> 'Nobody Known mapped to Riley Rival in every Pro League season' THEN
    RAISE EXCEPTION 'mapping log row wrong: % %', log_row.action_type, log_row.summary;
  END IF;

  -- Another editor replaced the displayed alias. The old confirmation cannot remove it.
  snapshot := pg_temp.mapping_snapshot(nobody);
  UPDATE public.player_league_aliases SET discord_user_id = '990000000000000001'
  WHERE league_key = 'shotgun_pro_league' AND league_player_key = 'nobodyknown';
  PERFORM pg_temp.refused(format('SELECT public.results_admin_unmap_player(%s, %L)', nobody, snapshot),
    'PT409', 'removing a newer mapping with a stale confirmation');
  IF (pg_temp.alias_of('nobodyknown')).active IS NOT TRUE THEN RAISE EXCEPTION 'replacement alias was removed'; END IF;
  UPDATE public.player_league_aliases SET discord_user_id = '990000000000000003'
  WHERE league_key = 'shotgun_pro_league' AND league_player_key = 'nobodyknown';

  -- Removing deactivates the alias everywhere; undo restores it, then undoing the map removes it.
  removed := pg_temp.call(format('SELECT public.results_admin_unmap_player(%s, %L)', nobody, pg_temp.mapping_snapshot(nobody)));
  IF (pg_temp.alias_of('nobodyknown')).active OR pg_temp.resolved('mapping-older', 'older-nobody') IS NOT NULL THEN
    RAISE EXCEPTION 'removal left the alias active';
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (removed->>'action_id')::uuid;
  IF log_row.summary <> 'Discord mapping removed from Nobody Known in every Pro League season' THEN
    RAISE EXCEPTION 'removal log row wrong: %', log_row.summary;
  END IF;
  INSERT INTO public.results_entrants(edition_id, name_key, display_name, discord_user_id, sort_order)
  VALUES (pg_temp.tid('mapping-older'), 'older rival', 'Older Rival', '990000000000000003', 4);
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', removed->>'action_id'),
    '55000', 'undo would restore a conflicting league-wide mapping');
  DELETE FROM public.results_entrants WHERE edition_id = pg_temp.tid('mapping-older') AND name_key = 'older rival';
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, removed->>'action_id'));
  IF NOT (pg_temp.alias_of('nobodyknown')).active THEN
    RAISE EXCEPTION 'undoing the removal did not re-activate the alias';
  END IF;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, mapped->>'action_id'));
  IF (pg_temp.alias_of('nobodyknown')).league_key IS NOT NULL THEN
    RAISE EXCEPTION 'undoing the map did not remove the added alias';
  END IF;

  -- A removed alias is re-activated by a later mapping.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$, nobody));
  PERFORM pg_temp.call(format('SELECT public.results_admin_unmap_player(%s, %L)', nobody, pg_temp.mapping_snapshot(nobody)));
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_map_player(%s, '990000000000000003')$q$, nobody));
  IF NOT (pg_temp.alias_of('nobodyknown')).active THEN
    RAISE EXCEPTION 'mapping did not re-activate a removed alias';
  END IF;

  -- A mapping kept on this season's player row is cleared, and undo puts it back.
  cleared := pg_temp.call(format('SELECT public.results_admin_unmap_player(%s, %L)', pg_temp.tid('ava-id'), pg_temp.mapping_snapshot(pg_temp.tid('ava-id'))));
  IF (SELECT discord_user_id FROM public.results_entrants WHERE id = pg_temp.tid('ava-id')) IS NOT NULL THEN
    RAISE EXCEPTION 'removal did not clear the entrant mapping';
  END IF;
  INSERT INTO public.results_entrants(edition_id, name_key, display_name)
  VALUES (pg_temp.tid('mapping-test'), 'direct undo rival', 'Direct Undo Rival') RETURNING id INTO rival_id;
  mapped := pg_temp.call(format('SELECT public.results_admin_map_player(%s, %L)', rival_id, '990000000000000001'));
  PERFORM pg_temp.refused(format('SELECT public.results_admin_undo(%L)', cleared->>'action_id'),
    '55000', 'the direct ID was reassigned to another player through their alias');
  IF (SELECT discord_user_id FROM public.results_entrants WHERE id = pg_temp.tid('ava-id')) IS NOT NULL THEN
    RAISE EXCEPTION 'refused undo assigned the member to a second player';
  END IF;
  PERFORM pg_temp.call(format('SELECT public.results_admin_undo(%L)', mapped->>'action_id'));
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, cleared->>'action_id'));
  IF (SELECT discord_user_id FROM public.results_entrants WHERE id = pg_temp.tid('ava-id')) <> '990000000000000001' THEN
    RAISE EXCEPTION 'undo did not restore the entrant mapping';
  END IF;
END;
$$;
\echo ok 5 - mapping adds or re-activates the league alias for every season; removal deactivates it or clears the entrant; refusals and undo hold

-- ---------------------------------------------------------------------------
-- 6. Import: each player's most recent earlier roster, confirmed in one action
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  proposal jsonb;
  row jsonb;
  changes jsonb;
  saved jsonb;
  log_row private.results_admin_action_logs%ROWTYPE;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000be01');
  proposal := pg_temp.call(format('SELECT public.results_admin_stage_team_import(%s)', pg_temp.tid('stage-stage-1')));
  -- Ava has no earlier stage, so only three players are proposed.
  IF jsonb_array_length(proposal) <> 3 THEN
    RAISE EXCEPTION 'expected three proposals, got %', proposal;
  END IF;

  -- Rae: Stage 0 of this season (Breakers) is more recent than the older season (Animals).
  SELECT value INTO row FROM jsonb_array_elements(proposal) WHERE (value->>'stage_entry_id')::bigint = pg_temp.tid('entry-rae');
  IF (row->>'team_id')::bigint <> pg_temp.tid('team-breakers') OR row->>'source' <> 'Mapping Test, Stage 0'
    OR NOT (row->>'available')::boolean THEN
    RAISE EXCEPTION 'Rae proposal wrong: %', row;
  END IF;
  -- Sol: the older season's Animals carries over to this season's ANIMALS by key.
  SELECT value INTO row FROM jsonb_array_elements(proposal) WHERE (value->>'stage_entry_id')::bigint = pg_temp.tid('entry-sol');
  IF (row->>'team_id')::bigint <> pg_temp.tid('team-animals') OR row->>'previous_team' <> 'Animals' THEN
    RAISE EXCEPTION 'Sol proposal wrong: %', row;
  END IF;
  -- Nobody: Snipers does not play in Stage 1, so it cannot carry over.
  SELECT value INTO row FROM jsonb_array_elements(proposal) WHERE (value->>'stage_entry_id')::bigint = pg_temp.tid('entry-nobody');
  IF (row->>'available')::boolean OR row->>'team_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Nobody proposal wrong: %', row;
  END IF;

  changes := (
    SELECT jsonb_agg(jsonb_build_object('stage_entry_id', value->'stage_entry_id',
      'expected_version', value->'expected_version', 'team_id', value->'team_id'))
    FROM jsonb_array_elements(proposal) WHERE (value->>'available')::boolean
  );
  saved := pg_temp.call(format('SELECT public.results_admin_set_stage_teams(%s, %L)', pg_temp.tid('stage-stage-1'), changes));
  IF (saved->>'changed')::integer <> 2
    OR pg_temp.team_of(pg_temp.tid('entry-rae')) <> pg_temp.tid('team-breakers')
    OR pg_temp.team_of(pg_temp.tid('entry-sol')) <> pg_temp.tid('team-animals')
    OR pg_temp.team_of(pg_temp.tid('entry-nobody')) IS NOT NULL
  THEN
    RAISE EXCEPTION 'import not applied: %', saved;
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.summary <> 'Stage 1: imported teams for 2 players' OR jsonb_array_length(log_row.changes) <> 2 THEN
    RAISE EXCEPTION 'import log row wrong: %', log_row.summary;
  END IF;
  IF pg_temp.team_of(pg_temp.tid('entry-stage0-rae')) <> pg_temp.tid('team-breakers')
    OR pg_temp.team_of(pg_temp.tid('entry-old-sol')) <> pg_temp.tid('older-team-animals') THEN
    RAISE EXCEPTION 'the import changed an earlier roster';
  END IF;

  -- The same changes again: stale versions, then nothing left to change.
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_stage_teams(%s, %L)', pg_temp.tid('stage-stage-1'), changes),
    'PT409', 'stale import');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_stage_teams(%s, '[{"stage_entry_id": %s, "expected_version": %s, "team_id": %s}]')$q$,
    pg_temp.tid('stage-stage-1'), pg_temp.tid('entry-sol'), pg_temp.entry_version(pg_temp.tid('entry-sol')), pg_temp.tid('team-animals')),
    '55000', 'nothing to change');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_stage_teams(%s, '[{"stage_entry_id": %s, "expected_version": %s, "team_id": %s}]')$q$,
    pg_temp.tid('stage-stage-1'), pg_temp.tid('entry-stage0-rae'), pg_temp.entry_version(pg_temp.tid('entry-stage0-rae')), pg_temp.tid('team-animals')),
    '22023', 'entry of another stage');

  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF pg_temp.team_of(pg_temp.tid('entry-rae')) <> pg_temp.tid('team-animals') OR pg_temp.team_of(pg_temp.tid('entry-sol')) IS NOT NULL THEN
    RAISE EXCEPTION 'undo did not restore the imported rosters';
  END IF;
END;
$$;
\echo ok 6 - import proposes the most recent earlier team of each player, applies the confirmed changes to this stage only, and undoes as one action

ROLLBACK;
