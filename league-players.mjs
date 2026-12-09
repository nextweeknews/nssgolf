// League players as the NSS Golf Discord server shows them: a league entry names a player by the alias
// they played under, and a mapped alias is shown with the member's server avatar and name instead.
// Shared by the Super League and Shotgun Pro League standings on the homepage and their own pages.
import { avatarAttrs, avatarChoices, escapeHtml } from "./ranked/table.mjs?v=c8e3e06aee57";

const NSS_GUILD_ID = "1069003073311211601";
// Keep each PostgREST URL small, as the ranked avatar lookups do.
const BATCH_SIZE = 75;

export async function publicReadClient() {
  const { createPublicReadSupabaseClient } = await import("./auth/supabase-auth.js");
  return createPublicReadSupabaseClient();
}

// Rows of a public table whose column is one of many values, read in batches. A failed batch is skipped.
export async function readPublicIn(client, table, columns, column, values, filter = query => query) {
  const wanted = [...new Set(values.map(String).filter(Boolean))];
  const rows = [];
  const batches = [];
  for (let start = 0; start < wanted.length; start += BATCH_SIZE) batches.push(wanted.slice(start, start + BATCH_SIZE));
  await Promise.all(batches.map(async batch => {
    const { data, error } = await filter(client.from(table).select(columns)).in(column, batch);
    if (!error) rows.push(...(data || []));
  }));
  return rows;
}

// The NSS Golf server's members with these Discord IDs, by ID.
export async function loadServerMembers(ids, client) {
  const wanted = ids.map(id => String(id ?? "").replace(/\D/g, "")).filter(Boolean);
  if (!wanted.length) return new Map();
  const rows = await readPublicIn(client, "discord_guild_members",
    "discord_user_id,display_name,username,avatar_url,server_avatar_url", "discord_user_id", wanted,
    query => query.eq("guild_id", NSS_GUILD_ID));
  return new Map(rows.map(member => [String(member.discord_user_id), member]));
}

// A player as shown: the member's server name and avatars when there is one, otherwise the alias.
export function leaguePlayer(alias, id = "", member = null) {
  const name = String(member?.display_name || member?.username || "").trim() || String(alias ?? "").trim();
  return { id: member ? String(id) : "", name, avatars: member ? avatarChoices(member.server_avatar_url, member.avatar_url) : [] };
}

// A player's avatar (the golf logo when unmapped) then their name.
export function leaguePlayerHtml(player, { avatarClass, nameClass }) {
  return `<img class="${avatarClass}" ${avatarAttrs(player.id, player.avatars)} alt="" width="24" height="24" loading="lazy" referrerpolicy="no-referrer"><span class="${nameClass}">${escapeHtml(player.name)}</span>`;
}
