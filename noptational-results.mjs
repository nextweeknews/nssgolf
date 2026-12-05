import { readTournamentEdition } from "./tournament-results.mjs";

// The Noptational leaderboard and Championship qualification use the same
// ordered rounds, including blank attempts, even par, and positive scores.
export async function readNoptationalRows(edition = "2026") {
  const data = await readTournamentEdition("noptational", edition);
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
