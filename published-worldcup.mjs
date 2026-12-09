import { readTournamentEdition } from "./tournament-results.mjs";
import { worldCupFlagForTeam } from "./worldcup-data.js?v=f7b7a4ed5b89";

export async function readPublishedWorldCup(year) {
  const data = await readTournamentEdition("worldcup", year);
  if (!data) throw new Error("World Cup results have not been published.");
  const teams = new Map((data?.teams ?? []).map(team => [team.id, team.name]));
  const rosterTeamMap = new Map();
  const rosterPlayers = [];
  for (const entrant of data?.entrants ?? []) {
    const team = teams.get(entrant.team_id);
    if (!team) continue;
    const player = { team, playerName: entrant.display_name, discordId: entrant.discord_user_id || "", rowIndex: entrant.sort_order };
    if (!rosterTeamMap.has(team)) rosterTeamMap.set(team, { name: team, flag: worldCupFlagForTeam(team), players: [] });
    rosterTeamMap.get(team).players.push(player);
    rosterPlayers.push(player);
  }

  const groupStage = data?.stages.find(stage => stage.stage_key === "groups");
  const finals = data?.stages.find(stage => stage.stage_key === "finals");
  const groups = new Map();
  const groupByTeam = new Map();
  for (const entry of data?.stage_entries ?? []) {
    if (entry.stage_id !== groupStage?.id || !entry.team_id) continue;
    const key = entry.group_key;
    if (!groups.has(key)) groups.set(key, {
      name: `Group ${key}`, recordHeader: Number(year) === 2024 ? "W-L-SDL" : "W-L-T", standings: [], games: [],
    });
    const group = groups.get(key);
    const standing = {
      rank: entry.slot, team: teams.get(entry.team_id),
      points: String(entry.typed_points ?? entry.details.points_text ?? ""),
      differential: String(entry.typed_diff ?? entry.details.diff_text ?? ""),
      record: entry.typed_record || "",
    };
    group.standings.push(standing);
    groupByTeam.set(standing.team, { group, standing });
  }
  const states = new Map((data?.bracket_state ?? []).map(row => [row.match_id, row]));
  const bracket = [];
  for (const match of data?.matches ?? []) {
    // A later bracket round names its teams through feeder links: the
    // bracket state carries the team each side resolves to so far.
    const state = states.get(match.id);
    const team = side => match[side + "_is_bye"] || state?.[side + "_is_bye"] ? "Bye"
      : teams.get(match[side + "_team_id"] ?? state?.[side + "_team_id"]) || "";
    const score = side => String(match["score_" + side + "_text"] ?? match["score_" + side] ?? "");
    const label = side => String(match.details?.[side + "_label"] ?? "").trim();
    const sides = { team1: team("a"), score1: score("a"), team2: team("b"), score2: score("b"), label1: label("a"), label2: label("b") };
    if (match.stage_id === finals?.id) {
      const game = { id: match.match_number, round: match.round_code, ...sides };
      if (state?.winner_side !== undefined) game.winnerSide = state.winner_side;
      bracket.push(game);
    } else if (match.stage_id === groupStage?.id && groups.has(match.group_key)) {
      const group = groups.get(match.group_key);
      const pair = match.match_key.split("-").at(-1);
      group.games.push({ id: `${group.name}-${match.week}-${pair}`, group: group.name, block: match.week, ...sides });
    }
  }
  return { year: Number.isFinite(Number(year)) ? Number(year) : year, rosters: [...rosterTeamMap.values()], rosterPlayers, rosterTeamMap, groups: [...groups.values()], bracket, groupByTeam };
}
