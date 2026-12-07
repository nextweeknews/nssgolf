// The archived ranked leaderboards (Ranked Seasons 1-6), as they were published.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "../supabase-public-config.mjs";

let request;
function readArchivedRankings() {
  request ??= fetch(`${SUPABASE_URL}/rest/v1/rpc/published_archived_rankings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify({ p_competition: "ranked" }),
  }).then(async response => {
    if (!response.ok) throw new Error(`Archived ranked seasons could not be loaded (${response.status}).`);
    return response.json();
  }).catch(error => {
    request = undefined;
    throw error;
  });
  return request;
}

// One snapshot per archived season, shaped like a saved Team Up leaderboard payload.
export async function archivedRankedSeasons() {
  const bySeason = new Map();
  for (const row of await readArchivedRankings() || []) {
    if (!bySeason.has(row.season)) bySeason.set(row.season, []);
    bySeason.get(row.season).push({
      rank: row.rank ?? "",
      player_id: row.discord_user_id ?? "",
      display_name: String(row.player_name || "").trim(),
      elo: row.rating ?? "",
    });
  }
  return [...bySeason].sort(([a], [b]) => a - b).map(([season, entries]) => ({ season, payload: { entries } }));
}
