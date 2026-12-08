import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync } from "node:fs";

import { adapterFor, adapters } from "./adapters/index.mjs";
import { createDatabase } from "./database.mjs";
import { loadDocument } from "./load.mjs";
import { formatReport, runParity, sameValue } from "./parity.mjs";
import { syntheticWorkbooks } from "./synthetic-workbooks.mjs";
import { workbookFromObject } from "./xlsx.mjs";

const build = (key) => adapterFor(key).build(syntheticWorkbooks[key]());
const match = (document, stageKey, matchKey, editionKey = null) => document.matches.find((row) =>
  row.stage_key === stageKey && row.match_key === String(matchKey) && (editionKey === null || row.edition_key === editionKey));
const entrant = (document, nameKey, editionKey = null) => document.entrants.find((row) =>
  row.name_key === nameKey && (editionKey === null || row.edition_key === editionKey));
const stage = (document, stageKey, editionKey = null) => document.stages.find((row) =>
  row.stage_key === stageKey && (editionKey === null || row.edition_key === editionKey));
const entry = (document, stageKey, entryKey, editionKey = null) => document.stageEntries.find((row) =>
  row.stage_key === stageKey && row.entry_key === entryKey && (editionKey === null || row.edition_key === editionKey));

// An in-memory stand-in for the results tables: upserts on the conflict
// columns and hands out ids, enough to run the loader without a database.
function fakeDatabase() {
  const tables = new Map();
  let nextId = 1;
  const rowsOf = (table) => {
    if (!tables.has(table)) tables.set(table, new Map());
    return tables.get(table);
  };
  const parentEdition = (table, row) => {
    if (table === "results_match_games") return [...rowsOf("results_matches").values()].find((parent) => parent.id === row.match_id)?.edition_id;
    if (table === "results_stage_rounds") return [...rowsOf("results_stages").values()].find((parent) => parent.id === row.stage_id)?.edition_id;
    return row.edition_id;
  };
  return {
    tables,
    upserts: [],
    async upsert(table, rows, onConflict) {
      this.upserts.push({ table, onConflict, count: rows.length });
      const stored = rowsOf(table);
      return rows.map((row) => {
        const conflictKey = onConflict.split(",").map((column) => JSON.stringify(row[column])).join("|");
        const existing = stored.get(conflictKey);
        if (table === "results_stage_rounds") {
          const taken = [...stored.values()].some((other) => other.stage_id === row.stage_id
            && other.round_order === row.round_order && other.round_key !== row.round_key);
          assert.ok(!taken, `round order ${row.round_order} is already occupied`);
        }
        const saved = { ...existing, ...row, id: existing?.id ?? (nextId += 1) };
        stored.set(conflictKey, saved);
        return saved;
      });
    },
    async select(table, { filters = {} } = {}) {
      return [...rowsOf(table).values()].filter((row) => Object.entries(filters).every(([name, filter]) => {
        const value = name.endsWith(".edition_id") ? parentEdition(table, row) : row[name];
        if (filter.startsWith("eq.")) return String(value) === filter.slice(3);
        if (filter.startsWith("in.(")) return filter.slice(4, -1).split(",").includes(String(value));
        throw new Error(`fake database: unsupported filter ${filter}`);
      }));
    },
    async removeIds(table, ids) {
      const stored = rowsOf(table);
      let removed = 0;
      for (const [conflictKey, row] of stored) {
        if (ids.includes(row.id)) {
          stored.delete(conflictKey);
          removed += 1;
        }
      }
      return removed;
    },
  };
}

