\set ON_ERROR_STOP on
\echo 1..4

-- The homepage sections (public.homepage_configuration and
-- public.update_homepage_configuration): who may read and change them, what a
-- save checks, and that each save is logged and listed on the Action Logs
-- page. The signed-in users are the local fixture users created by
-- `npm run dev:reset` (Avery Admin is a Discord administrator in the seeded
-- scan; Parker Player is not). The whole file runs in one transaction that is
-- rolled back.

BEGIN;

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

CREATE FUNCTION pg_temp.save(p_sections text, p_expected text) RETURNS text
LANGUAGE sql RETURN format(
  'SELECT public.update_homepage_configuration(%L::text[], %L::text[])', p_sections, p_expected
);

INSERT INTO auth.sessions (id, user_id) VALUES
  ('a0000000-0000-4000-8000-0000000000c1', '10000000-0000-4000-8000-000000000001'),
  ('a0000000-0000-4000-8000-0000000000c2', '10000000-0000-4000-8000-000000000002')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 1. Grants: everyone reads the one row; nobody writes it directly
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT has_column_privilege('anon', 'public.homepage_configuration', 'sections', 'SELECT')
    OR has_table_privilege('anon', 'public.homepage_configuration', 'INSERT')
    OR has_table_privilege('authenticated', 'public.homepage_configuration', 'UPDATE')
    OR has_table_privilege('authenticated', 'public.homepage_configuration', 'DELETE')
    OR has_column_privilege('anon', 'public.homepage_configuration', 'updated_by_user_id', 'SELECT')
    OR has_table_privilege('authenticated', 'private.homepage_configuration_action_logs', 'SELECT')
    OR has_function_privilege('anon', 'public.update_homepage_configuration(text[], text[])', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.update_homepage_configuration(text[], text[])', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'homepage configuration grants are wrong';
  END IF;
  IF (SELECT array_agg(sections) FROM public.homepage_configuration)
    IS DISTINCT FROM ARRAY[ARRAY['ranked', 'proleague', 'superleague']]
  THEN
    RAISE EXCEPTION 'homepage configuration does not start with Ranked League, Pro League, Super League';
  END IF;
END;
$$;

\echo ok 1 - everyone may read the homepage sections; only the save function changes them

-- ---------------------------------------------------------------------------
-- 2. A non-admin is refused
-- ---------------------------------------------------------------------------

SELECT pg_temp.login('10000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-0000000000c2');
SELECT pg_temp.refused(pg_temp.save('{ranked,proleague}', '{ranked,proleague,superleague}'), '42501', 'non-admin save');

\echo ok 2 - a non-admin cannot change the homepage sections

-- ---------------------------------------------------------------------------
-- 3. An admin's save is checked
-- ---------------------------------------------------------------------------

SELECT pg_temp.login('10000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000c1');
SELECT pg_temp.refused(pg_temp.save('{ranked,superleague}', '{ranked,proleague,superleague}'), '22023', 'without the Pro League');
SELECT pg_temp.refused(pg_temp.save('{ranked,proleague,ranked}', '{ranked,proleague,superleague}'), '22023', 'a section twice');
SELECT pg_temp.refused(pg_temp.save('{ranked,proleague,gpi}', '{ranked,proleague,superleague}'), '22023', 'an unknown section');
SELECT pg_temp.refused(pg_temp.save('{proleague,ranked}', '{ranked,proleague}'), '55000', 'stale page');
SELECT pg_temp.refused(pg_temp.save('{ranked,proleague,superleague}', '{ranked,proleague,superleague}'), '55000', 'no change');

\echo ok 3 - a save needs both leagues, known sections once each, the order the page loaded, and a change

-- ---------------------------------------------------------------------------
-- 4. A valid save changes the row, is logged and is listed
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  saved record;
  listed jsonb;
BEGIN
  SET LOCAL ROLE authenticated;
  SELECT * INTO saved FROM public.update_homepage_configuration(
    ARRAY['ranked', 'worldcup', 'proleague'], ARRAY['ranked', 'proleague', 'superleague']
  );
  SELECT to_jsonb(action) INTO listed
  FROM public.list_admin_actions(200) AS action
  WHERE action.action_id = saved.action_id;
  RESET ROLE;

  IF saved.sections IS DISTINCT FROM ARRAY['ranked', 'worldcup', 'proleague'] THEN
    RAISE EXCEPTION 'save returned %', to_jsonb(saved);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.homepage_configuration WHERE sections = ARRAY['ranked', 'worldcup', 'proleague']
  ) THEN
    RAISE EXCEPTION 'homepage sections were not saved';
  END IF;
  IF listed IS NULL
    OR listed->>'source' <> 'homepage'
    OR listed->>'event_display_name' <> 'Homepage'
    OR (listed->>'can_undo')::boolean
    OR listed->'changes'->0->'before' <> '[["Ranked League, Shotgun Pro League, Super League"]]'::jsonb
    OR listed->'changes'->0->'after' <> '[["Ranked League, World Cup, Shotgun Pro League"]]'::jsonb
  THEN
    RAISE EXCEPTION 'homepage save was listed as %', listed;
  END IF;
END;
$$;

\echo ok 4 - a valid save changes the order, and the Action Logs page lists it without an undo

ROLLBACK;
