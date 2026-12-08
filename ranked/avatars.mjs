import { avatarChoices } from "./table.mjs?v=c8e3e06aee57";

// Where each ranked league's Discord server members are recorded. The member scans store each member's
// server avatar (or their general avatar when they have none there); Team Up reports only general avatars.
// The NSSR server has its own table, kept apart from the NSS server's so its members never gain site
// roles; that table is already limited to the NSSR server and does not expose its guild column.
const LEAGUE_MEMBERS = {
  nss: { table: "discord_guild_members", guild: "1069003073311211601" },
  resort: { table: "nssr_discord_guild_members" },
};

async function publicClient() {
  const { createPublicReadSupabaseClient } = await import("../auth/supabase-auth.js");
  return createPublicReadSupabaseClient();
}

// Server and general avatars for the given players in the league's server, keyed by player ID. Players
// outside the server are left out; a failed lookup leaves the Team Up avatars in place.
export async function serverAvatars(league, ids, client) {
  const source = LEAGUE_MEMBERS[league.game];
  const wanted = [...new Set(ids.map(String).filter(id => /^\d+$/.test(id)))];
  const members = new Map();
  if (!source || !wanted.length) return members;
  try {
    client ??= await publicClient();
    const batches = [];
    // Keep each PostgREST URL small, as the archive lookup does.
    for (let start = 0; start < wanted.length; start += 75) batches.push(wanted.slice(start, start + 75));
    await Promise.all(batches.map(async batch => {
      let query = client.from(source.table).select("discord_user_id,server_avatar_url,avatar_url");
      if (source.guild) query = query.eq("guild_id", source.guild);
      const { data, error } = await query.in("discord_user_id", batch);
      if (error) return;
      for (const member of data || []) members.set(String(member.discord_user_id), { server: member.server_avatar_url, general: member.avatar_url });
    }));
  } catch { /* Keep the avatars Team Up reported. */ }
  return members;
}

// Puts each player's server avatar first, then their general avatars, keeping the rest as fallbacks.
export function applyServerAvatars(players, members) {
  for (const player of players) {
    const member = members.get(String(player.id));
    if (!member) continue;
    const [avatar = null, ...fallbacks] = avatarChoices(member.server, player.avatar, player.avatarFallbacks || [], member.general);
    player.avatar = avatar;
    player.avatarFallbacks = fallbacks;
  }
}

// Updates avatar images already on the page for players whose choices changed.
export function refreshAvatarImages(root, playersById) {
  for (const image of root.querySelectorAll("img[data-avatar-id]")) {
    const player = playersById.get(image.dataset.avatarId);
    if (!player) continue;
    const [first, ...rest] = avatarChoices(player.avatar, player.avatarFallbacks || []);
    if (!first || image.getAttribute("src") === first) continue;
    image.src = first;
    if (rest.length) image.dataset.fallback = rest.join(" ");
    else delete image.dataset.fallback;
  }
}
