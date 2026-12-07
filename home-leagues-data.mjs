export const TEAMUP_API = "https://api.teamupgg.com/v1/client/DISCORD%7C1069003073311211601";

export function rankedSeasonInfo(value) {
  const season = Number(String(value).match(/\d+/)?.[0]);
  if (!Number.isInteger(season) || season < 1) throw new Error("Invalid Ranked League season.");
  const leaderboard = season <= 13 ? `Season_${season}` : `season-${season}`;
  return { season, leaderboard, url: `https://teamupgg.com/l/1069003073311211601/${leaderboard}` };
}

export function normalizeSheetStandings(rows) {
  return rows.flatMap(row => {
    const rank = Number(row[0]);
    const name = String(row.at(-2) ?? "").trim();
    const rawScore = row.at(-1);
    const score = String(rawScore ?? "").trim() === "" ? null : Number(rawScore);
    return rank > 0 && name ? [{ rank, name, score: Number.isFinite(score) ? score : null }] : [];
  }).sort((a, b) => a.rank - b.rank);
}

export function proLeaguePlayerTeams(rows) {
  const teams = new Map();
  // Each team heading owns the next four slots, including vacancies.
  for (let index = 1; index < rows.length;) {
    const team = String(rows[index++]?.[2] || "").trim();
    if (!team) continue;
    for (const player of rows.slice(index, index + 4)) {
      const name = String(player?.[2] || "").trim().toUpperCase();
      if (name) teams.set(name, team);
    }
    index += 4;
  }
  return teams;
}

export function scoreLabel(value) {
  return value == null ? "—" : value === 0 ? "E" : value > 0 ? `+${value}` : String(value);
}

export function matchPlayers(match) {
  return (match.results || []).flatMap(result => (result.players || []).map(player => ({
    ...player, place: Number(result.place),
  }))).sort((a, b) => a.place - b.place);
}

export async function getJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`League request failed (${response.status}).`);
  return response.json();
}
