// Shotgun Pro League players as the NSS Golf Discord server shows them. Standings name each player by
// their league alias; an alias mapped to a member (an active shotgun_pro_league player_league_aliases row,
// as the results editor's "Map to user" records) is shown with the member's server avatar and name.
// Unmapped players keep their alias with the golf logo.
import { leaguePlayer, leaguePlayerHtml, loadServerMembers, publicReadClient, readPublicIn } from "../league-players.mjs";

// public.normalize_player_alias_key: lowercase letters and digits only.
export function proLeagueAliasKey(name) {
  return String(name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// Each alias's player: { id, name, avatars }. `aliases` are active alias rows and `members` the server
// members by ID. An alias with no mapping, or whose member has left the server, keeps its own name.
export function proLeaguePlayers(names, aliases, members) {
  const mapped = new Map();
  for (const row of aliases ?? []) {
    const key = row?.league_player_key || proLeagueAliasKey(row?.league_player_name);
    if (key && row?.discord_user_id && !mapped.has(key)) mapped.set(key, String(row.discord_user_id));
  }
  const players = new Map();
  for (const name of names ?? []) {
    const alias = String(name ?? "").trim();
    const key = proLeagueAliasKey(alias);
    if (!key || players.has(key)) continue;
    const id = mapped.get(key) ?? "";
    players.set(key, leaguePlayer(alias, id, id ? members?.get(id) : null));
  }
  return players;
}

// A failed lookup leaves every player under their alias.
export async function loadProLeaguePlayers(names, client) {
  const keys = (names ?? []).map(proLeagueAliasKey).filter(Boolean);
  let aliases = [];
  let members = new Map();
  try {
    if (keys.length) {
      client ??= await publicReadClient();
      aliases = await readPublicIn(client, "player_league_aliases", "league_player_key,discord_user_id", "league_player_key", keys,
        query => query.eq("league_key", "shotgun_pro_league").eq("active", true));
      members = await loadServerMembers(aliases.map(row => row.discord_user_id), client);
    }
  } catch { /* Players keep their aliases. */ }
  return proLeaguePlayers(names, aliases, members);
}

export function proLeaguePlayer(alias, players) {
  return players?.get(proLeagueAliasKey(alias)) ?? leaguePlayer(alias);
}

// A player's server avatar and name (the golf logo and alias when unmapped).
export function proLeaguePlayerHtml(alias, players) {
  return leaguePlayerHtml(proLeaguePlayer(alias, players), { avatarClass: "pro-player-avatar", nameClass: "pro-player-name" });
}
