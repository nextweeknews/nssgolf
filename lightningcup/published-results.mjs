import { publishedBracket } from "../published-bracket.mjs";

export function lightningCupResults(data) {
  const actualMatches = publishedBracket(data, { gameKind: "set", gameCount: 3 }).map(match => {
    const side = ({ name, seed, score, gameScores }) => ({ name, seed, score: score || null, setScores: gameScores });
    return {
      id: match.id, round: match.round, region: match.region, top: side(match.top), bottom: side(match.bottom),
      // In the bracket game, a bye advances the player but is not a scored pick.
      winner: match.status === "bye" ? "" : match.winner,
    };
  });
  const entrants = new Map((data?.entrants ?? []).map(entrant => [entrant.id, entrant]));
  const players = new Map();
  const seedDiscordMap = new Map();
  const seedDiscordMapLower = new Map();
  for (const entrant of entrants.values()) {
    const stats = entrant.details?.signup;
    if (!stats) continue;
    const name = entrant.display_name;
    players.set(name, { name, best9: String(stats.nine_hole_best ?? ""), best18: String(stats.eighteen_hole_best ?? ""),
      bestGlobalScore: String(stats.best_rating ?? ""), bestGlobalRating: String(stats.peak_rank ?? ""),
      discordId: entrant.discord_user_id || "" });
  }
  for (const entry of data?.stage_entries ?? []) {
    const entrant = entrants.get(entry.entrant_id);
    if (entry.slot == null || !entrant) continue;
    const name = entry.display_name || entrant.display_name;
    seedDiscordMap.set(name, entrant.discord_user_id || "");
    seedDiscordMapLower.set(name.toLowerCase(), entrant.discord_user_id || "");
  }
  return { actualMatches, players, seedDiscordMap, seedDiscordMapLower };
}

export async function readLightningCup(year = "2026") {
  const { readTournamentEdition } = await import("../tournament-results.mjs");
  const data = await readTournamentEdition("lightningcup", year);
  if (!data) throw new Error("Lightning Cup results have not been published.");
  return lightningCupResults(data);
}