for (const key of adapters.keys()) {
  test(`${key}: every formula cell of an imported tab is compared or explained`, () => {
    const workbook = syntheticWorkbooks[key]();
    const document = adapterFor(key).build(workbook);
    for (const { route_path } of document.competitions) {
      if (route_path) {
        const page = route_path.endsWith("/") ? route_path + "index.html" : route_path;
        assert.ok(existsSync(new URL("../.." + page, import.meta.url)), `missing competition page ${page}`);
      }
    }
    const compared = new Set(document.expectations.map((row) => `${row.tab}!${row.cell}`));
    const missing = [];
    for (const tab of document.importedTabs) {
      assert.ok(workbook.has(tab), `${tab} is a tab of the workbook`);
      for (const ref of workbook.sheet(tab).formulaCells()) {
        if (!compared.has(`${tab}!${ref}`) && !document.explanationFor(tab, ref)) missing.push(`${tab}!${ref}`);
      }
    }
    assert.deepEqual(missing, []);
    const accounted = new Set([...document.importedTabs, ...document.skippedTabs.map((row) => row.tab)]);
    assert.deepEqual(workbook.sheetNames().filter((tab) => !accounted.has(tab)), [], "every tab is imported or named as skipped");
    assert.deepEqual(document.warnings, []);
  });

  test(`${key}: loads in dependency order and a second load changes nothing`, async () => {
    const database = fakeDatabase();
    const first = await loadDocument(build(key), database);
    const sizes = new Map([...database.tables].map(([table, rows]) => [table, rows.size]));
    const second = await loadDocument(build(key), database);
    for (const [table, counts] of Object.entries(second)) {
      assert.equal(counts.deleted, 0, `${table}: nothing removed on re-import`);
      assert.equal(counts.upserted, first[table].upserted);
    }
    for (const [table, rows] of database.tables) assert.equal(rows.size, sizes.get(table), `${table}: no duplicates on re-import`);
    const order = [...new Set(database.upserts.map((call) => call.table))];
    assert.ok(order.indexOf("results_editions") < order.indexOf("results_stages"));
    assert.ok(order.indexOf("results_entrants") < order.indexOf("results_matches"));
    assert.ok(order.indexOf("results_matches") < order.indexOf("results_stage_entries"));
  });
}

test("a row dropped from the sheet is removed on the next load, other editions are kept", async () => {
  const database = fakeDatabase();
  await loadDocument(build("masters"), database);
  await loadDocument(build("championship"), database);
  const trimmed = build("masters");
  trimmed.matchGames = trimmed.matchGames.slice(1);
  const summary = await loadDocument(trimmed, database);
  assert.equal(summary.results_match_games.deleted, 1);
  assert.equal(database.tables.get("results_matches").size, build("masters").matches.length + build("championship").matches.length);
});

test("re-import removes and swaps round columns while keeping surviving scores and round IDs", async () => {
  const database = fakeDatabase();
  const workbook = syntheticWorkbooks.proleague();
  const load = () => loadDocument(adapterFor("proleague").build(workbook), database);
  await load();
  const [edition] = await database.select("results_editions", { filters: { edition_key: "eq.6" } });
  const [stage] = await database.select("results_stages", { filters: { edition_id: `eq.${edition.id}`, stage_key: "eq.stage-1" } });
  const byStage = { filters: { stage_id: `eq.${stage.id}` } };
  const rounds = async () => (await database.select("results_stage_rounds", byStage)).sort((a, b) => a.round_order - b.round_order);
  const initial = await rounds();
  const scores = await database.select("results_stroke_rounds", byStage);
  const sheet = workbook.sheet("Season 6, Stage 1");
  sheet.cells.delete("L3");
  assert.equal((await load()).results_stage_rounds.deleted, 1);
  assert.deepEqual((await rounds()).map((r) => [r.id, r.round_order]), initial.slice(1).map((r, i) => [r.id, i + 1]));
  // Swap the two surviving headers and their score cells together.
  for (let row = 3; row <= sheet.maxRow; row += 1) {
    const left = sheet.cell(`M${row}`);
    const right = sheet.cell(`N${row}`);
    if (right) sheet.set(`M${row}`, right); else sheet.cells.delete(`M${row}`);
    if (left) sheet.set(`N${row}`, left); else sheet.cells.delete(`N${row}`);
  }
  await load();
  const reordered = await rounds();
  assert.deepEqual(reordered.slice(0, 2).map((r) => [r.id, r.round_order]), [[initial[2].id, 1], [initial[1].id, 2]]);
  assert.deepEqual(await database.select("results_stroke_rounds", byStage), scores.filter((r) => r.round_key !== "1-1"));
  assert.equal((await load()).results_stage_rounds.deleted, 0);
  assert.deepEqual(await rounds(), reordered);
});

