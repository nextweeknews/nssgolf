// The standings, broadcast graphics and Championship qualification page share
// the same table layouts. Fill those layouts from the published edition, once
// per stage, so their existing renderers agree on rosters, ties and scores.
import { registerProLeagueTeams } from "./team-presentation.mjs";

const stageTables = new WeakMap();

function period(tab) {
  const season = /^Season (\d+)(?:, (?:Stage (\d+)|(Championship)))?$/.exec(tab);
  if (season) return { edition: season[1], stage: season[2] ? `stage-${season[2]}` : season[3] ? "championship" : "season" };
  const allStars = /^(\d{4}) All-Stars$/.exec(tab);
  if (allStars) return { edition: `all-stars-${allStars[1]}`, stage: "all-stars" };
  throw new Error(`Unknown Pro League period: ${tab}`);
}

function column(letters) {
  return [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0);
}

function parseRange(range) {
  const match = /^'?([^'!]+)'?!([A-Z]+)(\d+):([A-Z]+)(\d*)$/.exec(range);
  if (!match) throw new Error(`Invalid Pro League range: ${range}`);
  return { ...period(match[1]), left: column(match[2]), top: Number(match[3]), right: column(match[4]), bottom: match[5] ? Number(match[5]) : Infinity };
}

function advancingTeam(sides, phases, semifinalPlayers, ticked, teams) {
  // The results editor's Winner tick decides the semifinal once it is set.
  if (ticked) {
    const winners = sides.filter(side => side && ticked.has(teams.get(side.team_id)));
    return winners.length === 1 ? winners[0] : null;
  }
  const finalists = sides.filter(side => side && phases.get(side.id)?.f != null);
  if (finalists.length) return finalists.length === 1 ? finalists[0] : null;

  // Team phase totals accumulate while scores are entered. Before any final
  // round is recorded, both rosters must have finished both semifinal rounds.
  for (const side of sides) {
    if (!side || phases.get(side.id)?.sf == null) return null;
    const roster = semifinalPlayers.filter(player => player.team_id === side.team_id);
    if (!roster.length || roster.some(player => player.rounds_played !== 2)) return null;
  }
  const [a, b] = sides;
  const difference = phases.get(a.id).sf - phases.get(b.id).sf;
  if (!difference) return null;
  return difference < 0 ? a : b;
}

function championshipSummary(data, stage, teams, seeds, phases, put) {
  const settings = data.edition.settings?.championship || {};
  const best = new Map();
  const regular = new Set(data.stages.filter(stage => /^stage-\d+$/.test(stage.stage_key)).map(stage => stage.id));
  for (const row of data.stroke_team_totals) {
    if (!regular.has(row.stage_id) || row.total == null) continue;
    const name = teams.get(row.team_id);
    const previous = best.get(name);
    if (!previous || row.total < previous.score) best.set(name, { name, slot: row.slot, score: row.total });
  }
  const winners = (settings.qualified || []).filter(entry => /^[1-3]$/.test(entry.slot));
  for (const { slot, team } of winners) put(3 + Number(slot), 10, [Number(slot), team, best.get(team)?.score]);
  const qualified = new Set(winners.map(row => row.team));
  put(10, 12, [4 - qualified.size]);
  const wildcards = [...best.values()].filter(row => !qualified.has(row.name))
    .sort((a, b) => a.score - b.score || a.slot - b.slot);
  let rank = 1;
  wildcards.forEach((row, index) => {
    if (index && wildcards[index - 1].score !== row.score) rank = index + 1;
    put(13 + index, 10, [rank, row.name, row.score]);
  });

  // The bracket places seeds 1/4 in one semifinal and 2/3 in the other. A
  // ticked semifinal winner advanced; without one, a team with recorded final
  // rounds advanced even when the semifinals tied.
  const semifinalPlayers = data.stroke_player_group_totals.filter(row => row.stage_id === stage.id && row.round_group === "sf");
  const ticked = Array.isArray(settings.finalists) ? new Set(settings.finalists) : null;
  for (const [index, pair] of [[1, 4], [2, 3]].entries()) {
    const sides = pair.map(seed => seeds.get(seed));
    sides.forEach((side, sideIndex) => {
      if (side) put(3 + index * 4 + sideIndex * 2, 15, [teams.get(side.team_id), phases.get(side.id)?.sf]);
    });
    const finalist = advancingTeam(sides, phases, semifinalPlayers, ticked, teams);
    if (finalist) put(4 + index * 4, 18, [teams.get(finalist.team_id), phases.get(finalist.id)?.f]);
  }
  put(6, 21, [settings.champion]);
}

