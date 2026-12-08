// Writes an importer document into the results tables.
//
// The load is idempotent on natural keys: every row is upserted on the key
// that identifies it in the sheet (competition, edition, stage, name, match
// number, round), and rows of an imported edition that are no longer in the
// document are removed. Editions the document does not mention are untouched.

const editionRef = (row) => `${row.competition_key}/${row.edition_key}`;
const stageRef = (row) => `${editionRef(row)}/${row.stage_key}`;

function requireId(map, ref, what) {
  const id = map.get(ref);
  if (id === undefined) throw new Error(`Import refers to ${what} ${ref}, which the document does not define.`);
  return id;
}

function sideColumns(prefix, side, edition, ids, withFeeders) {
  const columns = {
    [`${prefix}_entrant_id`]: null,
    [`${prefix}_team_id`]: null,
    [`${prefix}_from_match_id`]: null,
    [`${prefix}_from_outcome`]: null,
    [`${prefix}_is_bye`]: false,
  };
  if (!side) return columns;
  if (side.bye) columns[`${prefix}_is_bye`] = true;
  else if (side.entrant) columns[`${prefix}_entrant_id`] = requireId(ids.entrants, `${edition}/${side.entrant}`, "entrant");
  else if (side.team) columns[`${prefix}_team_id`] = requireId(ids.teams, `${edition}/${side.team}`, "team");
  else if (side.from && withFeeders) {
    columns[`${prefix}_from_match_id`] = requireId(ids.matches, `${edition}/${side.from.stage_key}/${side.from.match_key}`, "match");
    columns[`${prefix}_from_outcome`] = side.outcome;
  }
  return columns;
}

// The stage/order constraint is immediate. Free occupied destination slots
// before writing a changed layout, keeping round keys (and their scores) intact.
async function upsertStageRounds(database, rounds) {
  const table = "results_stage_rounds";
  const conflictKey = "stage_id,round_key";
  const ordersByStage = new Map();
  for (const round of rounds) {
    if (!ordersByStage.has(round.stage_id)) ordersByStage.set(round.stage_id, new Map());
    const desired = ordersByStage.get(round.stage_id);
    if (desired.has(round.round_order)) throw new Error(`Duplicate round order ${round.round_order} in stage ${round.stage_id}.`);
    desired.set(round.round_order, round.round_key);
  }
  for (const [stageId, desired] of ordersByStage) {
    const existing = await database.select(table, {
      columns: "stage_id,round_key,round_group,round_order,label",
      filters: { stage_id: `eq.${stageId}` },
    });
    const occupied = new Set([...desired.keys(), ...existing.map((round) => round.round_order)]);
    const displaced = [];
    let freeOrder = 1;
    for (const round of existing) {
      if (!desired.has(round.round_order) || desired.get(round.round_order) === round.round_key) continue;
      while (occupied.has(freeOrder)) freeOrder += 1;
      displaced.push({ ...round, round_order: freeOrder });
      freeOrder += 1;
    }
    if (displaced.length) await database.upsert(table, displaced, conflictKey);
  }
  return database.upsert(table, rounds, conflictKey);
}

