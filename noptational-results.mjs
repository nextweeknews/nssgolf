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

// The top of the leaderboard as the Noptational page lists it: the players still in contention,
// ranked by the total of every attempt and then by attempts played; then the players who missed a
// course's cut, the latest course first, each marked "Cut". Players with no score are left out. Each
// name is its first line (the second is the Discord username).
export function noptationalLeaders(rows, limit = 10) {
  const players = rows.slice(1).map(row => {
    const name = String(row[0] ?? "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "";
    let total = 0;
    let attempts = 0;
    let cutAt = -1;
    NOPTATIONAL_COURSES.forEach((course, index) => {
      const scores = course.columns.map(column => parseScore(row[column])).filter(score => score !== null);
      if (!scores.length) return;
      total += scores.reduce((sum, score) => sum + score, 0);
      attempts += scores.length;
      if (cutAt < 0 && Math.min(...scores) > course.minimum) cutAt = index;
    });
    return { name, total, rounds: attempts, cutAt };
  }).filter(player => player.name && player.rounds);
  const byScore = (a, b) => a.total - b.total || b.rounds - a.rounds || a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const contenders = players.filter(player => player.cutAt < 0).sort(byScore);
  const cut = players.filter(player => player.cutAt >= 0).sort((a, b) => b.cutAt - a.cutAt || byScore(a, b));
  let rank = 0;
  return [
    ...contenders.map((player, index) => {
      if (index === 0 || player.total !== contenders[index - 1].total) rank = index + 1;
      return { rank, name: player.name, rounds: player.rounds, total: player.total };
    }),
    ...cut.map(player => ({ rank: "Cut", name: player.name, rounds: player.rounds, total: player.total })),
  ].slice(0, limit);
}
