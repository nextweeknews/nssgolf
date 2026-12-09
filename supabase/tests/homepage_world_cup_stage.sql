\set ON_ERROR_STOP on
\echo 1..5

-- The World Cup stage the homepage shows
-- (public.homepage_configuration.world_cup_stage), saved with the sections and
-- the Super League playoff setting through public.update_homepage_configuration:
-- who may read and change it, what a save checks, how it is logged, and that
-- pages loaded before it keep it as it is. The signed-in users are the local
-- fixture users created by `npm run dev:reset` (Avery Admin is a Discord
-- administrator in the seeded scan; Parker Player is not). The whole file runs
-- in one transaction that is rolled back.

BEGIN;

UPDATE public.homepage_configuration
SET sections = ARRAY['ranked', 'proleague', 'worldcup'], super_league_playoffs_visible = true, world_cup_stage = 'groups'
WHERE id = 'current';

CREATE FUNCTION pg_temp.login(p_user uuid, p_session uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  PERFORM set_config('request.jwt.claim.session_id', p_session::text, true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_user, 'session_id', p_session, 'role', 'authenticated')::text, true);
END;
$$;

-- Runs one statement as authenticated and requires it to fail with p_state.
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

-- The save as the dashboard sends it: the sections, the playoff setting and the
-- World Cup stage, and the values the page loaded.
CREATE FUNCTION pg_temp.save(p_stage text, p_expected_stage text) RETURNS text
LANGUAGE sql RETURN format(
  'SELECT public.update_homepage_configuration(ARRAY[''ranked'',''proleague'',''worldcup''], true, %s, ARRAY[''ranked'',''proleague'',''worldcup''], true, %s)',
  p_stage, p_expected_stage
);

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-0000000000f1', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-0000000000f2', '10000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. Grants: everyone reads the stage; only the save function changes it
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT has_column_privilege('anon', 'public.homepage_configuration', 'world_cup_stage', 'SELECT')
    OR NOT has_column_privilege('authenticated', 'public.homepage_configuration', 'world_cup_stage', 'SELECT')
    OR has_column_privilege('authenticated', 'public.homepage_configuration', 'world_cup_stage', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.homepage_configuration', 'UPDATE')
    OR has_function_privilege('anon', 'public.update_homepage_configuration(text[],boolean,text,text[],boolean,text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.update_homepage_configuration(text[],boolean,text,text[],boolean,text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.update_homepage_configuration(text[],boolean,text[],boolean)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.update_homepage_configuration(text[],text[])', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'homepage World Cup stage grants are wrong';
  END IF;
  IF (SELECT column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'homepage_configuration'
        AND column_name = 'world_cup_stage') IS DISTINCT FROM '''groups''::text'
  THEN
    RAISE EXCEPTION 'the World Cup groups are not shown by default';
  END IF;
END;
$$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.homepage_configuration WHERE id = 'current' AND world_cup_stage = 'groups') THEN
    RAISE EXCEPTION 'anon cannot read the World Cup stage';
  END IF;
END;
$$;
RESET ROLE;

\echo ok 1 - everyone may read the World Cup stage and it starts on the groups; only the save function changes it

-- ---------------------------------------------------------------------------
-- 2. A non-admin is refused
-- ---------------------------------------------------------------------------

SELECT pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000000f2');
SELECT pg_temp.refused(pg_temp.save('''bracket''', '''groups'''), '42501', 'non-admin save');

\echo ok 2 - a non-admin cannot change the World Cup stage

-- ---------------------------------------------------------------------------
-- 3. An admin's save is checked
-- ---------------------------------------------------------------------------

SELECT pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000f1');
SELECT pg_temp.refused(pg_temp.save('NULL', '''groups'''), '22023', 'no stage');
SELECT pg_temp.refused(pg_temp.save('''rosters''', '''groups'''), '22023', 'unknown stage');
SELECT pg_temp.refused(pg_temp.save('''bracket''', '''bracket'''), '55000', 'stale page');
SELECT pg_temp.refused(pg_temp.save('''bracket''', 'NULL'), '55000', 'page without the stage');
SELECT pg_temp.refused(pg_temp.save('''groups''', '''groups'''), '55000', 'no change');

\echo ok 3 - a save needs a known stage, the values the page loaded, and a change

-- ---------------------------------------------------------------------------
-- 4. Showing the bracket is saved, public, and logged
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved record;
  listed jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'proleague', 'worldcup'], true, 'bracket',
    ARRAY['ranked', 'proleague', 'worldcup'], true, 'groups'
  );
  SELECT to_jsonb(action) INTO listed
  FROM public.list_admin_actions(200) AS action
  WHERE action.action_id = saved.action_id;
  RESET ROLE;

  IF saved.world_cup_stage IS DISTINCT FROM 'bracket'
    OR saved.super_league_playoffs_visible IS DISTINCT FROM true
    OR saved.sections <> ARRAY['ranked', 'proleague', 'worldcup']
  THEN
    RAISE EXCEPTION 'save returned %', to_jsonb(saved);
  END IF;
  IF listed IS NULL
    OR listed->>'source' <> 'homepage'
    OR jsonb_array_length(listed->'changes') <> 1
    OR listed->'changes'->0->>'range' <> 'homepage-configuration:world-cup-stage'
    OR listed->'changes'->0->'headers' <> '["World Cup stage"]'::jsonb
    OR listed->'changes'->0->'before' <> '[["Groups"]]'::jsonb
    OR listed->'changes'->0->'after' <> '[["Bracket"]]'::jsonb
  THEN
    RAISE EXCEPTION 'showing the bracket was listed as %', listed;
  END IF;
END;
$$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.homepage_configuration WHERE id = 'current' AND world_cup_stage = 'bracket') THEN
    RAISE EXCEPTION 'anon does not read the bracket stage';
  END IF;
END;
$$;
RESET ROLE;

-- Changing all three together logs all three, in order.
DO $$
DECLARE
  saved record;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'worldcup', 'proleague'], false, 'groups',
    ARRAY['ranked', 'proleague', 'worldcup'], true, 'bracket'
  );
  RESET ROLE;
  IF (SELECT jsonb_agg(change->>'range' ORDER BY ordinality)
      FROM private.homepage_configuration_action_logs AS log,
           jsonb_array_elements(log.changes) WITH ORDINALITY AS item(change, ordinality)
      WHERE log.id = saved.action_id)
    <> '["homepage-configuration:sections", "homepage-configuration:super-league-playoffs", "homepage-configuration:world-cup-stage"]'::jsonb
  THEN
    RAISE EXCEPTION 'a save of all three was not logged as three changes';
  END IF;
END;
$$;

\echo ok 4 - showing the bracket is saved, public, and logged as Groups to Bracket

-- ---------------------------------------------------------------------------
-- 5. Pages loaded before this release save and keep the stage
-- ---------------------------------------------------------------------------

UPDATE public.homepage_configuration
SET sections = ARRAY['ranked', 'proleague', 'worldcup'], super_league_playoffs_visible = true, world_cup_stage = 'bracket'
WHERE id = 'current';

DO $$
DECLARE
  saved record;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'proleague', 'worldcup'], false,
    ARRAY['ranked', 'proleague', 'worldcup'], true
  );
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'proleague', 'worldcup', 'superleague'],
    ARRAY['ranked', 'proleague', 'worldcup']
  );
  RESET ROLE;

  IF NOT EXISTS (
    SELECT 1 FROM public.homepage_configuration
    WHERE id = 'current'
      AND sections = ARRAY['ranked', 'proleague', 'worldcup', 'superleague']
      AND NOT super_league_playoffs_visible
      AND world_cup_stage = 'bracket'
  ) THEN
    RAISE EXCEPTION 'an earlier save changed the World Cup stage';
  END IF;
END;
$$;

\echo ok 5 - pages loaded before the setting save their changes and leave the World Cup stage as it is

ROLLBACK;
