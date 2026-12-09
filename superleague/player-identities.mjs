// Super League players as the NSS Golf Discord server shows them. Published results name each player by
// the alias they entered under; an entrant mapped to a Discord member (results_entrants.discord_user_id)
// is shown with that member's server name and avatar instead. Unmapped players keep their alias with the
// golf logo. Aliases stay the key everywhere else (standings, head-to-head, the player popup).
import { escapeHtml } from "../ranked/table.mjs?v=c8e3e06aee57";
import { leaguePlayer, leaguePlayerHtml, loadServerMembers, publicReadClient } from "../league-players.mjs";

export const superLeaguePlayerKey = name => String(name ?? "").trim().toUpperCase();

const discordId = value => String(value ?? "").replace(/\D/g, "");

// Every entrant's name, mapped to { id, name, avatars }. `identities` are [discordId, alias] pairs,
// `names` every alias the edition uses and `members` the server members by ID.
export function superLeaguePlayers(identities, names, members) {
  const players = new Map();
  for (const name of names ?? []) {
    const alias = String(name ?? "").trim();
    if (alias) players.set(superLeaguePlayerKey(alias), leaguePlayer(alias));
  }
  for (const [rawId, rawAlias] of identities ?? []) {
    const id = discordId(rawId);
    const alias = String(rawAlias ?? "").trim();
    if (!id || !alias) continue;
    players.set(superLeaguePlayerKey(alias), leaguePlayer(alias, id, members?.get(id)));
  }
  return players;
}

// A failed member lookup leaves every player under their alias.
export async function loadSuperLeaguePlayers(identities, names, client) {
  let members = new Map();
  try {
    const ids = (identities ?? []).map(([id]) => discordId(id));
    if (ids.some(Boolean)) members = await loadServerMembers(ids, client ?? await publicReadClient());
  } catch { /* Players keep their aliases. */ }
  return superLeaguePlayers(identities, names, members);
}

// The name a player is shown under: their server name when mapped, their alias otherwise.
export function superLeaguePlayerName(alias, players) {
  return players?.get(superLeaguePlayerKey(alias))?.name || String(alias ?? "").trim();
}

// A player's avatar and name. Names that are not players (TBD, BYE, "Winner of 3") come back as plain text.
export function superLeaguePlayerHtml(alias, players) {
  const player = players?.get(superLeaguePlayerKey(alias));
  if (!player) return escapeHtml(String(alias ?? "").trim());
  return leaguePlayerHtml(player, { avatarClass: "super-player-avatar", nameClass: "super-player-name" });
}
