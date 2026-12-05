// Parity check: asks the database for every derived value an adapter listed
// and compares it with the value the sheet's own formula produced.

import { nameKey } from "./document.mjs";
import { columnIndex, splitRef } from "./xlsx.mjs";

const editionRef = (row) => `${row.competition_key}/${row.edition_key}`;

function normalise(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  const text = String(value).replace(/\s+/g, " ").trim();
  if (text === "") return null;
  if (/^-?[0-9]+(\.[0-9]+)?$/.test(text)) {
    const number = Number(text);
    if (Math.abs(number) <= Number.MAX_SAFE_INTEGER) return number;
  }
  return text;
}

export function sameValue(expected, actual) {
  const left = normalise(expected);
  const right = normalise(actual);
  if (left === null || right === null) return left === right;
  if (typeof left === "number" && typeof right === "number") return Math.abs(left - right) < 1e-9;
  return String(left) === String(right);
}

// Loads everything the comparisons need for one edition.
async function loadEdition(database, editionId) {
  const filters = { edition_id: `eq.${editionId}` };
  const [
    stages, teams, entrants, entries, matches, bracket, placements,
    playerTotals, playerGroups, teamTotals, teamGroups, gameResults, standings, seedPoints,
  ] = await Promise.all([
    database.select("results_stages", { filters }),
    database.select("results_teams", { filters }),
    database.select("results_entrants", { filters }),
    database.select("results_stage_entries", { filters }),
    database.select("results_matches", { filters }),
    database.rpc("results_bracket_state", { p_edition_id: editionId }),
    database.rpc("results_stage_placements", { p_edition_id: editionId }),
    database.select("results_stroke_player_totals", { filters, order: "stage_entry_id" }),
    database.select("results_stroke_player_group_totals", { filters, order: "stage_entry_id,round_group" }),
    database.select("results_stroke_team_totals", { filters, order: "stage_entry_id" }),
    database.select("results_stroke_team_group_totals", { filters, order: "stage_entry_id,round_group" }),
    database.select("results_match_game_results", { filters, order: "match_id" }),
    database.select("results_round_robin_standings", { filters, order: "stage_entry_id" }),
    database.select("results_entrant_seed_points", { filters, order: "entrant_id" }),
  ]);

  const stageByKey = new Map(stages.map((stage) => [stage.stage_key, stage]));
  const stageById = new Map(stages.map((stage) => [stage.id, stage]));
  const teamById = new Map(teams.map((team) => [team.id, team]));
  const teamByKey = new Map(teams.map((team) => [team.team_key, team]));
  const entrantById = new Map(entrants.map((entrant) => [entrant.id, entrant]));
  const entrantByKey = new Map(entrants.map((entrant) => [entrant.name_key, entrant]));
  const entryByStageEntrant = new Map(entries.filter((entry) => entry.entrant_id)
    .map((entry) => [`${entry.stage_id}|${entry.entrant_id}`, entry]));
  const entryByStageKey = new Map(entries.map((entry) => [`${entry.stage_id}|${entry.entry_key}`, entry]));
  const matchByStageKey = new Map(matches.map((match) => [`${match.stage_id}|${match.match_key}`, match]));
  const stateByMatch = new Map(bracket.map((state) => [state.match_id, state]));
  const index = (rows, keyOf) => new Map(rows.map((row) => [keyOf(row), row]));

  return {
    stageByKey, stageById, teamById, teamByKey, entrantById, entrantByKey,
    entryByStageEntrant, entryByStageKey, matchByStageKey, stateByMatch,
    placementByEntry: index(placements, (row) => row.stage_entry_id),
    playerTotal: index(playerTotals, (row) => `${row.stage_id}|${row.entrant_id}`),
    playerList: index(playerTotals, (row) => `${row.stage_id}|${row.list_position}`),
    playerTotals,
    playerGroups,
    playerGroup: index(playerGroups, (row) => `${row.stage_id}|${row.entrant_id}|${row.round_group}`),
    groupList: index(playerGroups, (row) => `${row.stage_id}|${row.round_group}|${row.list_position}`),
    teamTotal: index(teamTotals, (row) => `${row.stage_id}|${row.team_id}`),
    teamList: index(teamTotals, (row) => `${row.stage_id}|${row.list_position}`),
    teamGroup: index(teamGroups, (row) => `${row.stage_id}|${row.team_id}|${row.round_group}`),
    gameResult: index(gameResults, (row) => row.match_id),
    standing: index(standings, (row) => `${row.stage_id}|${row.entrant_id}`),
    seedByEntrant: index(seedPoints, (row) => row.entrant_id),
    seedByPosition: index(seedPoints.filter((row) => row.calculated_seed !== null), (row) => row.calculated_seed),
  };
}

