\set ON_ERROR_STOP on
\echo 1..3
BEGIN;

INSERT INTO auth.users (id) VALUES
  ('57000000-0000-0000-0000-000000000001'),
  ('57000000-0000-0000-0000-000000000002');
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider) VALUES
  ('971000000000000001', '57000000-0000-0000-0000-000000000001', '{"sub":"971000000000000001"}', 'discord'),
  ('971000000000000002', '57000000-0000-0000-0000-000000000002', '{"sub":"971000000000000002"}', 'discord');
INSERT INTO auth.sessions (id, user_id) VALUES
  ('58000000-0000-0000-0000-000000000001', '57000000-0000-0000-0000-000000000001'),
  ('58000000-0000-0000-0000-000000000002', '57000000-0000-0000-0000-000000000002');
INSERT INTO public.discord_guild_members (guild_id, discord_user_id, username, display_name, joined_at, is_current_member) VALUES
  ('971000000000000010', '971000000000000001', 'both', 'Both', '2023-03-14T12:00:00Z', true),
  ('971000000000000010', '971000000000000002', 'left', 'Left', '2022-01-01T00:00:00Z', false);

SET LOCAL ROLE service_role;
SELECT public.sync_nssr_discord_members('2100-01-01',
 '[{"guild_id":"1550493522451234847","discord_user_id":"971000000000000001","username":"both","display_name":"Both","is_bot":false,"joined_at":"2026-01-20T08:30:00Z"},
   {"guild_id":"1550493522451234847","discord_user_id":"971000000000000003","username":"other","display_name":"Other","is_bot":false,"joined_at":"2026-02-02T00:00:00Z"}]',
 '[]', '[]', '{}');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '57000000-0000-0000-0000-000000000001', true);
SELECT set_config('request.jwt.claim.session_id', '58000000-0000-0000-0000-000000000001', true);
DO $$
BEGIN
  IF (SELECT array_agg(community || '@' || joined_at::date ORDER BY community) FROM public.get_my_discord_memberships())
     IS DISTINCT FROM ARRAY['nss@2023-03-14', 'resort@2026-01-20'] THEN
    RAISE EXCEPTION 'A member of both servers did not get both join dates';
  END IF;
  IF has_column_privilege('authenticated', 'public.nssr_discord_guild_members', 'joined_at', 'SELECT') THEN
    RAISE EXCEPTION 'NSSR join dates became directly readable';
  END IF;
END $$;
\echo ok 1 - a signed-in member reads their own join date for each server

SELECT set_config('request.jwt.claim.sub', '57000000-0000-0000-0000-000000000002', true);
SELECT set_config('request.jwt.claim.session_id', '58000000-0000-0000-0000-000000000002', true);
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.get_my_discord_memberships()) THEN
    RAISE EXCEPTION 'A departed member or another player membership was reported';
  END IF;
END $$;
SELECT set_config('request.jwt.claim.session_id', '58000000-0000-0000-0000-000000000001', true);
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.get_my_discord_memberships()) THEN
    RAISE EXCEPTION 'Another user session was accepted';
  END IF;
END $$;
\echo ok 2 - departed members and borrowed sessions get no memberships

SET LOCAL ROLE anon;
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.get_my_discord_memberships()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Anonymous visitors can call the membership lookup';
  END IF;
END $$;
\echo ok 3 - anonymous visitors cannot call the membership lookup
ROLLBACK;