test("stale match deletion clears feeder links across batch boundaries", async () => {
  const ids = Array.from({ length: 151 }, (_, index) => index + 1);
  const rows = new Map(ids.map((id) => [id, {}]));
  rows.set(151, { a_from_match_id: 1, a_from_outcome: "winner", b_from_match_id: 2, b_from_outcome: "loser" });
  rows.set(152, { a_from_match_id: 153, a_from_outcome: "winner" });
  rows.set(153, {});

  const database = createDatabase({ url: "http://127.0.0.1", key: "fixture", fetchImpl: async (url, options) => {
    const filter = new URL(url).searchParams.get("id");
    const batch = new Set(filter.match(/[0-9]+/g).map(Number));
    assert.ok(batch.size <= 150);
    if (options.method === "PATCH") {
      const changes = JSON.parse(options.body);
      for (const id of batch) Object.assign(rows.get(id), changes);
      return new Response(null, { status: 204 });
    }
    assert.equal(options.method, "DELETE");
    for (const [id, row] of rows) {
      if (batch.has(id)) continue;
      for (const side of ["a", "b"]) {
        const feeder = row[side + "_from_match_id"];
        assert.equal(feeder == null, row[side + "_from_outcome"] == null);
        assert.ok(!batch.has(feeder), `surviving match ${id} still references feeder ${feeder}`);
      }
    }
    for (const id of batch) rows.delete(id);
    return Response.json([...batch].map((id) => ({ id })));
  } });
  assert.equal(await database.removeIds("results_matches", ids), 151);
  assert.deepEqual([...rows], [[152, { a_from_match_id: 153, a_from_outcome: "winner" }], [153, {}]]);
});

test("masters: feeder links, one-score matches and qualification aliases", () => {
  const document = build("masters");
  assert.deepEqual(stage(document, "qualifiers").rules, { score_required: "either", tie_winner: "b" });
  assert.deepEqual(match(document, "qualifiers", 3).a, { from: { stage_key: "qualifiers", match_key: "1" }, outcome: "winner" });
  assert.deepEqual(match(document, "bracket", 1).a, { entrant: "ada example" });
  assert.deepEqual([match(document, "bracket", 3).score_a, match(document, "bracket", 3).score_b], [3, null]);
  assert.equal(document.matchGames.filter((game) => game.kind === "sudden_death").length, 2);
  assert.equal(entrant(document, "ben sample").discord_user_id, "900000000000000102");
  assert.equal(entrant(document, "ben sample").details.qualification, "League Winner");
});

test("championship: seeds, a forfeit and the third-place match fed by losers", () => {
  const document = build("championship");
  const forfeited = match(document, "bracket", 2);
  assert.deepEqual([forfeited.outcome, forfeited.forfeit_side, forfeited.score_a_text, forfeited.score_b_text], ["forfeit", "a", "F", "W"]);
  assert.deepEqual(match(document, "bracket", 4).a, { from: { stage_key: "bracket", match_key: "1" }, outcome: "loser" });
  assert.equal(entry(document, "bracket", "entrant:seed three").seed, 3);
  assert.equal(document.matchGames.find((game) => game.match_key === "3" && game.game_number === 1).score_a_text, "-");
});

