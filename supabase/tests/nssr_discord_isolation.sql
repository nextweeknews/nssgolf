\set ON_ERROR_STOP on
\echo 1..4
BEGIN;

INSERT INTO auth.users (id) VALUES ('55000000-0000-0000-0000-000000000001');
INSERT INTO auth.identities (provider_id, user_id, identity_data, provider)
VALUES ('970000000000000001', '55000000-0000-0000-0000-000000000001', '{"sub":"970000000000000001"}', 'discord');
INSERT INTO auth.sessions (id, user_id)
VALUES ('56000000-0000-0000-0000-000000000001', '55000000-0000-0000-0000-000000000001');
INSERT INTO public.discord_guild_members (guild_id, discord_user_id, username, display_name)
VALUES ('970000000000000010','970000000000000001','player','NSS nickname');
INSERT INTO public.player_settings (discord_user_id, current_global_rank) VALUES ('970000000000000001','S3');

SET LOCAL ROLE service_role;
SELECT public.sync_nssr_discord_members('2100-01-01',
 '[{"guild_id":"1550493522451234847","discord_user_id":"970000000000000001","username":"player","display_name":"NSSR nickname","is_bot":false}]',
 '[{"guild_id":"1550493522451234847","role_id":"123","name":"Staff","position":1,"color":0,"is_managed":false,"is_mentionable":false,"is_hoisted":false},
   {"guild_id":"1550493522451234847","role_id":"1575367753521692692","name":"Ranked -17 (WR Random-9s)","position":2,"color":0,"is_managed":false,"is_mentionable":false,"is_hoisted":false},
   {"guild_id":"1550493522451234847","role_id":"1570343209845137478","name":"(WR) 74 Point Game","position":3,"color":0,"is_managed":false,"is_mentionable":false,"is_hoisted":false}]',
 '[{"guild_id":"1550493522451234847","discord_user_id":"970000000000000001","role_id":"123"},
   {"guild_id":"1550493522451234847","discord_user_id":"970000000000000001","role_id":"1575367753521692692"}]', ARRAY['970000000000000001']);
SET LOCAL ROLE anon;
DO $$
BEGIN
  IF (SELECT count(*) FROM public.nssr_qualified_personal_bests) <> 2
    OR NOT EXISTS (SELECT FROM public.nssr_qualified_personal_bests
      WHERE category='9-hole' AND score=-17 AND discord_user_id='970000000000000001' AND display_name='NSSR nickname')
    OR NOT EXISTS (SELECT FROM public.nssr_qualified_personal_bests
      WHERE category='Global' AND score=74 AND discord_user_id IS NULL)
    OR EXISTS (SELECT role_id FROM public.nssr_discord_roles WHERE role_id='123')
    OR EXISTS (SELECT role_id FROM public.nssr_discord_member_roles WHERE role_id='123')
    OR EXISTS (SELECT FROM public.nssr_personal_best_scores WHERE role_id='1572098402064273509')
    OR has_column_privilege('anon','public.nssr_discord_roles','position','SELECT')
    OR has_any_column_privilege('authenticated','public.nssr_qualified_personal_bests','UPDATE') THEN
    RAISE EXCEPTION 'Qualified personal bests exposed wrong scores, assignments, columns or privileges';
  END IF;
END $$;
\echo ok 1 - only qualified NSSR roles and current holders are publicly readable

