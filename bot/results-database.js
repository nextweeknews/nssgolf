"use strict";

// Reads for the bot jobs from the Supabase results tables and calculation
// views (docs/tournament-results-database.md). Every relation used here is
// readable by the service role only, so callers pass a service-role client.

const RESULTS_PAGE_SIZE = 1000;

// Editions a bot output may use: the ones published_tournament_results gives
// the public pages. A draft edition is not public yet, and `locked` is a
// status the results editor no longer sets and the pages do not show.
const PUBLIC_EDITION_STATUSES = ["published"];

function applyFilters(query, filters = {}) {
  let filtered = query;
  for (const [column, value] of Object.entries(filters)) {
    filtered = Array.isArray(value) ? filtered.in(column, value) : filtered.eq(column, value);
  }
  return filtered;
}

async function selectAll(supabase, table, columns, filters = {}, order = ["id"]) {
  const rows = [];
  for (let from = 0; ; from += RESULTS_PAGE_SIZE) {
    let query = applyFilters(supabase.from(table).select(columns), filters);
    for (const column of order) query = query.order(column, { ascending: true });
    const { data, error } = await query.range(from, from + RESULTS_PAGE_SIZE - 1);
    if (error) throw new Error(`${table} read failed: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < RESULTS_PAGE_SIZE) return rows;
  }
}

async function loadEdition(supabase, competitionKey, editionKey, { statuses = PUBLIC_EDITION_STATUSES } = {}) {
  const rows = await selectAll(
    supabase,
    "results_editions",
    "id,competition_key,edition_key,label,ordinal,status",
    { competition_key: competitionKey, edition_key: String(editionKey) }
  );
  const edition = rows[0];
  if (!edition) {
    throw new Error(`${competitionKey} ${editionKey} is not in the results database.`);
  }
  if (statuses && !statuses.includes(edition.status)) {
    throw new Error(
      `${competitionKey} ${editionKey} is ${edition.status} in the results database; only ${statuses.join(" or ")} editions are read.`
    );
  }
  return edition;
}

async function loadStages(supabase, editionId) {
  return selectAll(
    supabase,
    "results_stages",
    "id,edition_id,stage_key,label,format,sort_order,rules",
    { edition_id: editionId },
    ["sort_order", "id"]
  );
}

async function loadEntrants(supabase, editionIds) {
  return selectAll(
    supabase,
    "results_entrants",
    "id,edition_id,name_key,display_name,discord_user_id,team_id,sort_order",
    { edition_id: editionIds }
  );
}

async function loadStageEntries(supabase, stageIds) {
  if (!stageIds.length) return [];
  return selectAll(
    supabase,
    "results_stage_entries",
    "id,edition_id,stage_id,entrant_id,group_key,slot,display_name,withdrawn",
    { stage_id: stageIds }
  );
}

async function loadMatches(supabase, editionId) {
  return selectAll(
    supabase,
    "results_matches",
    "id,edition_id,stage_id,match_key,sort_order,match_number,round_code,group_key,week," +
      "a_entrant_id,b_entrant_id,a_is_bye,b_is_bye,score_a,score_b,score_a_text,score_b_text,outcome,details",
    { edition_id: editionId },
    ["stage_id", "sort_order", "id"]
  );
}

async function loadMatchGameResults(supabase, filters) {
  return selectAll(
    supabase,
    "results_match_game_results",
    "match_id,edition_id,stage_id,match_key,sort_order,round_code,group_key,week," +
      "a_entrant_id,b_entrant_id,is_pending,is_void,games_won_a,games_won_b,result_a,result_b",
    filters,
    ["stage_id", "sort_order", "match_id"]
  );
}

async function loadRoundRobinStandings(supabase, stageId) {
  return selectAll(
    supabase,
    "results_round_robin_standings",
    "stage_entry_id,stage_id,entrant_id,group_key,slot,withdrawn,match_wins,match_losses,games_won,games_lost,diff",
    { stage_id: stageId },
    ["group_key", "slot", "stage_entry_id"]
  );
}

async function loadBracketState(supabase, editionId) {
  const { data, error } = await supabase.rpc("results_bracket_state", { p_edition_id: editionId });
  if (error) throw new Error(`results_bracket_state(${editionId}) failed: ${error.message}`);
  return data || [];
}

// The name a stage shows for an entrant: the tab's own spelling where it has
// one, otherwise the entrant's edition name.
function stageNameLookup(entrants, stageEntries) {
  const entrantNames = new Map(entrants.map((entrant) => [entrant.id, entrant.display_name]));
  const entryNames = new Map();
  for (const entry of stageEntries) {
    if (entry.entrant_id != null && entry.display_name) {
      entryNames.set(`${entry.stage_id}/${entry.entrant_id}`, entry.display_name);
    }
  }
  return (stageId, entrantId) =>
    entryNames.get(`${stageId}/${entrantId}`) ?? entrantNames.get(entrantId) ?? "";
}

module.exports = {
  PUBLIC_EDITION_STATUSES,
  loadBracketState,
  loadEdition,
  loadEntrants,
  loadMatchGameResults,
  loadMatches,
  loadRoundRobinStandings,
  loadStageEntries,
  loadStages,
  selectAll,
  stageNameLookup,
};
