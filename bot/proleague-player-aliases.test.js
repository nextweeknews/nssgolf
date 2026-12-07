"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { createFakeSupabase } = require("./fake-supabase.test-helper");
const { collectResultsAliases, periodForStage } = require("./proleague-player-aliases");

// Invented Pro League seasons: names are fixtures, not players.
function aliasFixture() {
  return {
    tables: {
      results_editions: [
        { id: 5, competition_key: "proleague", edition_key: "5", ordinal: 5, status: "published" },
        { id: 6, competition_key: "proleague", edition_key: "6", ordinal: 6, status: "published" },
        { id: 9, competition_key: "proleague", edition_key: "all-stars-2026", ordinal: 2026, status: "published" },
        { id: 50, competition_key: "superleague", edition_key: "5", ordinal: 5, status: "published" },
      ],
      results_stages: [
        { id: 51, edition_id: 5, stage_key: "season", sort_order: 1 },
        { id: 61, edition_id: 6, stage_key: "stage-1", sort_order: 1 },
        { id: 62, edition_id: 6, stage_key: "stage-2", sort_order: 2 },
        { id: 63, edition_id: 6, stage_key: "championship", sort_order: 4 },
        { id: 91, edition_id: 9, stage_key: "all-stars", sort_order: 1 },
      ],
      results_entrants: [
        { id: 501, edition_id: 5, name_key: "alder", display_name: "Alder" },
        { id: 502, edition_id: 5, name_key: "daggers", display_name: "Daggers" },
        { id: 601, edition_id: 6, name_key: "alder", display_name: "Alder" },
        { id: 602, edition_id: 6, name_key: "birch", display_name: "Birch" },
        { id: 603, edition_id: 6, name_key: "cedar", display_name: "Cedar" },
        { id: 901, edition_id: 9, name_key: "elm", display_name: "Elm" },
        { id: 5001, edition_id: 50, name_key: "fir", display_name: "Fir" },
      ],
      results_stage_entries: [
        { id: 1, edition_id: 5, stage_id: 51, entrant_id: 501, display_name: null },
        { id: 2, edition_id: 5, stage_id: 51, entrant_id: 502, display_name: null },
        { id: 3, edition_id: 6, stage_id: 61, entrant_id: 601, display_name: null },
        { id: 4, edition_id: 6, stage_id: 62, entrant_id: 601, display_name: "Alder A." },
        { id: 5, edition_id: 6, stage_id: 63, entrant_id: 601, display_name: "ALDER" },
        { id: 6, edition_id: 6, stage_id: 62, entrant_id: 602, display_name: null },
        { id: 7, edition_id: 9, stage_id: 91, entrant_id: 901, display_name: null },
        { id: 8, edition_id: 6, stage_id: 63, entrant_id: null, team_id: 1, display_name: "Team row" },
      ],
    },
  };
}

test("maps results stages to the alias review periods", () => {
  assert.equal(periodForStage("season"), null);
  assert.equal(periodForStage("stage-2"), 2);
  assert.equal(periodForStage("championship"), "championship");
});

test("collects every Pro League season name from the results tables", async () => {
  const supabase = createFakeSupabase(aliasFixture());
  const aliases = await collectResultsAliases(supabase);
  const view = aliases.map((alias) => ({
    name: alias.name,
    occurrences: alias.occurrences,
    periods: [...alias.periods],
    sources: [...alias.sources].sort(),
  }));

  assert.deepEqual(view, [
    {
      name: "Alder",
      occurrences: 4,
      periods: ["S5", "S6 Stage 1", "S6 Stage 2", "S6 Championship"],
      sources: ["results_entrants"],
    },
    { name: "Alder A.", occurrences: 1, periods: ["S6 Stage 2"], sources: ["results_stage_entries"] },
    { name: "Birch", occurrences: 1, periods: ["S6 Stage 2"], sources: ["results_entrants"] },
    // An entrant with no stage entry still counts for its season.
    { name: "Cedar", occurrences: 1, periods: ["S6"], sources: ["results_entrants"] },
  ]);
  assert.equal(supabase.calls.some((call) => call.action && call.action !== "select"), false);
});

test("ignores names from draft and locked editions", async () => {
  for (const status of ["draft", "locked"]) {
    const fixture = aliasFixture();
    fixture.tables.results_editions.find((edition) => edition.id === 6).status = status;
    const aliases = await collectResultsAliases(createFakeSupabase(fixture));
    assert.deepEqual(aliases.map((alias) => [alias.name, [...alias.periods]]), [["Alder", ["S5"]]]);
  }
});

test("honours a season cap", async () => {
  const aliases = await collectResultsAliases(createFakeSupabase(aliasFixture()), { maxSeason: 5 });
  assert.deepEqual(aliases.map((alias) => [alias.name, [...alias.periods]]), [["Alder", ["S5"]]]);
});