test("noptational: rounds grouped by level, over-par text, typed notes and a second spelling", () => {
  const document = build("noptational");
  assert.equal(document.stageRounds.length, 9);
  assert.deepEqual(document.stageRounds.filter((round) => round.round_group === "level-3").map((round) => round.round_key), ["l3-r1", "l3-r2", "l3-r3"]);
  assert.equal(document.strokeRounds.find((round) => round.entrant === "nia sample nia_s" && round.round_key === "l3-r3").score, 1);
  assert.equal(document.entrants.length, 3, "the differently spelled totals row is the same player");
  assert.deepEqual(entrant(document, "omar test omar99").details.aliases, ["Omar T.\nomar99"]);
  assert.deepEqual(entry(document, "rounds", "entrant:omar test omar99").details.level_notes, { "level-3": "DQ" });
  assert.equal(document.expectations.filter((row) => row.cell.startsWith("F")).length, 3);
  const corrections = document.expectations.filter((row) => row.sheet_offset !== undefined);
  assert.deepEqual(corrections.map(({ cell, sheet_offset }) => [cell, sheet_offset]), [
    ["F2", 4], ["B3", 19], ["F3", 19],
  ]);
});

test("worldopen: pairings come out of the draw as links to earlier matches", () => {
  const document = build("worldopen");
  assert.equal(document.matches.length, 8 + 4 + 4 + 2 + 1);
  // Draw 12 and 3 open round 1; the second round's first match takes the
  // winners the draw numbers 8 and 1 point at.
  assert.deepEqual(match(document, "bracket", "r1-1").a, { entrant: "open player 12" });
  assert.deepEqual(match(document, "bracket", "r1-1").b, { entrant: "open player 03" });
  assert.deepEqual(match(document, "bracket", "r1-8").b, { bye: true });
  assert.deepEqual(match(document, "bracket", "r2-1").a, { from: { stage_key: "bracket", match_key: "r1-8" }, outcome: "winner" });
  assert.deepEqual(match(document, "bracket", "r2-1").b, { from: { stage_key: "bracket", match_key: "r1-1" }, outcome: "winner" });
  // Round of 32: a player typed straight into the field, and a round-2 winner.
  assert.deepEqual(match(document, "bracket", "r32-1").a, { from: { stage_key: "bracket", match_key: "r2-1" }, outcome: "winner" });
  assert.deepEqual(match(document, "bracket", "r32-1").b, { entrant: "invited two" });
  assert.deepEqual(entry(document, "bracket", "entrant:invited two").details, { enters_at:"R32", field_order:2 });
  assert.deepEqual(stage(document, "bracket").rules.draw_released, { R1:false, R2:false });
  assert.deepEqual(match(document, "bracket", "qf-1").a, { from: { stage_key: "bracket", match_key: "r16-1" }, outcome: "winner" });
  assert.deepEqual(stage(document, "bracket").rules.first_to, { R32: 3, R16: 3, QF: 4 });
  assert.equal(entrant(document, "invited two").discord_user_id, "900000000000000302");
  assert.equal(entrant(document, "not entered"), undefined);
  assert.equal(entrant(document, "open player 01").details.signup.time_zone, "UTC");
});

test("worldopen: pending pairings keep both feeder links before the winners are known", () => {
  const workbook = workbookFromObject({
    "2026 Results": {
      C2: "First", E2: "Second", C3: "Third", E3: "Fourth",
      H2: { f: 'IF(D2="","",C2)', v: "" }, H3: { f: 'IF(D3="","",C3)', v: "" },
      J2: { f: "H2", v: "" }, L2: { f: "H3", v: "" }, O2: { f: 'IF(K2="","",J2)', v: "" },
    },
  });
  const document = adapterFor("worldopen").build(workbook);
  const pending = match(document, "bracket", "r2-1");
  assert.ok(pending, "the round-two pairing exists before its feeders finish");
  assert.deepEqual(pending.a, { from: { stage_key: "bracket", match_key: "r1-1" }, outcome: "winner" });
  assert.deepEqual(pending.b, { from: { stage_key: "bracket", match_key: "r1-2" }, outcome: "winner" });
  assert.deepEqual(document.expectations.map(({ cell }) => cell).sort(), ["H2", "H3", "J2", "L2", "O2"]);
});

