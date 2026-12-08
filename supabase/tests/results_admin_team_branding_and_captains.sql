\set ON_ERROR_STOP on
\echo 1..7

-- Results editor team branding and captains: authorization, the logo bucket,
-- validation, concurrent-change refusal, audit rows, undo (including actions
-- logged before these columns existed) and the editor and public payloads.
-- Every results row here is invented. The signed-in users are the local
-- fixture users created by `npm run dev:reset` (Avery Admin holds the Discord
-- administrator role; Parker Player does not). The whole file runs in one
-- transaction that is rolled back.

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

CREATE FUNCTION pg_temp.brand(p_name text) RETURNS public.results_team_brands LANGUAGE sql STABLE
RETURN (SELECT brand FROM public.results_team_brands AS brand WHERE competition_key = 'proleague' AND team_name = p_name);

CREATE FUNCTION pg_temp.entry_version(p_id bigint) RETURNS bigint LANGUAGE sql STABLE
RETURN (SELECT row_version FROM public.results_stage_entries WHERE id = p_id);

CREATE FUNCTION pg_temp.captain(p_id bigint) RETURNS boolean LANGUAGE sql STABLE
RETURN (SELECT is_captain FROM public.results_stage_entries WHERE id = p_id);

-- ---------------------------------------------------------------------------
-- Invented results: a Pro League season with two teams in a stroke stage
-- ---------------------------------------------------------------------------

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-00000000bf01', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-00000000bf02', '10000000-0000-4000-8000-000000000002');

INSERT INTO public.results_competitions (competition_key, display_name, kind)
VALUES ('proleague', 'Shotgun Pro League', 'league')
ON CONFLICT (competition_key) DO NOTHING;

WITH inserted AS (
  INSERT INTO public.results_editions (competition_key, edition_key, label, ordinal, status)
  VALUES ('proleague', 'brand-test', 'Brand Test', 992, 'published'),
         ('proleague', 'brand-other', 'Brand Other', 993, 'published')
  RETURNING edition_key, id
)
INSERT INTO test_ids SELECT edition_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stages (edition_id, stage_key, label, format, sort_order, rules)
  VALUES (pg_temp.tid('brand-test'), 'stage-1', 'Stage 1', 'stroke', 1, '{"counting_rounds": 1}'),
         (pg_temp.tid('brand-test'), 'final', 'Final', 'bracket', 2, '{}')
  RETURNING stage_key, id
)
INSERT INTO test_ids SELECT 'stage-' || stage_key, id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_teams (edition_id, team_key, name, sort_order)
  VALUES (pg_temp.tid('brand-test'), 'animals', 'Test Animals', 1),
         (pg_temp.tid('brand-test'), 'breakers', 'Test Breakers', 2),
         -- The same name in another season, and a name that differs only in case.
         (pg_temp.tid('brand-other'), 'breakers', 'Test Breakers', 1),
         (pg_temp.tid('brand-other'), 'breakers-caps', 'TEST BREAKERS', 2)
  RETURNING edition_id, team_key, id
)
INSERT INTO test_ids
SELECT CASE edition_id WHEN pg_temp.tid('brand-test') THEN 'team-' ELSE 'other-team-' END || team_key, id FROM inserted;

INSERT INTO public.results_team_brands (competition_key, team_name, color_bg, color_fg, logo_path)
VALUES ('proleague', 'Test Animals', '#2b2020', '#ffffff', '/proleague/logos/animals.png');

WITH inserted AS (
  INSERT INTO public.results_entrants (edition_id, name_key, display_name, sort_order)
  VALUES (pg_temp.tid('brand-test'), 'cap one', 'Cap One', 1),
         (pg_temp.tid('brand-test'), 'cap two', 'Cap Two', 2),
         (pg_temp.tid('brand-test'), 'bree', 'Bree', 3),
         (pg_temp.tid('brand-test'), 'solo', 'Solo', 4)
  RETURNING name_key, id
)
INSERT INTO test_ids SELECT replace(name_key, ' ', '-'), id FROM inserted;