function resolver(data) {
  // The name a stage shows for an entrant: the stage entry's spelling when it
  // has one, otherwise the entrant's edition name.
  const entrantName = (stageId, entrantId) => {
    if (entrantId === null || entrantId === undefined) return null;
    const entry = data.entryByStageEntrant.get(`${stageId}|${entrantId}`);
    return entry?.display_name ?? data.entrantById.get(entrantId)?.display_name ?? null;
  };
  const teamName = (teamId) => data.teamById.get(teamId)?.name ?? null;

  const matchLabel = (matchId, prefix = "") => {
    const state = data.stateByMatch.get(matchId);
    if (!state) return null;
    return state.display_number === null ? "BYE" : `${prefix}${state.display_number}`;
  };

  const sideName = (query, stageId, state, prefix) => {
    const side = prefix;
    if (state[`${prefix}_is_bye`]) return query.bye_label ?? "BYE";
    if (state[`${prefix}_entrant_id`] !== null && state[`${prefix}_entrant_id`] !== undefined) {
      return entrantName(stageId, state[`${prefix}_entrant_id`]);
    }
    if (state[`${prefix}_team_id`] !== null && state[`${prefix}_team_id`] !== undefined) {
      return teamName(state[`${prefix}_team_id`]);
    }
    if ((side === "a" || side === "b") && state[`${side}_pending_match_id`] && query.pending_text) {
      const pendingState = data.stateByMatch.get(state[`${side}_pending_match_id`]);
      const pendingStage = pendingState ? data.stageById.get(pendingState.stage_id) : null;
      const labelPrefix = query.pending_label_prefix?.[pendingStage?.stage_key] ?? "";
      // The sheet writes its own wording ("Loser of ", "Loser of Game ").
      const outcome = state[`${side}_pending_outcome`] === "loser" ? "Loser" : "Winner";
      const wording = typeof query.pending_text === "string" ? query.pending_text : `${outcome} of `;
      return `${wording}${matchLabel(state[`${side}_pending_match_id`], labelPrefix)}`;
    }
    return null;
  };

  const sideSeed = (stageId, state, side) => {
    const entrantId = state[`${side}_entrant_id`];
    if (entrantId === null || entrantId === undefined) return null;
    const entry = data.entryByStageEntrant.get(`${stageId}|${entrantId}`);
    return entry?.seed ?? data.entrantById.get(entrantId)?.seed ?? null;
  };

  const requireStage = (query) => {
    const stage = data.stageByKey.get(query.stage_key);
    if (!stage) throw new Error(`stage ${query.stage_key} is not in the database`);
    return stage;
  };
  const requireEntrant = (key) => {
    const entrant = data.entrantByKey.get(key);
    if (!entrant) throw new Error(`entrant ${key} is not in the database`);
    return entrant;
  };
  const requireTeam = (key) => {
    const team = data.teamByKey.get(key);
    if (!team) throw new Error(`team ${key} is not in the database`);
    return team;
  };

  // What the sheet would show given the faults the adapter found in it: a
  // total cell with no formula (blank) and rows a formula does not read
  // (exclude). Returns undefined where a question has no such reading.
  const sheetRows = (rows, valueOf, adjust) => {
    const ids = (keys) => new Set((keys ?? []).map((key) => requireEntrant(key).id));
    const blank = ids(adjust.blank);
    const exclude = ids(adjust.exclude);
    const kept = rows
      .filter((row) => !exclude.has(row.entrant_id))
      .map((row) => ({ ...row, value: blank.has(row.entrant_id) ? null : valueOf(row) }));
    const order = (value) => (value === null || value === undefined ? Number.MAX_SAFE_INTEGER : value);
    kept.sort((a, b) => order(a.value) - order(b.value) || order(a.slot) - order(b.slot) || a.stage_entry_id - b.stage_entry_id);
    for (const row of kept) {
      row.rank = row.value === null ? null : 1 + kept.filter((other) => other.value !== null && other.value < row.value).length;
    }
    return kept;
  };
  const listValue = (rows, query, stageId) => {
    const row = rows[query.position - 1];
    if (!row || rows[0].value === null) return null;
    if (query.top_n && query.position > query.top_n && row.value !== rows[query.top_n - 1]?.value) return null;
    if (query.field === "name") return entrantName(stageId, row.entrant_id);
    return query.field === "rank" ? row.rank : row.value;
  };
  const sheetValue = (query) => {
    const adjust = query.sheet_adjust;
    const stage = requireStage(query);
    switch (query.source) {
      case "stroke_player": {
        if (query.field !== "rank" && query.field !== "total") return undefined;
        const rows = sheetRows(data.playerTotals.filter((row) => row.stage_id === stage.id), (row) => row.total, adjust);
        const row = rows.find((candidate) => candidate.entrant_id === requireEntrant(query.entrant).id);
        if (!row) return null;
        return query.field === "rank" ? row.rank : row.value;
      }
      case "stroke_player_group": {
        // A week total the sheet's formula leaves blank.
        if (query.field !== "total") return undefined;
        const entrantId = requireEntrant(query.entrant).id;
        if (new Set((adjust.blank ?? []).map((key) => requireEntrant(key).id)).has(entrantId)) return null;
        const row = data.playerGroups.find((candidate) => candidate.stage_id === stage.id
          && candidate.round_group === query.group && candidate.entrant_id === entrantId);
        return row ? row.group_total : null;
      }
      case "stroke_player_list":
        return listValue(
          sheetRows(data.playerTotals.filter((row) => row.stage_id === stage.id), (row) => row.total, adjust), query, stage.id);
      case "stroke_group_list":
        return listValue(
          sheetRows(data.playerGroups.filter((row) => row.stage_id === stage.id && row.round_group === query.group),
            (row) => row.group_total, adjust),
          query, stage.id);
      default:
        return undefined;
    }
  };

  actualValue.sheetValue = sheetValue;
  return actualValue;

  function actualValue(query) {
    switch (query.source) {
      case "bracket": {
        const stage = requireStage(query);
        const match = data.matchByStageKey.get(`${stage.id}|${query.match_key}`);
        if (!match) throw new Error(`match ${query.stage_key}/${query.match_key} is not in the database`);
        const state = data.stateByMatch.get(match.id);
        if (!state) throw new Error(`no bracket state for match ${query.stage_key}/${query.match_key}`);
        switch (query.field) {
          case "a_name": return sideName(query, stage.id, state, "a");
          case "b_name": return sideName(query, stage.id, state, "b");
          case "winner_name": return state.winner_side ? sideName(query, stage.id, state, "winner") : null;
          case "loser_name": return state.winner_side ? sideName(query, stage.id, state, "loser") : null;
          case "score_winner_name":
            return state.status === "played" && state.winner_side ? sideName(query, stage.id, state, "winner") : null;
          case "a_seed": return sideSeed(stage.id, state, "a");
          case "b_seed": return sideSeed(stage.id, state, "b");
          case "label": return matchLabel(match.id, query.label_prefix ?? "");
          case "status": return state.status;
          default: throw new Error(`unknown bracket field ${query.field}`);
        }
      }
      case "placement": {
        const stage = requireStage(query);
        const entry = data.entryByStageKey.get(`${stage.id}|${query.entry_key}`);
        if (!entry) throw new Error(`stage entry ${query.entry_key} is not in the database`);
        const placement = data.placementByEntry.get(entry.id);
        if (!placement) return null;
        if (placement.is_bye) return "BYE";
        if (placement.entrant_id !== null) {
          // Shown with the spelling of the stage the result comes from.
          const source = data.stateByMatch.get(entry.from_match_id);
          return entrantName(source?.stage_id ?? stage.id, placement.entrant_id);
        }
        return placement.team_id !== null ? teamName(placement.team_id) : null;
      }
      case "stroke_player": {
        const stage = requireStage(query);
        const row = data.playerTotal.get(`${stage.id}|${requireEntrant(query.entrant).id}`);
        if (!row) throw new Error(`no stroke total for ${query.entrant}`);
        if (query.field === "total") return row.total;
        if (query.field === "rank") return row.total_rank;
        if (query.field === "rounds_played") return row.rounds_played;
        const best = /^best([0-9]+)$/.exec(query.field);
        if (best) return row.counting_scores[Number(best[1]) - 1] ?? null;
        throw new Error(`unknown stroke_player field ${query.field}`);
      }
      case "stroke_player_group": {
        const stage = requireStage(query);
        const row = data.playerGroup.get(`${stage.id}|${requireEntrant(query.entrant).id}|${query.group}`);
        if (!row) throw new Error(`no group total for ${query.entrant} ${query.group}`);
        return query.field === "rank" ? row.group_rank : row.group_total;
      }
      case "stroke_team": {
        const stage = requireStage(query);
        const row = data.teamTotal.get(`${stage.id}|${requireTeam(query.team).id}`);
        if (!row) throw new Error(`no team total for ${query.team}`);
        if (query.field === "total") return row.total;
        if (query.field === "rank") return row.total_rank;
        if (query.field === "rounds_text") return `Rounds: ${row.counted_rounds}/${query.rounds_available}`;
        throw new Error(`unknown stroke_team field ${query.field}`);
      }
      case "stroke_team_group": {
        const stage = requireStage(query);
        const row = data.teamGroup.get(`${stage.id}|${requireTeam(query.team).id}|${query.group}`);
        if (!row) throw new Error(`no team group total for ${query.team} ${query.group}`);
        return row.group_total;
      }
      case "stroke_player_list": {
        // A "top N" list shows N rows plus any that tie with the Nth.
        const stage = requireStage(query);
        const row = data.playerList.get(`${stage.id}|${query.position}`);
        if (!row) return null;
        // The sheet shows nothing at all until some score exists.
        if (data.playerList.get(`${stage.id}|1`)?.total === null) return null;
        if (query.top_n && query.position > query.top_n) {
          const last = data.playerList.get(`${stage.id}|${query.top_n}`);
          if (row.total !== last?.total) return null;
        }
        if (query.field === "name") return entrantName(stage.id, row.entrant_id);
        return query.field === "rank" ? row.total_rank : row.total;
      }
      case "stroke_team_list": {
        const stage = requireStage(query);
        const row = data.teamList.get(`${stage.id}|${query.position}`);
        if (!row) return null;
        if (query.field === "name") return teamName(row.team_id);
        return query.field === "rank" ? row.total_rank : row.total;
      }
      case "stroke_group_list": {
        const stage = requireStage(query);
        const row = data.groupList.get(`${stage.id}|${query.group}|${query.position}`);
        if (!row) return null;
        const first = data.groupList.get(`${stage.id}|${query.group}|1`);
        if (!first || first.group_total === null) return null;
        if (query.top_n && query.position > query.top_n) {
          const last = data.groupList.get(`${stage.id}|${query.group}|${query.top_n}`);
          if (row.group_total !== last?.group_total) return null;
        }
        if (query.field === "name") return entrantName(stage.id, row.entrant_id);
        return query.field === "rank" ? row.group_rank : row.group_total;
      }
      case "match_games": {
        const stage = requireStage(query);
        const match = data.matchByStageKey.get(`${stage.id}|${query.match_key}`);
        if (!match) throw new Error(`match ${query.stage_key}/${query.match_key} is not in the database`);
        const row = data.gameResult.get(match.id);
        if (!row) throw new Error(`no game result for match ${query.match_key}`);
        if (!(query.field in row)) throw new Error(`unknown match_games field ${query.field}`);
        return row[query.field];
      }
      case "standings": {
        const stage = requireStage(query);
        const row = data.standing.get(`${stage.id}|${requireEntrant(query.entrant).id}`);
        if (!row) throw new Error(`no standings row for ${query.entrant}`);
        if (!(query.field in row)) throw new Error(`unknown standings field ${query.field}`);
        return row[query.field];
      }
      case "seed_points": {
        const row = data.seedByEntrant.get(requireEntrant(query.entrant).id);
        if (!row) return null;
        return query.field === "calculated_seed" ? row.calculated_seed : row.seed_points;
      }
      case "seed_list": {
        const row = data.seedByPosition.get(query.position);
        if (!row) return null;
        const entrant = data.entrantById.get(row.entrant_id);
        if (query.field === "name") return entrant?.display_name ?? null;
        if (query.field === "discord_user_id") return entrant?.discord_user_id ?? null;
        return query.field === "position" ? row.calculated_seed : row.seed_points;
      }
      case "entrant": {
        const entrant = requireEntrant(query.entrant);
        if (query.field === "team_name") return teamName(entrant.team_id);
        return entrant[query.field] ?? null;
      }
      case "raw_match": {
        const stage = requireStage(query);
        const match = data.matchByStageKey.get(`${stage.id}|${query.match_key}`);
        if (!match) throw new Error(`match ${query.stage_key}/${query.match_key} is not in the database`);
        const side = (prefix) => match[`${prefix}_is_bye`] ? (query.bye_label ?? "BYE")
          : match[`${prefix}_entrant_id`] !== null ? entrantName(stage.id, match[`${prefix}_entrant_id`])
            : teamName(match[`${prefix}_team_id`]);
        if (query.field === "a_name") return side("a");
        if (query.field === "b_name") return side("b");
        if (query.field === "score_a") return match.score_a ?? match.score_a_text;
        if (query.field === "score_b") return match.score_b ?? match.score_b_text;
        if (query.field === "a_slot" || query.field === "b_slot") {
          const entrantId = match[`${query.field[0]}_entrant_id`];
          return entrantId === null ? null : data.entryByStageEntrant.get(`${stage.id}|${entrantId}`)?.slot ?? null;
        }
        return match[query.field] ?? null;
      }
      case "raw_entry": {
        const stage = requireStage(query);
        const entry = data.entryByStageKey.get(`${stage.id}|${query.entry_key}`);
        if (!entry) throw new Error(`stage entry ${query.entry_key} is not in the database`);
        if (query.field === "name") {
          return entry.entrant_id !== null ? entrantName(stage.id, entry.entrant_id) : teamName(entry.team_id);
        }
        return entry[query.field] ?? null;
      }
      default:
        throw new Error(`unknown expectation source ${query.source}`);
    }
  }
}