test("lightningcup: sign-up answers, the rating scale, a typed winner and sets", () => {
  const document = build("lightningcup");
  assert.deepEqual(document.editions[0].settings, {
    global_rating_scale: { "E- through A20": 0, A21: 1, S1: 11, "∞0": 20 }, bracket_locked: true,
  });
  assert.equal(entrant(document, "milo fixture").details.signup.peak_rank, "S1");
  const forfeited = match(document, "bracket", 2);
  assert.deepEqual([forfeited.outcome, forfeited.forfeit_side, forfeited.winner_override, forfeited.notes], ["forfeit", "b", "a", "Forfeit"]);
  assert.deepEqual(match(document, "bracket", 3).b, { from: { stage_key: "bracket", match_key: "2" }, outcome: "winner" });
  assert.equal(document.matchGames.filter((game) => game.kind === "set" && game.match_key === "1").length, 2);
  assert.deepEqual([entry(document, "bracket", "entrant:otis fixture").seed, entry(document, "bracket", "entrant:otis fixture").group_key], [4, "1"]);
});

test("worldcup: typed group tables, walkovers, byes and the ranked archive", () => {
  const document = build("worldcup");
  assert.equal(document.teams.length, 4);
  assert.equal(entrant(document, "al two").team_key, "alpha");
  const alpha = entry(document, "groups", "team:alpha");
  assert.deepEqual([alpha.group_key, alpha.slot, alpha.typed_points, alpha.typed_diff, alpha.typed_record], ["A", 1, 6, -10, "3-0-0"]);
  assert.equal(entry(document, "groups", "team:charlie").typed_diff, 3);
  assert.equal(stage(document, "groups").rules.record_format, "W-L-S");
  const forfeit = match(document, "groups", "a-md1-2");
  assert.deepEqual([forfeit.outcome, forfeit.forfeit_side], ["forfeit", "b"]);
  const walkover = match(document, "groups", "a-md2-2");
  assert.deepEqual([walkover.b, walkover.outcome, walkover.score_a_text], [{ bye: true }, "normal", "W"]);
  assert.deepEqual(match(document, "finals", 3).a, { team: "alpha" });
  assert.equal(document.archivedRankings.length, 3);
  assert.deepEqual(document.archivedRankings[1], {
    competition_key: "ranked", season: 1, position: 2, rank: 2, discord_user_id: null, player_name: "No Id Player", rating: 2314.5,
  });
});