WITH inserted AS (
  INSERT INTO public.results_stage_entries (edition_id, stage_id, entry_key, entrant_id, team_id, slot, is_captain, details)
  VALUES
    (pg_temp.tid('brand-test'), pg_temp.tid('stage-stage-1'), 'team:animals', NULL, pg_temp.tid('team-animals'), 1, false, '{}'),
    (pg_temp.tid('brand-test'), pg_temp.tid('stage-stage-1'), 'team:breakers', NULL, pg_temp.tid('team-breakers'), 10, false, '{}'),
    (pg_temp.tid('brand-test'), pg_temp.tid('stage-stage-1'), 'cap-one', pg_temp.tid('cap-one'), pg_temp.tid('team-animals'), 2, true, '{}'),
    (pg_temp.tid('brand-test'), pg_temp.tid('stage-stage-1'), 'cap-two', pg_temp.tid('cap-two'), pg_temp.tid('team-animals'), 3, false, '{"team_counting_rounds": 2}'),
    (pg_temp.tid('brand-test'), pg_temp.tid('stage-stage-1'), 'bree', pg_temp.tid('bree'), pg_temp.tid('team-breakers'), 11, false, '{}'),
    (pg_temp.tid('brand-test'), pg_temp.tid('stage-stage-1'), 'solo', pg_temp.tid('solo'), NULL, 20, false, '{}')
  RETURNING entry_key, id
)
INSERT INTO test_ids SELECT 'entry-' || entry_key, id FROM inserted WHERE entry_key NOT LIKE 'team:%';

-- A logo an admin uploaded for Breakers, and one uploaded under another team's folder.
INSERT INTO storage.objects (bucket_id, name, metadata) VALUES
  ('team-logos', pg_temp.tid('team-breakers') || '/0b0b0b0b-0000-4000-8000-000000000001.png', '{"mimetype": "image/png"}'),
  ('team-logos', pg_temp.tid('team-animals') || '/0a0a0a0a-0000-4000-8000-000000000001.png', '{"mimetype": "image/png"}');

-- ---------------------------------------------------------------------------
-- 1. Grants, the logo bucket and its upload policy
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  signature text;
  bucket storage.buckets%ROWTYPE;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.results_admin_set_team_brand(bigint,bigint,text,text,text)',
    'public.results_admin_set_captain(bigint,bigint,boolean)'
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
  FOREACH signature IN ARRAY ARRAY['private.results_clear_moved_captain()', 'private.results_row_matches(jsonb,jsonb)'] LOOP
    IF has_function_privilege('anon', signature, 'EXECUTE')
      OR has_function_privilege('authenticated', signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'an API role can execute the private helper %', signature;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.results_team_brands', 'SELECT')
    OR has_table_privilege('authenticated', 'public.results_team_brands', 'UPDATE')
    OR has_table_privilege('anon', 'public.results_team_brands', 'SELECT')
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.results_team_brands'::regclass) THEN
    RAISE EXCEPTION 'results_team_brands is reachable through the Data API';
  END IF;
  SELECT * INTO bucket FROM storage.buckets WHERE id = 'team-logos';
  IF NOT bucket.public OR bucket.allowed_mime_types <> ARRAY['image/png'] OR bucket.file_size_limit <> 5242880 THEN
    RAISE EXCEPTION 'team-logos bucket is not public, PNG only, 5 MiB';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (qual LIKE '%team-logos%' OR with_check LIKE '%team-logos%') AND cmd <> 'INSERT'
  ) THEN
    RAISE EXCEPTION 'a team-logos policy allows more than uploads';
  END IF;
END;
$$;

-- An admin may upload a logo at <team>/<uuid>.png; a non-admin may not, nor any other name.
DO $$
DECLARE
  name_ok text := pg_temp.tid('team-breakers') || '/0b0b0b0b-0000-4000-8000-000000000002.png';
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000bf02');
  PERFORM pg_temp.refused(format($q$INSERT INTO storage.objects (bucket_id, name) VALUES ('team-logos', %L)$q$, name_ok),
    '42501', 'non-admin upload');
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000bf01');
  PERFORM pg_temp.refused($q$INSERT INTO storage.objects (bucket_id, name) VALUES ('team-logos', 'logo.png')$q$,
    '42501', 'upload outside a team folder');
  SET LOCAL ROLE authenticated;
  INSERT INTO storage.objects (bucket_id, name) VALUES ('team-logos', name_ok);
  RESET ROLE;
END;
$$;
\echo ok 1 - only authenticated may call; the logo bucket is public PNG and only admins upload to team folders

-- ---------------------------------------------------------------------------
-- 2. A signed-in non-admin is refused and changes nothing
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-00000000bf02');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, '#000000', '#ffffff', NULL)$q$,
    pg_temp.tid('team-breakers')), '42501', 'non-admin team edit');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_captain(%s, %s, true)',
    pg_temp.tid('entry-bree'), pg_temp.entry_version(pg_temp.tid('entry-bree'))), '42501', 'non-admin captain');
  IF (pg_temp.brand('Test Breakers')).id IS NOT NULL OR pg_temp.captain(pg_temp.tid('entry-bree')) THEN
    RAISE EXCEPTION 'a refused edit changed a row';
  END IF;