// Compares every expectation and returns a report grouped by tab. `workbook`
// is optional: with it, formula cells that no expectation covers are counted
// and listed with the adapter's stated reason, so nothing is skipped silently.
export async function runParity(document, database, { workbook = null } = {}) {
  const editions = await database.select("results_editions", {
    filters: { competition_key: `in.(${[...new Set(document.editions.map((row) => row.competition_key))].join(",")})` },
  });
  const editionIds = new Map(editions.map((row) => [editionRef(row), row.id]));
  const resolvers = new Map();
  for (const edition of document.editions) {
    const id = editionIds.get(editionRef(edition));
    if (id === undefined) throw new Error(`Edition ${editionRef(edition)} is not loaded.`);
    resolvers.set(editionRef(edition), resolver(await loadEdition(database, id)));
  }

  let archived = null;
  const archivedValue = async (query) => {
    if (!archived) {
      const keys = [...new Set(document.archivedRankings.map((row) => row.competition_key))];
      const rows = keys.length
        ? await database.select("results_archived_rankings", { filters: { competition_key: `in.(${keys.join(",")})` } })
        : [];
      archived = new Map(rows.map((row) => [`${row.competition_key}|${row.season}|${row.position}`, row]));
    }
    return archived.get(`${query.competition_key}|${query.season}|${query.position}`)?.[query.field] ?? null;
  };

  const tabs = new Map();
  const tabReport = (tab) => {
    if (!tabs.has(tab)) tabs.set(tab, { tab, compared: 0, differences: [], explained: 0, uncovered: [], unexplained: 0 });
    return tabs.get(tab);
  };
  for (const tab of document.importedTabs) tabReport(tab);

  const covered = new Set();
  for (const expectation of document.expectations) {
    const { tab, cell, expected, ...query } = expectation;
    const report = tabReport(tab);
    covered.add(`${tab}!${cell}`);
    report.compared += 1;
    let actual;
    try {
      actual = query.source === "archived"
        ? await archivedValue(query)
        : resolvers.get(editionRef(query))(query);
    } catch (error) {
      report.differences.push({ cell, field: `${query.source}.${query.field}`, expected, actual: `error: ${error.message}` });
      continue;
    }
    // A deliberate difference of a known size: the sheet must be higher than
    // the database by exactly that much, and anything else is a mismatch.
    if (query.sheet_offset !== undefined) {
      const difference = { cell, field: `${query.source}.${query.field}`, expected, actual: actual ?? null };
      if (typeof actual === "number" && Number(expected ?? 0) - actual === query.sheet_offset) {
        difference.cause = query.sheet_cause;
        report.explained += 1;
      } else {
        difference.note = `expected the database to be ${query.sheet_offset} below the sheet`;
      }
      report.differences.push(difference);
      continue;
    }
    // SUM reads a blank as 0, so some comparisons treat the two alike.
    if (query.blank_as_zero ? !sameValue(expected ?? 0, actual ?? 0) : !sameValue(expected, actual)) {
      const difference = { cell, field: `${query.source}.${query.field}`, expected, actual: actual ?? null };
      if (typeof expected === "string" && typeof actual === "string" && nameKey(expected) === nameKey(actual)) {
        difference.note = "differs only in letter case or spacing";
      }
      // The adapter states a cause where the sheet itself shows why its value
      // is off (for example a SUM that skips a number typed as text).
      if (query.sheet_adjust && query.sheet_adjust.blank.length + query.sheet_adjust.exclude.length > 0) {
        // Only a cause that reproduces the sheet's value exactly is accepted.
        const sheetStyle = resolvers.get(editionRef(query)).sheetValue(query);
        if (sheetStyle !== undefined && sameValue(expected, sheetStyle)) {
          difference.cause = query.sheet_adjust.causes.join("; ");
          report.explained += 1;
        }
      }
      report.differences.push(difference);
    }
  }

  if (workbook) {
    for (const tab of document.importedTabs) {
      if (!workbook.has(tab)) continue;
      const report = tabReport(tab);
      const groups = new Map();
      for (const ref of workbook.sheet(tab).formulaCells()) {
        if (covered.has(`${tab}!${ref}`)) continue;
        const reason = document.explanationFor(tab, ref);
        if (!reason) report.unexplained += 1;
        const label = reason ?? "NOT EXPLAINED";
        if (!groups.has(label)) groups.set(label, []);
        groups.get(label).push(ref);
      }
      for (const [reason, refs] of groups) {
        refs.sort((a, b) => {
          const left = splitRef(a);
          const right = splitRef(b);
          return columnIndex(left.column) - columnIndex(right.column) || left.row - right.row;
        });
        report.uncovered.push({ reason, count: refs.length, first: refs[0], last: refs[refs.length - 1] });
      }
    }
  }

  const reports = [...tabs.values()];
  return {
    adapter: document.adapter,
    tabs: reports,
    skippedTabs: document.skippedTabs,
    warnings: document.warnings,
    compared: reports.reduce((sum, report) => sum + report.compared, 0),
    differences: reports.reduce((sum, report) => sum + report.differences.length, 0),
    explainedDifferences: reports.reduce((sum, report) => sum + report.explained, 0),
    unexplained: reports.reduce((sum, report) => sum + report.unexplained, 0),
  };
}