export async function loadDocument(document, database) {
  const summary = {};
  const note = (table, upserted, deleted = 0) => {
    summary[table] = { upserted: (summary[table]?.upserted ?? 0) + upserted, deleted: (summary[table]?.deleted ?? 0) + deleted };
  };
  const ids = { editions: new Map(), stages: new Map(), teams: new Map(), entrants: new Map(), matches: new Map() };

  if (document.competitions.length) {
    await database.upsert("results_competitions", document.competitions, "competition_key");
    note("results_competitions", document.competitions.length);
  }

  for (const row of await database.upsert("results_editions", document.editions, "competition_key,edition_key")) {
    ids.editions.set(editionRef(row), row.id);
  }
  note("results_editions", document.editions.length);

  const stageRows = document.stages.map((stage) => ({
    edition_id: requireId(ids.editions, editionRef(stage), "edition"),
    stage_key: stage.stage_key,
    label: stage.label,
    format: stage.format,
    sort_order: stage.sort_order,
    rules: stage.rules,
  }));
  const editionById = new Map([...ids.editions].map(([ref, id]) => [id, ref]));
  for (const row of await database.upsert("results_stages", stageRows, "edition_id,stage_key")) {
    ids.stages.set(`${editionById.get(row.edition_id)}/${row.stage_key}`, row.id);
  }
  note("results_stages", stageRows.length);

  const kept = {
    results_stage_rounds: new Set(), results_teams: new Set(), results_entrants: new Set(),
    results_matches: new Set(), results_match_games: new Set(), results_stage_entries: new Set(),
    results_stroke_rounds: new Set(), results_stages: new Set(ids.stages.values()),
  };
  const keep = (table, rows) => rows.forEach((row) => kept[table].add(row.id));

  const roundRows = document.stageRounds.map((round) => ({
    stage_id: requireId(ids.stages, stageRef(round), "stage"),
    round_key: round.round_key,
    round_group: round.round_group,
    round_order: round.round_order,
    label: round.label,
  }));
  keep("results_stage_rounds", await upsertStageRounds(database, roundRows));
  note("results_stage_rounds", roundRows.length);

  const teamRows = document.teams.map((team) => ({
    edition_id: requireId(ids.editions, editionRef(team), "edition"),
    team_key: team.team_key,
    name: team.name,
    sort_order: team.sort_order,
    details: team.details,
  }));
  for (const row of await database.upsert("results_teams", teamRows, "edition_id,team_key")) {
    ids.teams.set(`${editionById.get(row.edition_id)}/${row.team_key}`, row.id);
    kept.results_teams.add(row.id);
  }
  note("results_teams", teamRows.length);

  const entrantRows = document.entrants.map((entrant) => ({
    edition_id: requireId(ids.editions, editionRef(entrant), "edition"),
    name_key: entrant.name_key,
    display_name: entrant.display_name,
    discord_user_id: entrant.discord_user_id,
    team_id: entrant.team_key ? requireId(ids.teams, `${editionRef(entrant)}/${entrant.team_key}`, "team") : null,
    seed: entrant.seed,
    sort_order: entrant.sort_order,
    details: entrant.details,
  }));
  for (const row of await database.upsert("results_entrants", entrantRows, "edition_id,name_key")) {
    ids.entrants.set(`${editionById.get(row.edition_id)}/${row.name_key}`, row.id);
    kept.results_entrants.add(row.id);
  }
  note("results_entrants", entrantRows.length);

  // Matches go in twice: first without feeder links, so every match has an
  // id, then again with the links resolved to those ids.
  const stageById = new Map([...ids.stages].map(([ref, id]) => [id, ref]));
  const matchRow = (match, withFeeders) => {
    const edition = editionRef(match);
    return {
      edition_id: requireId(ids.editions, edition, "edition"),
      stage_id: requireId(ids.stages, stageRef(match), "stage"),
      match_key: match.match_key,
      sort_order: match.sort_order,
      match_number: match.match_number,
      round_code: match.round_code,
      group_key: match.group_key,
      week: match.week,
      ...sideColumns("a", match.a, edition, ids, withFeeders),
      ...sideColumns("b", match.b, edition, ids, withFeeders),
      score_a: match.score_a,
      score_b: match.score_b,
      score_a_text: match.score_a_text,
      score_b_text: match.score_b_text,
      outcome: match.outcome,
      forfeit_side: match.forfeit_side,
      winner_override: match.winner_override,
      notes: match.notes,
      details: match.details,
    };
  };
  for (const row of await database.upsert("results_matches", document.matches.map((match) => matchRow(match, false)), "stage_id,match_key")) {
    ids.matches.set(`${stageById.get(row.stage_id)}/${row.match_key}`, row.id);
    kept.results_matches.add(row.id);
  }
  const linked = document.matches.filter((match) => match.a?.from || match.b?.from);
  if (linked.length) {
    await database.upsert("results_matches", linked.map((match) => matchRow(match, true)), "stage_id,match_key");
  }
  note("results_matches", document.matches.length);

  const gameRows = document.matchGames.map((game) => ({
    match_id: requireId(ids.matches, `${stageRef(game)}/${game.match_key}`, "match"),
    kind: game.kind,
    game_number: game.game_number,
    score_a: game.score_a,
    score_b: game.score_b,
    score_a_text: game.score_a_text,
    score_b_text: game.score_b_text,
  }));
  keep("results_match_games", await database.upsert("results_match_games", gameRows, "match_id,kind,game_number"));
  note("results_match_games", gameRows.length);

  const entryRows = document.stageEntries.map((entry) => {
    const edition = editionRef(entry);
    return {
      edition_id: requireId(ids.editions, edition, "edition"),
      stage_id: requireId(ids.stages, stageRef(entry), "stage"),
      entry_key: entry.entry_key,
      entrant_id: entry.entrant ? requireId(ids.entrants, `${edition}/${entry.entrant}`, "entrant") : null,
      team_id: entry.team ? requireId(ids.teams, `${edition}/${entry.team}`, "team") : null,
      from_match_id: entry.from
        ? requireId(ids.matches, `${edition}/${entry.from.stage_key}/${entry.from.match_key}`, "match")
        : null,
      from_outcome: entry.from ? entry.from.outcome : null,
      group_key: entry.group_key,
      seed: entry.seed,
      slot: entry.slot,
      display_name: entry.display_name,
      withdrawn: entry.withdrawn ?? false,
      typed_points: entry.typed_points,
      typed_diff: entry.typed_diff,
      typed_record: entry.typed_record,
      is_captain: entry.is_captain ?? false,
      details: entry.details,
    };
  });
  keep("results_stage_entries", await database.upsert("results_stage_entries", entryRows, "stage_id,entry_key"));
  note("results_stage_entries", entryRows.length);

  const strokeRows = document.strokeRounds.map((round) => {
    const edition = editionRef(round);
    return {
      edition_id: requireId(ids.editions, edition, "edition"),
      stage_id: requireId(ids.stages, stageRef(round), "stage"),
      entrant_id: requireId(ids.entrants, `${edition}/${round.entrant}`, "entrant"),
      round_key: round.round_key,
      score: round.score,
    };
  });
  keep("results_stroke_rounds", await database.upsert("results_stroke_rounds", strokeRows, "stage_id,entrant_id,round_key"));
  note("results_stroke_rounds", strokeRows.length);

  // Remove rows of the imported editions that the document no longer has,
  // children before the rows they point at.
  for (const editionId of ids.editions.values()) {
    const filter = { edition_id: `eq.${editionId}` };
    const stale = async (table, rows) => {
      const gone = rows.map((row) => row.id).filter((id) => !kept[table].has(id));
      if (gone.length) note(table, 0, await database.removeIds(table, gone));
    };
    await stale("results_stroke_rounds", await database.select("results_stroke_rounds", { columns: "id", filters: filter }));
    await stale("results_stage_entries", await database.select("results_stage_entries", { columns: "id", filters: filter }));
    await stale("results_match_games", await database.select("results_match_games", {
      columns: "id,results_matches!inner(edition_id)",
      filters: { "results_matches.edition_id": `eq.${editionId}` },
    }));
    await stale("results_matches", await database.select("results_matches", { columns: "id", filters: filter }));
    await stale("results_entrants", await database.select("results_entrants", { columns: "id", filters: filter }));
    await stale("results_teams", await database.select("results_teams", { columns: "id", filters: filter }));
    await stale("results_stage_rounds", await database.select("results_stage_rounds", {
      columns: "id,results_stages!inner(edition_id)",
      filters: { "results_stages.edition_id": `eq.${editionId}` },
    }));
    await stale("results_stages", await database.select("results_stages", { columns: "id", filters: filter }));
  }

  if (document.archivedRankings.length) {
    const saved = await database.upsert("results_archived_rankings", document.archivedRankings, "competition_key,season,position");
    note("results_archived_rankings", document.archivedRankings.length);
    const keptIds = new Set(saved.map((row) => row.id));
    const seasons = new Map();
    for (const row of document.archivedRankings) {
      if (!seasons.has(row.competition_key)) seasons.set(row.competition_key, new Set());
      seasons.get(row.competition_key).add(row.season);
    }
    for (const [competitionKey, seasonSet] of seasons) {
      const existing = await database.select("results_archived_rankings", {
        columns: "id",
        filters: { competition_key: `eq.${competitionKey}`, season: `in.(${[...seasonSet].join(",")})` },
      });
      const gone = existing.map((row) => row.id).filter((id) => !keptIds.has(id));
      if (gone.length) note("results_archived_rankings", 0, await database.removeIds("results_archived_rankings", gone));
    }
  }

  return summary;
}

// Removes every competition whose key starts with the prefix, with all of
// its editions and archived rows. Used to clear synthetic fixtures.
export async function removeCompetitionsWithPrefix(database, prefix) {
  if (!/^[a-z0-9]+-$/.test(prefix)) throw new Error("A cleanup prefix must look like `synthetic-`.");
  const pattern = `like.${prefix}*`;
  await database.remove("results_archived_rankings", { competition_key: pattern });
  await database.remove("results_editions", { competition_key: pattern });
  await database.remove("results_competitions", { competition_key: pattern });
}