END;
$$;
\echo ok 2 - a signed-in non-admin is refused and changes nothing

-- ---------------------------------------------------------------------------
-- 3. Team colours and logos: one brand per name, validation, logging and undo
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  breakers bigint := pg_temp.tid('team-breakers');
  logo text := pg_temp.tid('team-breakers') || '/0b0b0b0b-0000-4000-8000-000000000001.png';
  saved jsonb;
  created jsonb;
  brand public.results_team_brands%ROWTYPE;
  log_row private.results_admin_action_logs%ROWTYPE;
  other jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000bf01');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, '#f1c232', NULL, NULL)$q$, breakers),
    '22023', 'one colour only');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, 'yellow', '#1c4487', NULL)$q$, breakers),
    '22023', 'not a hex code');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, NULL, NULL, %L)$q$,
    breakers, pg_temp.tid('team-animals') || '/0a0a0a0a-0000-4000-8000-000000000001.png'), '22023', 'another team logo');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, NULL, NULL, %L)$q$,
    breakers, breakers || '/0b0b0b0b-0000-4000-8000-0000000000ff.png'), '22023', 'logo never uploaded');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, NULL, NULL, '/proleague/logos/breakers.png')$q$,
    breakers), '22023', 'a site logo the team does not have');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, NULL, NULL, NULL)$q$, breakers),
    '55000', 'nothing changed');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, 1, '#f1c232', '#1c4487', NULL)$q$, breakers),
    'PT409', 'a version for a brand that does not exist');

  -- The first save creates the brand for the name.
  created := pg_temp.call(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, ' #F1C232 ', '#1c4487', %L)$q$, breakers, logo));
  brand := pg_temp.brand('Test Breakers');
  IF brand.color_bg <> '#f1c232' OR brand.color_fg <> '#1c4487' OR brand.logo_path <> logo
    OR (created->>'brand_version')::bigint <> brand.row_version THEN
    RAISE EXCEPTION 'team brand not saved: % % %', brand.color_bg, brand.color_fg, brand.logo_path;
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (created->>'action_id')::uuid;
  IF log_row.action_type <> 'team_details' OR log_row.summary <> 'Test Breakers: colours, logo, in every season'
    OR log_row.changes->0->'before' <> 'null'::jsonb THEN
    RAISE EXCEPTION 'brand log row wrong: % %', log_row.action_type, log_row.summary;
  END IF;
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, NULL, NULL, NULL)$q$, breakers),
    'PT409', 'no version for a brand that exists');
  PERFORM pg_temp.refused(format($q$SELECT public.results_admin_set_team_brand(%s, %s, NULL, NULL, NULL)$q$,
    breakers, brand.row_version - 1), 'PT409', 'stale version');

  -- The same name in another season shares it, edited from either season; another name does not.
  saved := pg_temp.call(format($q$SELECT public.results_admin_set_team_brand(%s, %s, '#f1c232', '#1c4487', NULL)$q$,
    pg_temp.tid('other-team-breakers'), brand.row_version));
  IF (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
    <> 'Test Breakers: logo removed, in every season' OR (pg_temp.brand('Test Breakers')).logo_path IS NOT NULL THEN
    RAISE EXCEPTION 'logo removal from the other season not saved or logged';
  END IF;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF (pg_temp.brand('Test Breakers')).logo_path <> logo THEN
    RAISE EXCEPTION 'undo did not restore the logo';
  END IF;
  other := pg_temp.call($q$SELECT public.results_admin_edition('proleague', 'brand-other')$q$);
  IF (SELECT value->>'logo_path' FROM jsonb_array_elements(other->'teams') WHERE value->>'name' = 'Test Breakers') <> logo
    OR (SELECT value->>'color_bg' FROM jsonb_array_elements(other->'teams') WHERE value->>'name' = 'TEST BREAKERS') IS NOT NULL THEN
    RAISE EXCEPTION 'the brand did not follow the exact team name';
  END IF;

  -- Keeping a site logo while changing colours.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_team_brand(%s, %s, '#f1c232', '#1c4487', '/proleague/logos/animals.png')$q$,
    pg_temp.tid('team-animals'), (pg_temp.brand('Test Animals')).row_version));
  IF (pg_temp.brand('Test Animals')).color_bg <> '#f1c232' THEN
    RAISE EXCEPTION 'keeping a site logo while changing colours failed';
  END IF;

  -- Undoing the creation removes the brand.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_team_brand(%s, %s, NULL, NULL, %L)$q$,
    breakers, (pg_temp.brand('Test Breakers')).row_version, logo));
  saved := (SELECT jsonb_build_object('action_id', id) FROM private.results_admin_action_logs
            WHERE action_type = 'team_details' ORDER BY created_at DESC, id LIMIT 1);
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, created->>'action_id'));
  IF (pg_temp.brand('Test Breakers')).id IS NOT NULL THEN
    RAISE EXCEPTION 'undoing the first save did not remove the brand';
  END IF;
  -- Back to a branded Breakers for the payload checks.
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_set_team_brand(%s, NULL, '#f1c232', '#1c4487', %L)$q$, breakers, logo));
END;
$$;
\echo ok 3 - one brand per exact team name: it validates, saves from any season, logs and undoes; stale and empty saves are refused