function stageTable(data, stageKey) {
  const stage = data.stages.find(row => row.stage_key === stageKey);
  const rows = [];
  if (!stage) return rows;
  const put = (row, col, values) => {
    const cells = rows[row] ??= [];
    values.forEach((value, index) => { if (value != null) cells[col + index] = value; });
  };
  const filterStage = key => data[key].filter(row => row.stage_id === stage.id);
  const teams = new Map(data.teams.map(row => [row.id, row.name]));
  const entrants = new Map(data.entrants.map(row => [row.id, row.display_name]));
  const names = new Map();
  const seeds = new Map();
  const championship = stageKey === "championship";
  const allStars = stageKey === "all-stars";
  const roundKeys = championship ? ["sf-1", "sf-2", "f-1", "f-2"] :
    ["1-1", "1-2", "2-1", "2-2", "3-1", "3-2", "4-1", "4-2"];
  const roundStart = championship ? 5 : allStars ? 4 : 12;
  if (championship) put(3, 2, ["Team/Player", "SF", "F", "SF-1", "SF-2", "F-1", "F-2"]);
  else if (allStars) put(3, 2, ["Team/Player", "Score", ...roundKeys.slice(0, 4)]);
  else put(3, 3, ["Team/Player", "Score", "1st", "2nd", "3rd", "W1", "W2", "W3", "W4", ...roundKeys]);

  const playerSlots = new Map();
  for (const row of filterStage("stage_entries")) {
    const name = row.display_name || (row.entrant_id ? entrants.get(row.entrant_id) : teams.get(row.team_id));
    names.set(row.id, name);
    put(row.slot, championship || allStars ? 2 : 3, [name]);
    if (row.entrant_id) playerSlots.set(row.entrant_id, row.slot);
    else if (championship && row.seed != null) {
      seeds.set(row.seed, row);
      put(row.slot, 1, [row.seed]);
    }
  }
  for (const row of filterStage("stroke_rounds")) {
    const slot = playerSlots.get(row.entrant_id);
    const index = roundKeys.indexOf(row.round_key);
    if (slot != null && index >= 0) put(slot, roundStart + index, [row.score]);
  }
  for (const row of filterStage("stroke_player_totals")) {
    if (allStars) put(row.slot, 3, [row.total]);
    if (!championship && !allStars) {
      put(row.slot, 1, [row.total_rank]);
      put(row.slot, 4, [row.total, ...row.counting_scores]);
      put(3 + row.list_position, 31, [row.total_rank, null, names.get(row.stage_entry_id), row.total]);
    }
  }
  if (allStars) return rows;
  if (!championship) {
    for (const row of filterStage("stroke_team_totals")) {
      put(row.slot, 1, [row.total_rank]);
      put(row.slot, 4, [row.total]);
      put(3 + row.list_position, 21, [row.total_rank, null, teams.get(row.team_id), row.total]);
    }
  }
  const phases = new Map();
  for (const key of ["stroke_team_group_totals", "stroke_player_group_totals"]) {
    for (const row of filterStage(key)) {
      if (championship) {
        const phase = phases.get(row.stage_entry_id) || {};
        phase[row.round_group] = row.group_total;
        phases.set(row.stage_entry_id, phase);
        put(row.slot, row.round_group === "sf" ? 3 : 4, [row.group_total]);
      } else {
        const week = Number(row.round_group.slice(1));
        put(row.slot, 7 + week, [row.group_total]);
        if (key === "stroke_player_group_totals" && row.group_rank != null && row.group_rank <= 5 && row.list_position <= 10) {
          put(3 + (week - 1) * 12 + row.list_position, 26, [row.group_rank, null, names.get(row.stage_entry_id), row.group_total]);
        }
      }
    }
  }
  if (championship) championshipSummary(data, stage, teams, seeds, phases, put);
  return rows;
}

