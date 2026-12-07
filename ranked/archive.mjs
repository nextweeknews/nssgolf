import { createPublicReadSupabaseClient } from "../auth/supabase-auth.js";
import { getJson, TEAMUP_API } from "../home-leagues-data.mjs?v=7524437d6757";
import { archivedRankedSeasons } from "./archived-rankings.mjs";
import { liveStandings, standingsRows } from "./data.mjs?v=b1a07f7415ea";

async function memberNames(rows, client) {
  const missing = rows.filter(row => row.id && !row.name);
  const ids = [...new Set(missing.map(row => row.id))];
  const profiles = new Map();
  // Keep each PostgREST URL small enough for a full archived season.
  for (let start = 0; start < ids.length; start += 75) {
    const batch = ids.slice(start, start + 75);
    const { data } = await client.from("discord_guild_members")
      .select("discord_user_id,display_name,username,server_avatar_url,avatar_url").in("discord_user_id", batch);
    for (const member of data || []) profiles.set(member.discord_user_id, member);
    const unknown = batch.filter(id => !profiles.has(id));
    if (unknown.length) {
      try {
        const response = await getJson(TEAMUP_API + "/players/profiles", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ player_ids: unknown }),
        });
        for (const [id, profile] of Object.entries(response.profiles || {})) profiles.set(id, profile);
      } catch { /* Keep archived results readable by ID if profile lookup is unavailable. */ }
    }
  }
  for (const row of missing) {
    const profile = profiles.get(row.id);
    row.name = profile?.display_name || profile?.name || profile?.username || "";
    row.avatar = profile?.server_avatar_url || profile?.avatar_url || row.avatar;
  }
}

export async function seasonStandings(league, currentSeason) {
  if (league.game === "resort" || league.season === currentSeason) return liveStandings(league);
  const client = createPublicReadSupabaseClient();
  const { data, error } = await client.from("ranked").select("payload").eq("season", league.season).maybeSingle();
  if (error) throw error;
  if (data?.payload) {
    const { entries, players, resolved } = data.payload;
    const rows = standingsRows(entries || players || [], resolved?.players);
    await memberNames(rows, client);
    return rows;
  }
  if (league.season > 6) return liveStandings(league);
  const season = (await archivedRankedSeasons()).find(entry => entry.season === league.season);
  if (!season) throw new Error(`Ranked Season ${league.season} has no archived standings.`);
  return standingsRows(season.payload.entries);
}