-- ---------------------------------------------------------------------------
-- 4. Captains: one per team and stage, cleared by a move, restored by undo
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  one bigint := pg_temp.tid('entry-cap-one');
  two bigint := pg_temp.tid('entry-cap-two');
  saved jsonb;
  moved jsonb;
  log_row private.results_admin_action_logs%ROWTYPE;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000bf01');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_captain(%s, %s, true)',
    pg_temp.tid('entry-solo'), pg_temp.entry_version(pg_temp.tid('entry-solo'))), '22023', 'solo player');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_captain(%s, %s, true)',
    one, pg_temp.entry_version(one)), '55000', 'already captain');
  PERFORM pg_temp.refused(format('SELECT public.results_admin_set_captain(%s, %s, true)',
    two, pg_temp.entry_version(two) - 1), 'PT409', 'stale version');

  saved := pg_temp.call(format('SELECT public.results_admin_set_captain(%s, %s, true)', two, pg_temp.entry_version(two)));
  IF NOT pg_temp.captain(two) OR pg_temp.captain(one) THEN
    RAISE EXCEPTION 'new captain did not replace the old one';
  END IF;
  SELECT * INTO log_row FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid;
  IF log_row.action_type <> 'entry_captain' OR jsonb_array_length(log_row.changes) <> 2
    OR log_row.summary <> 'Stage 1: Cap Two made captain of Test Animals, replacing Cap One' THEN
    RAISE EXCEPTION 'captain log row wrong: %', log_row.summary;
  END IF;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF NOT pg_temp.captain(one) OR pg_temp.captain(two) THEN
    RAISE EXCEPTION 'undo did not restore the previous captain';
  END IF;

  -- A captain moved to another team is no longer captain; undoing the move restores both.
  moved := pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, %s)',
    one, pg_temp.entry_version(one), pg_temp.tid('team-breakers')));
  IF pg_temp.captain(one) THEN
    RAISE EXCEPTION 'a moved player kept the captaincy';
  END IF;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, moved->>'action_id'));
  IF NOT pg_temp.captain(one) THEN
    RAISE EXCEPTION 'undoing the move did not restore the captain';
  END IF;

  saved := pg_temp.call(format('SELECT public.results_admin_set_captain(%s, %s, false)', one, pg_temp.entry_version(one)));
  IF pg_temp.captain(one)
    OR (SELECT summary FROM private.results_admin_action_logs WHERE id = (saved->>'action_id')::uuid)
      <> 'Stage 1: Cap One removed as captain of Test Animals' THEN
    RAISE EXCEPTION 'captain removal not saved or logged';
  END IF;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
END;
$$;
\echo ok 4 - captains replace one another per team and stage, a move clears the captaincy, and undo restores each

