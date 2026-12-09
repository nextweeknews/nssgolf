\set ON_ERROR_STOP on
\echo 1..5

-- The homepage's Super League playoff setting
-- (public.homepage_configuration.super_league_playoffs_visible), saved with the
-- sections through public.update_homepage_configuration: who may read and
-- change it, what a save checks, how it is logged, and that pages loaded before
-- it keep it as it is. The signed-in users are the local fixture users created
-- by `npm run dev:reset` (Avery Admin is a Discord administrator in the seeded
-- scan; Parker Player is not). The whole file runs in one transaction that is
-- rolled back.

BEGIN;

UPDATE public.homepage_configuration
SET sections = ARRAY['ranked', 'proleague', 'superleague'], super_league_playoffs_visible = true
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

-- The save as the dashboard sends it: the sections and playoff setting, and
-- the values the page loaded.
CREATE FUNCTION pg_temp.save(p_visible text, p_expected_visible text) RETURNS text
LANGUAGE sql RETURN format(
  'SELECT public.update_homepage_configuration(ARRAY[''ranked'',''proleague'',''superleague''], %s, ARRAY[''ranked'',''proleague'',''superleague''], %s)',
  p_visible, p_expected_visible
);

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-0000000000e1', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-0000000000e2', '10000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. Grants: everyone reads the setting; only the save function changes it
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT has_column_privilege('anon', 'public.homepage_configuration', 'super_league_playoffs_visible', 'SELECT')
    OR NOT has_column_privilege('authenticated', 'public.homepage_configuration', 'super_league_playoffs_visible', 'SELECT')
    OR has_column_privilege('authenticated', 'public.homepage_configuration', 'super_league_playoffs_visible', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.homepage_configuration', 'UPDATE')
    OR has_function_privilege('anon', 'public.update_homepage_configuration(text[],boolean,text[],boolean)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.update_homepage_configuration(text[],boolean,text[],boolean)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.update_homepage_configuration(text[],text[])', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'homepage Super League playoff grants are wrong';
  END IF;
  IF (SELECT column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'homepage_configuration'
        AND column_name = 'super_league_playoffs_visible') IS DISTINCT FROM 'true'
  THEN
    RAISE EXCEPTION 'the playoffs are not shown by default';
  END IF;
END;
$$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.homepage_configuration WHERE id = 'current' AND super_league_playoffs_visible) THEN
    RAISE EXCEPTION 'anon cannot read the playoff setting';
  END IF;
END;
$$;
RESET ROLE;

\echo ok 1 - everyone may read the playoff setting and it starts shown; only the save function changes it

-- ---------------------------------------------------------------------------
-- 2. A non-admin is refused
-- ---------------------------------------------------------------------------

SELECT pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000000e2');
SELECT pg_temp.refused(pg_temp.save('false', 'true'), '42501', 'non-admin save');

\echo ok 2 - a non-admin cannot change the playoff setting

-- ---------------------------------------------------------------------------
-- 3. An admin's save is checked
-- ---------------------------------------------------------------------------

SELECT pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000e1');
SELECT pg_temp.refused(pg_temp.save('NULL', 'true'), '22023', 'no playoff setting');
SELECT pg_temp.refused(pg_temp.save('false', 'false'), '55000', 'stale page');
SELECT pg_temp.refused(pg_temp.save('false', 'NULL'), '55000', 'page without the setting');
SELECT pg_temp.refused(pg_temp.save('true', 'true'), '55000', 'no change');

\echo ok 3 - a save needs a setting, the values the page loaded, and a change

-- ---------------------------------------------------------------------------
-- 4. Hiding the playoffs is saved, public, and logged
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved record;
  listed jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'proleague', 'superleague'], false,
    ARRAY['ranked', 'proleague', 'superleague'], true
  );
  SELECT to_jsonb(action) INTO listed
  FROM public.list_admin_actions(200) AS action
  WHERE action.action_id = saved.action_id;
  RESET ROLE;

  IF saved.super_league_playoffs_visible IS DISTINCT FROM false
    OR saved.sections <> ARRAY['ranked', 'proleague', 'superleague']
  THEN
    RAISE EXCEPTION 'save returned %', to_jsonb(saved);
  END IF;
  IF listed IS NULL
    OR listed->>'source' <> 'homepage'
    OR jsonb_array_length(listed->'changes') <> 1
    OR listed->'changes'->0->>'range' <> 'homepage-configuration:super-league-playoffs'
    OR listed->'changes'->0->'headers' <> '["Super League playoffs"]'::jsonb
    OR listed->'changes'->0->'before' <> '[["Shown"]]'::jsonb
    OR listed->'changes'->0->'after' <> '[["Hidden"]]'::jsonb
  THEN
    RAISE EXCEPTION 'hiding the playoffs was listed as %', listed;
  END IF;
END;
$$;

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.homepage_configuration WHERE id = 'current' AND NOT super_league_playoffs_visible) THEN
    RAISE EXCEPTION 'anon does not read the hidden playoffs';
  END IF;
END;
$$;
RESET ROLE;

-- Changing the sections and the setting together logs both.
DO $$
DECLARE
  saved record;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'superleague', 'proleague'], true,
    ARRAY['ranked', 'proleague', 'superleague'], false
  );
  RESET ROLE;
  IF (SELECT jsonb_agg(change->>'range' ORDER BY ordinality)
      FROM private.homepage_configuration_action_logs AS log,
           jsonb_array_elements(log.changes) WITH ORDINALITY AS item(change, ordinality)
      WHERE log.id = saved.action_id)
    <> '["homepage-configuration:sections", "homepage-configuration:super-league-playoffs"]'::jsonb
  THEN
    RAISE EXCEPTION 'a save of both was not logged as two changes';
  END IF;
END;
$$;

\echo ok 4 - hiding the playoffs is saved, public, and logged as Shown to Hidden

-- ---------------------------------------------------------------------------
-- 5. A page loaded before this release saves the sections and keeps the setting
-- ---------------------------------------------------------------------------

UPDATE public.homepage_configuration
SET sections = ARRAY['ranked', 'proleague', 'superleague'], super_league_playoffs_visible = false
WHERE id = 'current';

DO $$
DECLARE
  saved record;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'proleague', 'superleague', 'worldcup'],
    ARRAY['ranked', 'proleague', 'superleague']
  );
  RESET ROLE;

  IF NOT EXISTS (
    SELECT 1 FROM public.homepage_configuration
    WHERE id = 'current'
      AND sections = ARRAY['ranked', 'proleague', 'superleague', 'worldcup']
      AND NOT super_league_playoffs_visible
  ) THEN
    RAISE EXCEPTION 'the earlier call changed the playoff setting';
  END IF;
END;
$$;

\echo ok 5 - a page loaded before the setting saves the sections and leaves the playoffs hidden

ROLLBACK;