function show(value) {
  return value === null || value === undefined ? "(blank)" : JSON.stringify(value);
}

export function formatReport(report, { maxDifferences = 40 } = {}) {
  const lines = [`Parity report: ${report.adapter}`];
  for (const tab of report.tabs) {
    const status = tab.differences.length === 0
      ? "match"
      : `${tab.differences.length} difference(s)${tab.explained ? `, ${tab.explained} with a stated cause` : ""}`;
    lines.push(`  ${tab.tab}: ${tab.compared} derived cell(s) compared, ${status}`);
    for (const difference of tab.differences.slice(0, maxDifferences)) {
      lines.push(`    ${difference.cell} [${difference.field}] sheet=${show(difference.expected)} database=${show(difference.actual)}${difference.note ? ` (${difference.note})` : ""}${difference.cause ? ` — cause: ${difference.cause}` : ""}`);
    }
    if (tab.differences.length > maxDifferences) {
      lines.push(`    … ${tab.differences.length - maxDifferences} more`);
    }
    for (const group of tab.uncovered) {
      lines.push(`    not compared: ${group.count} formula cell(s) ${group.first}…${group.last} — ${group.reason}`);
    }
  }
  for (const skipped of report.skippedTabs) lines.push(`  ${skipped.tab}: not imported — ${skipped.reason}`);
  for (const warning of report.warnings) lines.push(`  warning: ${warning}`);
  const caused = report.explainedDifferences ?? 0;
  lines.push(`Total: ${report.compared} compared, ${report.differences} difference(s)${caused ? ` (${caused} with a stated cause)` : ""}, ${report.unexplained} formula cell(s) with no stated reason.`);
  return lines.join("\n");
}
