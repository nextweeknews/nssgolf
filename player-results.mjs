// One player's published results, for the player profile. A single read
// returns every published edition the player appears in, each with only the
// rows that concern them (see published_player_results). The functions below
// turn those editions into the rows the profile's sections display.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./supabase-public-config.mjs";
import { readProLeagueRange } from "./proleague/published-results.mjs";

import { registerProLeagueTeams } from "./proleague/team-presentation.mjs";

const reads = new Map();
export function readPlayerResults(discordId, proLeagueNames = []) {
  const names = [...new Set(proLeagueNames.map(name => String(name || "").trim()).filter(Boolean))].sort();
  const key = JSON.stringify([String(discordId || ""), names]);
  const cached = reads.get(key);
  if (cached && Date.now() < cached.expires) return cached.promise;
  const request = fetch(`${SUPABASE_URL}/rest/v1/rpc/published_player_results`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY },
    cache: "no-store",
    body: JSON.stringify({ p_discord_user_id: discordId || null, p_proleague_names: names }),
  }).then(async response => {
    if (!response.ok) throw new Error(`Player results could not be loaded (${response.status}).`);
    return (await response.json()) || [];
  }).catch(error => {
    if (reads.get(key)?.promise === request) reads.delete(key);
    throw error;
  });
  reads.set(key, { promise: request, expires: Date.now() + 15000 });
  return request;
}

export function playerEditions(results, competition) {
  return (results || []).filter(slice => slice?.edition?.competition_key === competition);
}

// Both sides of each of the player's matches in one stage, resolved through
// feeder links. `player` is the side the player (or their team) is on.
function playerMatches(slice, stageKey, { gameKind = "", gameCount = 0, byeLabel = "BYE" } = {}) {
  const stage = slice.stages.find(row => row.stage_key === stageKey);
  if (!stage) return [];
  const playerIds = new Set(slice.player_entrant_ids);
  const playerTeams = new Set([
    ...slice.entrants.filter(row => playerIds.has(row.id)).map(row => row.team_id),
    ...slice.stage_entries.filter(row => playerIds.has(row.entrant_id)).map(row => row.team_id),
  ].filter(id => id != null));
  const entrants = new Map(slice.entrants.map(row => [row.id, row]));
  const teams = new Map(slice.teams.map(row => [row.id, row]));
  const entries = new Map(slice.stage_entries.filter(row => row.stage_id === stage.id && row.entrant_id != null)
    .map(row => [row.entrant_id, row]));
  const states = new Map(slice.bracket_state.map(row => [row.match_id, row]));
  const games = new Map();
  for (const game of slice.match_games) {
    if (game.kind !== gameKind) continue;
    if (!games.has(game.match_id)) games.set(game.match_id, []);
    games.get(game.match_id)[game.game_number - 1] = game;
  }
  const score = (row, side) => String(row?.[`score_${side}_text`] ?? row?.[`score_${side}`] ?? "");
  return slice.matches.filter(match => match.stage_id === stage.id && states.has(match.id)).map(match => {
    const state = states.get(match.id);
    const side = key => {
      const entrantId = state[`${key}_entrant_id`];
      const teamId = state[`${key}_team_id`];
      const entrant = entrants.get(entrantId);
      const entry = entries.get(entrantId);
      return {
        key,
        isPlayer: playerIds.has(entrantId) || playerTeams.has(teamId),
        isBye: !!state[`${key}_is_bye`],
        name: state[`${key}_is_bye`] ? byeLabel
          : entry?.display_name || entrant?.display_name || teams.get(teamId)?.name || "",
        seed: entry?.seed ?? entrant?.seed ?? null,
        discordId: entrant?.discord_user_id || "",
        score: score(match, key),
        gameScores: Array.from({ length: gameCount }, (_, index) => score(games.get(match.id)?.[index], key)),
      };
    };
    const a = side("a");
    const b = side("b");
    const player = a.isPlayer ? a : b.isPlayer ? b : null;
    const opponent = player === a ? b : a;
    return { match, state, player, opponent, a, b };
  }).filter(row => row.player);
}

// ---------------------------------------------------------------------------
// Shotgun Pro League: one summary per season stage, as the profile lists them.
// ---------------------------------------------------------------------------
const PRO_LEAGUE_ROUND_KEYS = ["1-1", "1-2", "2-1", "2-2", "3-1", "3-2", "4-1", "4-2"];

function proLeaguePeriod(slice, stage) {
  const season = Number(slice.edition.edition_key);
  if (!Number.isInteger(season)) return null;
  if (stage.stage_key === "season") return { season, stage: null };
  if (stage.stage_key === "championship") return { season, stage: "championship" };
  const number = /^stage-(\d+)$/.exec(stage.stage_key)?.[1];
  return number ? { season, stage: Number(number) } : null;
}