SET LOCAL ROLE service_role;
INSERT INTO public.events (guild_id, name) VALUES ('970000000000000010','Same name'),('1550493522451234847','Same name');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','55000000-0000-0000-0000-000000000001',true);
SELECT set_config('request.jwt.claim.session_id','56000000-0000-0000-0000-000000000001',true);
INSERT INTO public.nssr_player_ranks (discord_user_id, current_global_rank) VALUES ('970000000000000001','A25');
UPDATE public.nssr_player_ranks SET max_global_rank_cs='S1' WHERE discord_user_id='970000000000000001';
INSERT INTO public.nssr_global_rank_moderation (discord_user_id, rank_key) VALUES ('970000000000000001','max_global_rank_cs');
DO $$
BEGIN
  IF (SELECT current_global_rank FROM public.player_settings WHERE discord_user_id='970000000000000001') IS DISTINCT FROM 'S3'
     OR (SELECT current_global_rank FROM public.nssr_player_ranks WHERE discord_user_id='970000000000000001') IS DISTINCT FROM 'A25'
     OR (SELECT display_name FROM public.discord_guild_members WHERE discord_user_id='970000000000000001') IS DISTINCT FROM 'NSS nickname'
     OR (SELECT display_name FROM public.nssr_discord_guild_members WHERE discord_user_id='970000000000000001') IS DISTINCT FROM 'NSSR nickname'
     OR EXISTS (SELECT FROM public.player_global_rank_moderation WHERE discord_user_id='970000000000000001')
     OR public.is_tournament_result_admin()
     OR (SELECT COUNT(name) FROM public.events WHERE name='Same name') <> 1 THEN
    RAISE EXCEPTION 'Server-specific ranks, nicknames, signups or moderation leaked across servers';
  END IF;
  IF has_function_privilege('authenticated', 'public.sync_nssr_discord_members(timestamptz,jsonb,jsonb,jsonb,text[])', 'EXECUTE')
    OR has_any_column_privilege('authenticated','public.nssr_discord_member_roles','INSERT') THEN
    RAISE EXCEPTION 'Browser can publish a role scan';
  END IF;
END $$;
\echo ok 2 - one player can own two ranks and NSSR staff authority stays in NSSR

SET LOCAL ROLE service_role;
DO $$
BEGIN
  BEGIN
    PERFORM public.sync_nssr_discord_members('2100-01-02',
      '[{"guild_id":"1550493522451234847","discord_user_id":"222","username":"new","display_name":"New","is_bot":false}]',
      '[]','[{"guild_id":"1550493522451234847","discord_user_id":"222","role_id":"404"}]','{}');
    RAISE EXCEPTION 'Invalid role assignment was accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF (SELECT completed_at FROM public.nssr_discord_guild_sync_state) IS DISTINCT FROM timestamptz '2100-01-01'
    OR NOT EXISTS (SELECT FROM public.nssr_discord_member_roles WHERE discord_user_id='970000000000000001') THEN
    RAISE EXCEPTION 'Incomplete scan was partially applied';
  END IF;
END $$;
\echo ok 3 - a failed NSSR scan rolls back members, roles and completion state

SELECT public.sync_nssr_discord_members('2100-01-03',
 '[{"guild_id":"1550493522451234847","discord_user_id":"222","username":"next","display_name":"New","is_bot":false}]','[]','[]','{}');
SELECT public.sync_nssr_discord_members('2100-01-02',
 '[{"guild_id":"1550493522451234847","discord_user_id":"970000000000000001","username":"old","display_name":"Old","is_bot":false}]',
 '[]','[]',ARRAY['970000000000000001']);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.nssr_qualified_personal_bests) OR public.is_nssr_rank_admin() OR EXISTS (SELECT discord_user_id FROM public.nssr_discord_guild_members WHERE discord_user_id='970000000000000001')
    OR NOT EXISTS (SELECT FROM public.discord_guild_members WHERE discord_user_id='970000000000000001' AND is_current_member)
    OR (SELECT current_global_rank FROM public.nssr_player_ranks WHERE discord_user_id='970000000000000001') IS DISTINCT FROM 'A25' THEN
    RAISE EXCEPTION 'Departure or stale retry corrupted memberships, roles or saved ranks';
  END IF;
  UPDATE public.nssr_player_ranks SET current_global_rank='S6' WHERE discord_user_id='970000000000000001';
  IF FOUND THEN RAISE EXCEPTION 'Departed member could edit NSSR ranks'; END IF;
END $$;
\echo ok 4 - departure and stale retries leave original membership and both saved ranks intact
ROLLBACK;