-- ---------------------------------------------------------------------------
-- 5. An action logged before the new columns existed can still be undone
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  bree bigint := pg_temp.tid('entry-bree');
  saved jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000bf01');
  saved := pg_temp.call(format('SELECT public.results_admin_set_entry_team(%s, %s, NULL)', bree, pg_temp.entry_version(bree)));
  -- As an older log row: its stage entry rows have no is_captain.
  UPDATE private.results_admin_action_logs
  SET changes = jsonb_build_array(changes->0
    || jsonb_build_object('before', (changes->0->'before') - 'is_captain', 'after', (changes->0->'after') - 'is_captain'))
  WHERE id = (saved->>'action_id')::uuid;
  PERFORM pg_temp.call(format($q$SELECT public.results_admin_undo(%L)$q$, saved->>'action_id'));
  IF (SELECT team_id FROM public.results_stage_entries WHERE id = bree) <> pg_temp.tid('team-breakers') OR pg_temp.captain(bree) THEN
    RAISE EXCEPTION 'undoing an older logged action failed';
  END IF;
  IF NOT private.results_row_matches('{"a": 1, "b": 2, "updated_at": "x"}', '{"a": 1}')
    OR private.results_row_matches('{"a": 1, "b": 2}', '{"a": 2}')
    OR private.results_row_matches('{"a": 1}', NULL)
    OR NOT private.results_row_matches(NULL, NULL) THEN
    RAISE EXCEPTION 'row matching wrong';
  END IF;
END;
$$;
\echo ok 5 - an action logged before captains existed is still undoable

-- ---------------------------------------------------------------------------
-- 6. The editor payload and the public payload carry branding and captains
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  admin_payload jsonb;
  public_payload jsonb;
  team jsonb;
  entry jsonb;
BEGIN
  PERFORM pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000bf01');
  admin_payload := pg_temp.call($q$SELECT public.results_admin_edition('proleague', 'brand-test')$q$);
  SELECT value INTO team FROM jsonb_array_elements(admin_payload->'teams') WHERE (value->>'id')::bigint = pg_temp.tid('team-animals');
  IF team->>'color_bg' <> '#f1c232' OR team->>'logo_path' <> '/proleague/logos/animals.png' OR team->'brand_version' IS NULL THEN
    RAISE EXCEPTION 'editor team row wrong: %', team;
  END IF;
  SELECT value INTO entry FROM jsonb_array_elements(admin_payload->'stage_entries') WHERE (value->>'id')::bigint = pg_temp.tid('entry-cap-two');
  IF (entry->>'is_captain')::boolean OR (entry->>'team_counting_rounds')::integer <> 2 THEN
    RAISE EXCEPTION 'editor entry row wrong: %', entry;
  END IF;

  SET LOCAL ROLE anon;
  public_payload := public.published_tournament_results('proleague', 'brand-test');
  RESET ROLE;
  SELECT value INTO team FROM jsonb_array_elements(public_payload->'teams') WHERE (value->>'id')::bigint = pg_temp.tid('team-breakers');
  IF team->>'color_fg' <> '#1c4487' OR team->>'logo_path' IS NULL OR team ? 'brand_version' THEN
    RAISE EXCEPTION 'public team row wrong: %', team;
  END IF;
  SELECT value INTO entry FROM jsonb_array_elements(public_payload->'stage_entries') WHERE (value->>'id')::bigint = pg_temp.tid('entry-cap-one');
  IF NOT (entry->>'is_captain')::boolean THEN
    RAISE EXCEPTION 'public entry row has no captain: %', entry;
  END IF;
END;
$$;
\echo ok 6 - the editor and public payloads carry the brand of each team name and the captains

-- The starting brands are the colours and logo files the site used before, by
-- the team names the results use, ready for the editor to change.
DO $$
DECLARE
  brand public.results_team_brands;
BEGIN
  IF (SELECT count(*) FROM public.results_team_brands
      WHERE competition_key = 'proleague' AND logo_path LIKE '/proleague/logos/%') < 18 THEN
    RAISE EXCEPTION 'the starting team brands are missing';
  END IF;
  SELECT * INTO brand FROM public.results_team_brands WHERE competition_key = 'proleague' AND team_name = 'Terrific Tigers';
  IF brand.color_bg IS DISTINCT FROM '#fe6d01' OR brand.color_fg IS DISTINCT FROM '#000000'
    OR brand.logo_path IS DISTINCT FROM '/proleague/logos/terrific-tigers.png' THEN
    RAISE EXCEPTION 'Terrific Tigers did not start with its colours and logo: %', to_jsonb(brand);
  END IF;
  SELECT * INTO brand FROM public.results_team_brands WHERE competition_key = 'proleague' AND team_name = 'Flag Smokers';
  IF brand.color_bg IS DISTINCT FROM '#03384b' OR brand.logo_path IS DISTINCT FROM '/proleague/logos/flag-smokers.png' THEN
    RAISE EXCEPTION 'Flag Smokers did not start with its colours and logo: %', to_jsonb(brand);
  END IF;
END;
$$;
\echo ok 7 - every team the site styled starts with its colours and logo file

ROLLBACK;