export function proLeagueSummaries(results, { currentSeason = Infinity, currentStage = "championship" } = {}) {
  const summaries = [];
  for (const slice of playerEditions(results, "proleague")) {
    registerProLeagueTeams(slice.teams);
    const playerIds = new Set(slice.player_entrant_ids);
    const teams = new Map(slice.teams.map(row => [row.id, row.name]));
    const champion = String(slice.edition.settings?.championship?.champion || "").trim();
    for (const stage of slice.stages) {
      const period = proLeaguePeriod(slice, stage);
      const entry = slice.stage_entries.find(row => row.stage_id === stage.id && playerIds.has(row.entrant_id));
      if (!period || !entry || period.season > currentSeason) continue;
      // Past seasons include every published stage. Only the current season
      // uses the configured stage cutoff.
      if (period.season === currentSeason && currentStage !== "championship"
        && (period.stage === "championship" || period.stage > currentStage)) continue;
      const teamName = teams.get(entry.team_id) || null;

      if (period.stage === "championship") {
        // Listed once the champion is known; a team that reached the final
        // has a final-phase total.
        if (!champion || !teamName) continue;
        const finalist = slice.stroke_team_group_totals.some(row => row.stage_id === stage.id
          && row.team_id === entry.team_id && row.round_group === "f" && row.group_total != null);
        summaries.push({
          ...period, teamName, teamRank: null, teamScore: null, playerRank: null, playerScore: null, stats: null,
          isChampionship: true,
          champResult: teamName === champion ? "champion" : finalist ? "runner-up" : "semi-finalist",
        });
        continue;
      }

      const player = slice.stroke_player_totals.find(row => row.stage_entry_id === entry.id) || null;
      const team = entry.team_id == null ? null
        : slice.stroke_team_totals.find(row => row.stage_id === stage.id && row.team_id === entry.team_id) || null;
      const rounds = new Map(slice.stroke_rounds.filter(row => row.stage_id === stage.id && row.entrant_id === entry.entrant_id)
        .map(row => [row.round_key, row.score]));
      summaries.push({
        ...period,
        teamName,
        teamRank: team?.total_rank ?? null,
        teamScore: team?.total ?? null,
        playerRank: player?.total_rank ?? null,
        playerScore: player?.total ?? null,
        stats: {
          stageScore: player?.total ?? null,
          best: player?.counting_scores ?? [],
          rounds: PRO_LEAGUE_ROUND_KEYS.map(key => rounds.get(key) ?? null),
        },
        isChampionship: false,
      });
    }
  }
  return summaries;
}

// A finalist can advance on completed semifinal scores before recording any final scores.
export async function resolveChampionshipPlacement(summary, readRange = readProLeagueRange) {
  if (summary.champResult !== "semi-finalist") return summary;
  const finalists = await readRange(`'Season ${summary.season}, Championship'!R4:R8`);
  return [finalists[0]?.[0], finalists[4]?.[0]].includes(summary.teamName)
    ? { ...summary, champResult: "runner-up" }
    : summary;
}

// ---------------------------------------------------------------------------
// Lightning Cup: decided matches, opponent, sets won, region and seed.
// ---------------------------------------------------------------------------
export const LIGHTNING_CUP_ROUND_ORDER = ["R64", "R32", "R16", "R8", "R4", "Final", "final"];

function setCount(value) {
  const match = String(value ?? "").trim().match(/-?\d+/);
  if (!match) return null;
  const count = Number(match[0]);
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : null;
}

// The score cell when one is typed, otherwise the sets each side took.
export function lightningCupSetCounts(player, opponent) {
  const playerScore = setCount(player.score);
  const opponentScore = setCount(opponent.score);
  if (playerScore !== null || opponentScore !== null) return { player: playerScore ?? 0, opponent: opponentScore ?? 0 };
  let won = 0;
  let lost = 0;
  for (let index = 0; index < Math.max(player.gameScores.length, opponent.gameScores.length); index += 1) {
    const mine = setCount(player.gameScores[index]);
    const theirs = setCount(opponent.gameScores[index]);
    if (mine === null || theirs === null || mine === theirs) continue;
    if (mine > theirs) won += 1; else lost += 1;
  }
  return { player: won, opponent: lost };
}

function compareRounds(order) {
  return (left, right) => {
    const position = round => { const index = order.indexOf(round); return index >= 0 ? index : order.length; };
    return position(left.round) - position(right.round) || left.id - right.id;
  };
}

export function lightningCupPlayerResults(slice) {
  if (!slice) return { results: [], summary: null };
  const matches = playerMatches(slice, "bracket", { gameKind: "set", gameCount: 3 });
  const opening = matches.find(row => row.match.round_code === "R64");
  const summary = opening ? { regionId: Number(opening.match.group_key) || 0, seed: opening.player.seed } : null;
  const results = matches
    // A bye advances the player but is not a match.
    .filter(row => row.state.winner_side && row.state.status !== "bye")
    .map(({ match, state, player, opponent }) => {
      const sets = lightningCupSetCounts(player, opponent);
      const outcome = state.winner_side === player.key ? "W" : "L";
      const score = `${sets.player}-${sets.opponent}`;
      return {
        id: match.match_number,
        round: match.round_code,
        result: {
          opponent: opponent.name || "TBD",
          opponentSeed: opponent.seed == null ? "" : String(opponent.seed),
          opponentDiscordId: opponent.discordId,
          result: `${outcome}, ${score}`,
          score,
          resultLabel: outcome,
          outcome: outcome === "W" ? "win" : "loss",
        },
      };
    })
    .sort(compareRounds(LIGHTNING_CUP_ROUND_ORDER));
  return { results, summary };
}