test("superleague: seasons, formula variants, placeholders, playoffs and the qualifier", () => {
  const document = build("superleague");
  assert.deepEqual(document.editions.map((row) => row.edition_key), ["6", "7"]);
  assert.equal(stage(document, "regular", "7").rules.pending_rule, "all_blank");
  assert.equal(stage(document, "regular", "6").rules.pending_rule, "first_blank");
  assert.equal(stage(document, "playoffs", "7").rules.pending_rule, "first_blank");
  assert.equal(stage(document, "regular", "7").rules.diff_cap, -5);
  assert.deepEqual([entry(document, "regular", "entrant:reg four", "7").group_key, entry(document, "regular", "entrant:reg four", "7").slot], ["2", 11]);
  // A round entered on one side only is kept as typed.
  const oneSided = document.matchGames.filter((game) => game.edition_key === "7" && game.match_key === "w2-1-3");
  assert.deepEqual(oneSided.map((game) => [game.score_a, game.score_b]), [[-3, -4], [-3, -4], [0, null]]);
  // A withdrawn player is flagged, and each of their matches is void with no
  // games. The sheet's standings credit the opponents with those matches, so
  // the check expects the database to be lower by exactly what they add.
  assert.equal(entry(document, "regular", "entrant:reg gone", "7").withdrawn, true);
  assert.equal(entry(document, "regular", "entrant:reg four", "7").withdrawn, false);
  for (const matchKey of ["w3-11-13", "w3-13-12"]) {
    assert.equal(match(document, "regular", matchKey, "7").outcome, "void");
    assert.deepEqual(document.matchGames.filter((game) => game.edition_key === "7" && game.match_key === matchKey), []);
  }
  const offsets = document.expectations
    .filter((expectation) => expectation.edition_key === "7" && expectation.source === "standings" && expectation.sheet_offset !== undefined)
    .map((expectation) => [expectation.entrant, expectation.field, expectation.sheet_offset]);
  assert.deepEqual(offsets, [
    ["reg four", "match_wins", 1], ["reg four", "games_won", 2], ["reg four", "diff", -2],
    ["reg five", "match_wins", 1], ["reg five", "games_won", 2], ["reg five", "diff", -2],
  ]);
  assert.equal(document.expectations.some((expectation) => expectation.source === "standings" && expectation.entrant === "reg gone"), false);
  // The playoff row typed "NO CONTEST" is not a withdrawal: it keeps its scores.
  assert.equal(match(document, "playoffs", "p2", "7").outcome, "normal");
  // Range formulas rank a blank above every number; cell formulas read it as 0.
  assert.equal(stage(document, "regular", "7").rules.blank_score, "high");
  assert.equal(stage(document, "regular", "6").rules.blank_score, "zero");
  assert.equal(stage(document, "playoffs", "7").rules.blank_score, "zero");
  // A row only the win-loss formulas reach is a tiebreak of the regular stage.
  const tiebreak = match(document, "regular", "tiebreak-1", "6");
  assert.deepEqual([tiebreak.round_code, tiebreak.week, tiebreak.a.entrant, tiebreak.b.entrant], ["tiebreak", null, "six two", "six one"]);
  assert.equal(document.stages.some((row) => row.edition_key === "6" && row.stage_key === "playoffs"), false);
  const noContest = match(document, "playoffs", "p2", "7");
  assert.deepEqual([noContest.a, noContest.details], [null, { a_seed: 8, a_label: "NO CONTEST", b_seed: 3 }]);
  assert.equal(match(document, "regular", "w2-2-3", "7").week, 2);
  assert.equal(match(document, "promotions", "w1-1-2", "7").group_key, "D2");
  // Qualifier: a bye, a loser dropping to the losers bracket, division places.
  assert.deepEqual(match(document, "qualifier-winners", 1, "7").b, { bye: true });
  assert.deepEqual(match(document, "qualifier-losers", 1, "7").b, { from: { stage_key: "qualifier-winners", match_key: "2" }, outcome: "loser" });
  assert.deepEqual(match(document, "qualifier-losers", 2, "7").a, { from: { stage_key: "qualifier-losers", match_key: "1" }, outcome: "winner" });
  assert.deepEqual(entry(document, "divisions", "place-2", "7").from, { stage_key: "qualifier-winners", match_key: "2", outcome: "loser" });
  assert.equal(entry(document, "divisions", "place-3", "7").details.qualification, "Losers Bracket L1 Winner");
  assert.equal(entrant(document, "quali one", "7").details.signup.gpi, 1600.5);
  assert.equal(entrant(document, "reg one", "7").discord_user_id, "900000000000000601");
  assert.deepEqual(Object.keys(document.editions.find((row) => row.edition_key === "6").settings), ["global_rating_scale"]);
});

