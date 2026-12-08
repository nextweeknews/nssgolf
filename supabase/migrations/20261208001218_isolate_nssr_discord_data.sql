-- Existing web clients and authorization functions read the original roster by user ID.
-- Keep the NSSR roster in its own relations, including its completed scan generation.
CREATE TABLE public.nssr_discord_guild_members (
  LIKE public.discord_guild_members INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES,
  CHECK (guild_id = '1550493522451234847')
);
CREATE TABLE public.nssr_discord_roles (
  LIKE public.discord_roles INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES,
  CHECK (guild_id = '1550493522451234847')
);
CREATE TABLE public.nssr_discord_member_roles (
  LIKE public.discord_member_roles INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES,
  FOREIGN KEY (guild_id, discord_user_id) REFERENCES public.nssr_discord_guild_members ON DELETE CASCADE,
  FOREIGN KEY (guild_id, role_id) REFERENCES public.nssr_discord_roles ON DELETE CASCADE
);
CREATE TABLE public.nssr_discord_guild_sync_state (
  guild_id text PRIMARY KEY CHECK (guild_id = '1550493522451234847'),
  completed_at timestamptz NOT NULL,
  rank_admin_ids text[] NOT NULL
);
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.nssr_discord_guild_members
FOR EACH ROW EXECUTE FUNCTION public.set_discord_sync_updated_at();
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.nssr_discord_roles
FOR EACH ROW EXECUTE FUNCTION public.set_discord_sync_updated_at();

-- Copy the existing rank validation rules while retaining a single account/profile per player.
CREATE TABLE public.nssr_player_ranks (
  LIKE public.player_settings INCLUDING CONSTRAINTS INCLUDING DEFAULTS,
  PRIMARY KEY (discord_user_id)
);
ALTER TABLE public.nssr_player_ranks DROP COLUMN user_id, DROP COLUMN country_1,
  DROP COLUMN country_2, DROP COLUMN time_zone;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.nssr_player_ranks
FOR EACH ROW EXECUTE FUNCTION public.set_player_settings_updated_at();

CREATE TABLE public.nssr_global_rank_moderation (
  discord_user_id text NOT NULL REFERENCES public.nssr_player_ranks ON DELETE CASCADE,
  rank_key text NOT NULL CHECK (rank_key IN ('current_global_rank','max_global_rank_no_cs','max_global_rank_cs')),
  hidden_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (discord_user_id, rank_key)
);
ALTER PUBLICATION supabase_realtime ADD TABLE public.nssr_global_rank_moderation;

ALTER TABLE public.nssr_discord_guild_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nssr_discord_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nssr_discord_member_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nssr_discord_guild_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nssr_player_ranks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nssr_global_rank_moderation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.nssr_discord_guild_members, public.nssr_discord_roles, public.nssr_discord_member_roles,
  public.nssr_discord_guild_sync_state, public.nssr_player_ranks, public.nssr_global_rank_moderation
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.nssr_discord_guild_members, public.nssr_discord_roles, public.nssr_discord_member_roles,
  public.nssr_discord_guild_sync_state, public.nssr_player_ranks, public.nssr_global_rank_moderation TO service_role;

-- Publish only the roster fields needed by the per-server records board.
GRANT SELECT (discord_user_id, username, display_name, avatar_url, server_avatar_url, is_current_member)
ON public.nssr_discord_guild_members TO anon, authenticated;
CREATE POLICY current_members ON public.nssr_discord_guild_members FOR SELECT TO anon, authenticated
USING (is_current_member);
GRANT SELECT (discord_user_id, current_global_rank, max_global_rank_no_cs, max_global_rank_cs)
ON public.nssr_player_ranks TO anon, authenticated;
GRANT INSERT (discord_user_id, current_global_rank, max_global_rank_no_cs, max_global_rank_cs),
  UPDATE (current_global_rank, max_global_rank_no_cs, max_global_rank_cs)
ON public.nssr_player_ranks TO authenticated;
CREATE POLICY read_ranks ON public.nssr_player_ranks FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY insert_own_ranks ON public.nssr_player_ranks FOR INSERT TO authenticated WITH CHECK (
  discord_user_id = (SELECT private.current_discord_user_id()) AND EXISTS (
    SELECT 1 FROM public.nssr_discord_guild_members m
    WHERE m.discord_user_id = nssr_player_ranks.discord_user_id AND m.is_current_member
  )
);
CREATE POLICY update_own_ranks ON public.nssr_player_ranks FOR UPDATE TO authenticated USING (
  discord_user_id = (SELECT private.current_discord_user_id()) AND EXISTS (
    SELECT 1 FROM public.nssr_discord_guild_members m
    WHERE m.discord_user_id = nssr_player_ranks.discord_user_id AND m.is_current_member
  )
) WITH CHECK (discord_user_id = (SELECT private.current_discord_user_id()));

CREATE FUNCTION private.is_nssr_rank_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.nssr_discord_guild_sync_state s
    WHERE (SELECT private.current_discord_user_id()) = ANY(s.rank_admin_ids)
  );
$$;
REVOKE ALL ON FUNCTION private.is_nssr_rank_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_nssr_rank_admin() TO authenticated;
CREATE FUNCTION public.is_nssr_rank_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' AS $$ SELECT private.is_nssr_rank_admin(); $$;
REVOKE ALL ON FUNCTION public.is_nssr_rank_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_nssr_rank_admin() TO authenticated;

