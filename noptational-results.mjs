import { readTournamentEdition } from "./tournament-results.mjs";

// The Noptational leaderboard and Championship qualification use the same
// ordered rounds, including blank attempts, even par, and positive scores.
export async function readNoptationalRows(edition = "2026") {
  return noptationalRows(await readTournamentEdition("noptational", edition));
}

// The rows read above, from an edition already read: a header row, then each player's name and attempts.
export function noptationalRows(data) {
  const stage = data?.stages.find(row => row.stage_key === "rounds");
  if (!stage) return [];
  const rounds = data.stage_rounds.filter(row => row.stage_id === stage.id);
  const entrants = new Map(data.entrants.map(row => [row.id, row.display_name]));
  const scores = new Map(data.stroke_rounds.filter(row => row.stage_id === stage.id)
    .map(row => [row.entrant_id + "/" + row.round_key, row.score]));
  const rows = data.stage_entries.filter(row => row.stage_id === stage.id && row.entrant_id && row.slot != null)
    .map(row => [row.display_name || entrants.get(row.entrant_id), ...rounds.map(round => scores.get(row.entrant_id + "/" + round.round_key) ?? "")]);
  return [["Player", ...rounds.map(round => round.label)], ...rows];
}

// The courses in playing order, each with its attempt columns and the best score that makes the cut
// (the same rules as the leaderboard on /noptational.html).
export const NOPTATIONAL_COURSES = Object.freeze([
  { key: "classic", minimum: -12, columns: [1, 2] },
  { key: "resort", minimum: -10, columns: [3, 4] },
  { key: "specials", minimum: -3, columns: [5, 6, 7] },
  { key: "eighteen", minimum: -22, columns: [8, 9] },
]);

const parseScore = value => {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (/^e$/i.test(raw)) return 0;
  const cleaned = raw.replace(/[^\d.+-]/g, "");
  if (!cleaned || cleaned === "+" || cleaned === "-") return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
};

// The players still in contention, ranked as the Noptational page ranks them: a player who misses a
// course's cut drops out; the rest are ordered by the total of every attempt, then by attempts played.
// Each name is its first line (the second is the Discord username).
export function noptationalLeaders(rows, limit = 10) {
  const players = rows.slice(1).map(row => {
    const name = String(row[0] ?? "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "";
    let total = 0;
    let attempts = 0;
    let cut = false;
    for (const course of NOPTATIONAL_COURSES) {
      const scores = course.columns.map(column => parseScore(row[column])).filter(score => score !== null);
      if (!scores.length) continue;
      total += scores.reduce((sum, score) => sum + score, 0);
      attempts += scores.length;
      if (Math.min(...scores) > course.minimum) cut = true;
    }
    return { name, total, rounds: attempts, cut };
  }).filter(player => player.name && player.rounds && !player.cut)
    .sort((a, b) => a.total - b.total || b.rounds - a.rounds || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  let rank = 0;
  return players.map((player, index) => {
    if (index === 0 || player.total !== players[index - 1].total) rank = index + 1;
    return { rank, name: player.name, rounds: player.rounds, total: player.total };
  }).slice(0, limit);
}