function sliceTable(data, range) {
  if (!data) return [];
  let tables = stageTables.get(data);
  if (!tables) stageTables.set(data, tables = new Map());
  if (!tables.has(range.stage)) tables.set(range.stage, stageTable(data, range.stage));
  const rows = tables.get(range.stage);
  const values = [];
  let lastPopulated = 0;
  for (let i = range.top; i <= range.bottom && i < rows.length; i++) {
    const row = Array.from({ length: range.right - range.left + 1 }, (_, index) => rows[i]?.[range.left + index] ?? "");
    values.push(row);
    if (row.some(value => value !== "")) lastPopulated = values.length;
  }
  return values.slice(0, lastPopulated);
}

export function projectProLeagueRange(data, range) {
  return sliceTable(data, parseRange(range));
}

async function readEdition(edition) {
  const { readTournamentEdition } = await import("../tournament-results.mjs");
  const data = await readTournamentEdition("proleague", edition);
  // Team colours and logos, for the pages that look teams up by name.
  if (data) registerProLeagueTeams(data.teams);
  return data;
}

export async function readProLeagueRange(range) {
  const selection = parseRange(range);
  return sliceTable(await readEdition(selection.edition), selection);
}

// A staged season's published stages, as the stage dropdown values them:
// "1", "2" ... for Stage 1, Stage 2 ..., then "championship". A deleted stage
// is not published, so it is not listed.
export function proLeagueStageValues(data) {
  return (data?.stages ?? [])
    .map(stage => /^stage-(\d+)$/.exec(stage.stage_key)?.[1] ?? (stage.stage_key === "championship" ? "championship" : null))
    .filter(Boolean);
}

export async function readProLeagueStageValues(season) {
  return proLeagueStageValues(await readEdition(String(season)));
}

// The numbered seasons that are published, oldest first. A season deleted in
// the results editor is not listed.
export function proLeagueSeasonNumbers(keys) {
  return (keys ?? []).filter(key => /^\d+$/.test(key)).map(Number).sort((a, b) => a - b);
}

// The published list is authoritative, including an empty list. Before it loads,
// use the configured periods so the selectors still work offline.
export function listedProLeagueSeasons(published, fallback) {
  return [...(published ?? fallback)].sort((a, b) => b - a);
}

export function listedProLeagueStages(published, fallbackCount) {
  return published ?? [...Array.from({length: fallbackCount}, (_, i) => String(i + 1)), "championship"];
}

export async function readProLeagueSeasons() {
  const { readPublishedEditions } = await import("../tournament-results.mjs");
  return proLeagueSeasonNumbers(await readPublishedEditions("proleague"));
}

// The captains of a stage's teams, by the names the stage's tables list.
export function proLeagueCaptainNames(data, tab) {
  const { stage: stageKey } = period(tab);
  const stage = data?.stages?.find(row => row.stage_key === stageKey);
  if (!stage) return new Set();
  const entrants = new Map(data.entrants.map(row => [row.id, row.display_name]));
  return new Set(data.stage_entries
    .filter(row => row.stage_id === stage.id && row.is_captain)
    .map(row => row.display_name || entrants.get(row.entrant_id))
    .filter(Boolean));
}

export async function readProLeagueCaptains(tab) {
  return proLeagueCaptainNames(await readEdition(period(tab).edition), tab);
}