// ---------------------------------------------------------------------------
// World Open: every drawn match, played or not.
// ---------------------------------------------------------------------------
export const WORLD_OPEN_ROUNDS = [
  { key: "r1", code: "R1", title: "First Round" },
  { key: "r2", code: "R2", title: "Second Round" },
  { key: "r3", code: "R32", title: "Round of 32" },
  { key: "r4", code: "R16", title: "Round of 16" },
  { key: "r5", code: "QF", title: "Quarterfinals" },
  { key: "r6", code: "SF", title: "Semi-finals" },
  { key: "r7", code: "F", title: "Finals" },
];

function worldOpenScore(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function worldOpenPlayerResults(slice) {
  if (!slice) return [];
  const released = slice.stages.find(row => row.stage_key === "bracket")?.rules?.draw_released || {};
  return playerMatches(slice, "bracket", { byeLabel: "bye" }).map(({ match, player, opponent }) => {
    const roundIndex = WORLD_OPEN_ROUNDS.findIndex(round => round.code === match.round_code);
    const round = WORLD_OPEN_ROUNDS[roundIndex];
    // The first two rounds are shown once their draw is released.
    if (!round || (["R1", "R2"].includes(round.code) && released[round.code] !== true)) return null;
    const playerScore = worldOpenScore(player.score);
    const opponentScore = worldOpenScore(opponent.score);
    let outcome = "pending";
    let resultLabel = "Pending";
    if (opponent.isBye) {
      outcome = "bye";
      resultLabel = "BYE";
    } else if (playerScore !== null && opponentScore !== null) {
      outcome = playerScore > opponentScore ? "win" : playerScore < opponentScore ? "loss" : "tie";
      resultLabel = { win: "Win", loss: "Loss", tie: "Tie" }[outcome];
    }
    return {
      round: round.title,
      roundKey: round.key,
      roundIndex,
      matchIndex: Number(match.match_number) || 0,
      opponent: opponent.name || "TBD",
      opponentDiscordId: opponent.discordId,
      score: playerScore === null || opponentScore === null ? "-" : `${playerScore}-${opponentScore}`,
      outcome,
      resultLabel,
    };
  }).filter(Boolean).sort((left, right) => left.roundIndex - right.roundIndex || left.matchIndex - right.matchIndex);
}

// ---------------------------------------------------------------------------
// World Cup: the team's roster, group row and matches, in the layout the World
// Cup page builds from a whole edition (published-worldcup.mjs), so the
// profile's placement and match helpers read it unchanged.
// ---------------------------------------------------------------------------
export function worldCupTeamData(slice) {
  const year = Number(slice.edition.edition_key);
  const teams = new Map(slice.teams.map(team => [team.id, team.name]));
  const rosterTeamMap = new Map();
  const rosterPlayers = [];
  for (const entrant of slice.entrants) {
    const team = teams.get(entrant.team_id);
    if (!team) continue;
    const player = { team, playerName: entrant.display_name, discordId: entrant.discord_user_id || "", rowIndex: entrant.sort_order };
    if (!rosterTeamMap.has(team)) rosterTeamMap.set(team, { name: team, players: [] });
    rosterTeamMap.get(team).players.push(player);
    rosterPlayers.push(player);
  }
  const groupStage = slice.stages.find(stage => stage.stage_key === "groups");
  const finals = slice.stages.find(stage => stage.stage_key === "finals");
  const groups = new Map();
  const groupByTeam = new Map();
  for (const entry of slice.stage_entries) {
    if (entry.stage_id !== groupStage?.id || !entry.team_id || !teams.has(entry.team_id)) continue;
    const key = entry.group_key;
    if (!groups.has(key)) groups.set(key, { name: `Group ${key}`, standings: [], games: [] });
    const group = groups.get(key);
    const standing = {
      rank: entry.slot, team: teams.get(entry.team_id),
      points: String(entry.typed_points ?? entry.details?.points_text ?? ""),
      differential: String(entry.typed_diff ?? entry.details?.diff_text ?? ""),
      record: entry.typed_record || "",
    };
    group.standings.push(standing);
    groupByTeam.set(standing.team, { group, standing });
  }
  const states = new Map((slice.bracket_state ?? []).map(row => [row.match_id, row]));
  const bracket = [];
  for (const match of slice.matches) {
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
      group.games.push({ id: `${group.name}-${match.week}-${match.match_key.split("-").at(-1)}`, group: group.name, block: match.week, ...sides });
    }
  }
  return { year, rosters: [...rosterTeamMap.values()], rosterPlayers, rosterTeamMap, groups: [...groups.values()], bracket, groupByTeam };
}

// ---------------------------------------------------------------------------
// Super League: the names a Discord ID plays under in one season's view
// (superleague/published-results.mjs), and the opponents' IDs by name.