GRANT SELECT (discord_user_id, rank_key) ON public.nssr_global_rank_moderation TO anon, authenticated;
GRANT INSERT (discord_user_id, rank_key), DELETE ON public.nssr_global_rank_moderation TO authenticated;
CREATE POLICY read_moderation ON public.nssr_global_rank_moderation FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY hide_rank ON public.nssr_global_rank_moderation FOR INSERT TO authenticated
WITH CHECK ((SELECT private.is_nssr_rank_admin()));
CREATE POLICY show_rank ON public.nssr_global_rank_moderation FOR DELETE TO authenticated
USING ((SELECT private.is_nssr_rank_admin()));

-- The Discord bot scopes signups by event and guild. Keep original site clients
-- (including already-open tabs) on the original event feed and write scope.
CREATE POLICY nss_site_events ON public.events AS RESTRICTIVE TO anon, authenticated
USING (guild_id <> '1550493522451234847');
CREATE POLICY nss_site_signups ON public.event_signups AS RESTRICTIVE TO anon, authenticated
USING (guild_id <> '1550493522451234847');
CREATE POLICY nss_site_required_roles ON public.event_required_roles AS RESTRICTIVE TO anon, authenticated
USING (guild_id <> '1550493522451234847');
CREATE POLICY nss_site_blocked_roles ON public.event_blocked_roles AS RESTRICTIVE TO anon, authenticated
USING (guild_id <> '1550493522451234847');

-- Publish the entire NSSR scan in one transaction. Reject older snapshots on retry.
CREATE FUNCTION public.sync_nssr_discord_members(
  p_scanned_at timestamptz, p_members jsonb, p_roles jsonb, p_assignments jsonb, p_rank_admin_ids text[]
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  nssr_id constant text := '1550493522451234847';
BEGIN
  IF p_scanned_at IS NULL OR coalesce(jsonb_array_length(p_members), 0) = 0
    OR p_roles IS NULL OR p_assignments IS NULL OR p_rank_admin_ids IS NULL THEN
    RAISE EXCEPTION 'Incomplete NSSR member scan';
  END IF;
  INSERT INTO public.nssr_discord_guild_sync_state AS state (guild_id, completed_at, rank_admin_ids)
    VALUES (nssr_id, p_scanned_at, p_rank_admin_ids)
    ON CONFLICT (guild_id) DO UPDATE SET completed_at = excluded.completed_at, rank_admin_ids = excluded.rank_admin_ids
    WHERE state.completed_at < excluded.completed_at;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE public.nssr_discord_guild_members SET is_current_member = false WHERE is_current_member;
  INSERT INTO public.nssr_discord_guild_members AS m (guild_id, discord_user_id, username, global_name, discriminator,
    is_bot, display_name, nickname, avatar_url, server_avatar_url, joined_at, is_current_member, last_scanned_at)
    SELECT r.guild_id, r.discord_user_id, r.username, r.global_name, r.discriminator, r.is_bot, r.display_name,
      r.nickname, r.avatar_url, r.server_avatar_url, r.joined_at, true, p_scanned_at
    FROM jsonb_populate_recordset(NULL::public.nssr_discord_guild_members, p_members) r
    ON CONFLICT (guild_id, discord_user_id) DO UPDATE SET
      (username, global_name, discriminator, is_bot, display_name, nickname, avatar_url, server_avatar_url,
       joined_at, is_current_member, last_scanned_at) =
      (excluded.username, excluded.global_name, excluded.discriminator, excluded.is_bot, excluded.display_name,
       excluded.nickname, excluded.avatar_url, excluded.server_avatar_url, excluded.joined_at, true, p_scanned_at);

  UPDATE public.nssr_discord_roles SET is_current_role = false WHERE is_current_role;
  INSERT INTO public.nssr_discord_roles (guild_id, role_id, name, position, color, is_managed, is_mentionable,
    is_hoisted, is_current_role, last_scanned_at)
    SELECT r.guild_id, r.role_id, r.name, r.position, r.color, r.is_managed, r.is_mentionable,
      r.is_hoisted, true, p_scanned_at FROM jsonb_populate_recordset(NULL::public.nssr_discord_roles, p_roles) r
    ON CONFLICT (guild_id, role_id) DO UPDATE SET
      (name, position, color, is_managed, is_mentionable, is_hoisted, is_current_role, last_scanned_at) =
      (excluded.name, excluded.position, excluded.color, excluded.is_managed, excluded.is_mentionable,
       excluded.is_hoisted, true, p_scanned_at);
  DELETE FROM public.nssr_discord_member_roles WHERE guild_id = nssr_id;
  INSERT INTO public.nssr_discord_member_roles (guild_id, discord_user_id, role_id, scanned_at)
    SELECT r.guild_id, r.discord_user_id, r.role_id, p_scanned_at
    FROM jsonb_populate_recordset(NULL::public.nssr_discord_member_roles, p_assignments) r;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_nssr_discord_members(timestamptz,jsonb,jsonb,jsonb,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_nssr_discord_members(timestamptz,jsonb,jsonb,jsonb,text[]) TO service_role;
