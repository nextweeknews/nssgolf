-- The site sidebar shows a signed-in player when they joined each community's Discord server in place
-- of that server's invitation. Join dates for the NSSR roster are not published, so the caller reads
-- only their own current memberships, matched through the Discord identity of their live session.
CREATE FUNCTION public.get_my_discord_memberships()
RETURNS TABLE (community text, joined_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH actor AS (SELECT private.current_discord_user_id() AS discord_user_id)
  -- One row per community the caller currently belongs to; the date is null if the scan had none.
  SELECT 'nss', min(member.joined_at)
  FROM public.discord_guild_members AS member, actor
  WHERE member.discord_user_id = actor.discord_user_id AND member.is_current_member
  HAVING count(*) > 0
  UNION ALL
  SELECT 'resort', min(member.joined_at)
  FROM public.nssr_discord_guild_members AS member, actor
  WHERE member.discord_user_id = actor.discord_user_id AND member.is_current_member
  HAVING count(*) > 0;
$$;

REVOKE ALL ON FUNCTION public.get_my_discord_memberships() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_discord_memberships() TO authenticated;