test("proleague: teams, solo players, stage rules, championship and All-Stars", () => {
  const document = build("proleague");
  assert.deepEqual(document.editions.map((row) => row.edition_key), ["1", "6", "all-stars-2026"]);
  assert.deepEqual(stage(document, "stage-1", "6").rules, { counting_rounds: 3, blank_unplayed_total: true, group_scoring: "sum" });
  // A real total of 0 is blank in the sheet and counted by the database: the
  // expectation carries the fault so the parity check can prove it.
  const evenTotal = document.expectations.find((row) => row.source === "stroke_player" && row.entrant === "sol even" && row.field === "total");
  assert.equal(evenTotal.expected, null);
  assert.equal(evenTotal.sheet_offset, 0);
  assert.match(evenTotal.sheet_cause, /shows a total of exactly 0 as blank/);
  const evenWeeks = document.expectations.filter((row) => row.source === "stroke_player_group" && row.sheet_offset === 0)
    .map((row) => [row.entrant, row.group, row.expected]);
  assert.deepEqual(evenWeeks, [["bo blue", "w1", null], ["sol even", "w1", null]]);
  // A player with no round has nothing to explain.
  assert.equal(document.expectations.some((row) => row.source === "stroke_player_group" && row.entrant === "sol two" && row.sheet_offset === 0), false);
  assert.equal(entry(document, "stage-1", "entrant:rob red", "6").team, "red team");
  assert.equal(entry(document, "stage-1", "entrant:sol one", "6").team, null);
  assert.equal(entry(document, "stage-1", "team:blue team", "6").slot, 9);
  assert.equal(document.strokeRounds.filter((round) => round.stage_key === "stage-1" && round.entrant === "sol three").length, 2, "a stray space is not a score");
  assert.equal(document.stageRounds.filter((round) => round.stage_key === "stage-1").length, 8);
  assert.deepEqual(stage(document, "championship", "6").rules, { group_scoring: "min", total_scoring: "none", blank_unplayed_team_group: true });
  assert.equal(entry(document, "championship", "team:blue team", "6").seed, 2);
  const captains = document.stageEntries.filter(row => row.edition_key === "6" && row.stage_key === "championship" && row.is_captain);
  assert.deepEqual(captains.map(row => row.entry_key), ["entrant:rae red", "entrant:bea blue"]);
  assert.deepEqual(document.editions.find((row) => row.edition_key === "6").settings.championship, {
    qualified: [{ slot: "1", team: "Red Team" }, { slot: "W", team: "Blue Team" }], champion: "Blue Team",
  });
  assert.deepEqual(stage(document, "all-stars").rules, { counting_rounds: 2, require_counting_rounds: true });
  assert.ok(document.expectations.some((row) => row.source === "stroke_player_list" && row.top_n === 2));
});

test("proleague: listed placeholder scores are left out, and only while the cells still hold them", () => {
  // Bo Blue's week 1 is typed 0 and 0 (cells L11 and M11 of the synthetic stage tab).
  const rounds = (document) => document.strokeRounds
    .filter((round) => round.stage_key === "stage-1" && round.entrant === "bo blue").map((round) => round.round_key);
  const weekOne = (document) => document.expectations
    .find((row) => row.source === "stroke_player_group" && row.entrant === "bo blue" && row.group === "w1");
  const asTyped = build("proleague");
  assert.deepEqual(rounds(asTyped), ["1-1", "1-2", "3-1"]);
  assert.equal(weekOne(asTyped).sheet_offset, 0, "two real rounds of 0 are a week total the sheet hides");

  const listed = [{ tab: "Season 6, Stage 1", cells: ["L11", "M11"], value: 0, reason: "placeholders in a test" }];
  const corrected = adapterFor("proleague").build(syntheticWorkbooks.proleague(), { placeholderScores: listed });
  assert.deepEqual(rounds(corrected), ["3-1"]);
  assert.equal(weekOne(corrected).sheet_offset, undefined, "an unplayed week is blank in the sheet and in the database");
  assert.equal(corrected.warnings.filter((warning) => /placeholders in a test/.test(warning)).length, 2);

  // One of the cells no longer holds the listed value: nothing is left out.
  const moved = [{ ...listed[0], cells: ["L11", "P11"] }];
  const untouched = adapterFor("proleague").build(syntheticWorkbooks.proleague(), { placeholderScores: moved });
  assert.deepEqual(rounds(untouched), ["1-1", "1-2", "3-1"]);
  assert.ok(untouched.warnings.some((warning) => /no longer all 0/.test(warning)));
});

test("the Pro League even-par exception requires numeric zero for both stage and weekly totals", async () => {
  const document = build("proleague");
  document.editions = document.editions.filter((r) => r.edition_key === "6");
  document.expectations = document.expectations.filter((r) => r.tab === "Season 6, Stage 1" && ["D19", "H11"].includes(r.cell));
  assert.equal(document.expectations.length, 2);
  for (const total of [0, -10, null]) {
    const tables = {
      results_editions: [{ competition_key: "proleague", edition_key: "6", id: 1 }],
      results_stages: [{ stage_key: "stage-1", id: 2 }],
      results_entrants: [{ name_key: "sol even", id: 3 }, { name_key: "bo blue", id: 4 }],
      results_stroke_player_totals: [{ stage_id: 2, entrant_id: 3, total }],
      results_stroke_player_group_totals: [{ stage_id: 2, entrant_id: 4, round_group: "w1", group_total: total }],
    };
    const report = await runParity(document, { select: async (name) => tables[name] ?? [], rpc: async () => [] });
    assert.equal(report.differences, 2);
    assert.equal(report.explainedDifferences, total === 0 ? 2 : 0);
  }
});

test("parity values compare the way the sheets show them", () => {
  assert.equal(sameValue("", null), true);
  assert.equal(sameValue(-13, "-13"), true);
  assert.equal(sameValue(" Sample ", "Sample"), true);
  assert.equal(sameValue("Sample_Name", "Sample_name"), false);
  assert.equal(sameValue(0, null), false);
  assert.equal(sameValue("900000000000000401", "900000000000000402"), false);
  assert.equal(sameValue(1600.5, 1600.5000000001), true);
  const report = formatReport({
    adapter: "x", compared: 2, differences: 1, unexplained: 0, warnings: ["w"], skippedTabs: [{ tab: "Help", reason: "not results" }],
    tabs: [{ tab: "T", compared: 2, differences: [{ cell: "A1", field: "bracket.winner_name", expected: "Ann", actual: null }], uncovered: [{ reason: "label", count: 1, first: "G2", last: "G2" }] }],
  });
  assert.match(report, /T: 2 derived cell\(s\) compared, 1 difference\(s\)/);
  assert.match(report, /A1 \[bracket\.winner_name\] sheet="Ann" database=\(blank\)/);
  assert.match(report, /Help: not imported — not results/);
});

test("a difference the sheet itself explains is listed with its cause", () => {
  const report = formatReport({
    adapter: "x", compared: 3, differences: 2, explainedDifferences: 1, unexplained: 0, warnings: [], skippedTabs: [],
    tabs: [{
      tab: "T", compared: 3, explained: 1, uncovered: [], unexplained: 0,
      differences: [
        { cell: "F2", field: "stroke_player.total", expected: -46, actual: -43, cause: "the sheet's SUM skips D2" },
        { cell: "F3", field: "stroke_player.total", expected: -10, actual: -11 },
      ],
    }],
  });
  assert.match(report, /T: 3 derived cell\(s\) compared, 2 difference\(s\), 1 with a stated cause/);
  assert.match(report, /F2 \[stroke_player\.total\] sheet=-46 database=-43 — cause: the sheet's SUM skips D2/);
  assert.match(report, /F3 \[stroke_player\.total\] sheet=-10 database=-11$/m);
  assert.match(report, /Total: 3 compared, 2 difference\(s\) \(1 with a stated cause\)/);
});

test("the database client only talks to the local stack", () => {
  assert.throws(() => createDatabase({ url: "https://example.supabase.co", key: "x" }), /only runs against the local stack/);
  assert.doesNotThrow(() => createDatabase({ url: "http://127.0.0.1:54521", key: "x" }));
});
