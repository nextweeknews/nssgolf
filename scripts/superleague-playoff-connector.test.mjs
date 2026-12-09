import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getDivisionRankHighlight, applyRowHighlights, hasDivisionMovement, superLeagueLegendHtml } from "../superleague/standings.mjs";

const pagePath = new URL("../superleague/index.html", import.meta.url);

test("playoff connector stays hidden until its matchup anchors are positioned", async () => {
  // The bracket's styles and its connector placement are shared by the Super League page and the homepage.
  const source = await readFile(new URL("../superleague/playoffs.css", import.meta.url), "utf8");
  const layoutSource = await readFile(new URL("../superleague/playoffs.mjs", import.meta.url), "utf8");

  assert.match(source, /\.playoff-connector\{[\s\S]*?visibility:hidden;/);
  assert.match(source, /\.playoff-connector\.is-positioned\{ visibility:visible; \}/);
  assert.ok(layoutSource.indexOf('classList.remove("is-positioned")') < layoutSource.indexOf("getBoundingClientRect()"));
  assert.ok(layoutSource.indexOf('classList.add("is-positioned")') > layoutSource.indexOf('setProperty("--champ-center"'));
});

test("Season 7 standings highlights match the 10-player movement rules", async () => {
  const getHighlight = (division, position) => getDivisionRankHighlight(division, position, 7);

  assert.deepEqual(
    Array.from({ length: 10 }, (_, index) => getHighlight("Division 1", index + 1)),
    ["row-highlight-gold", "row-highlight-gold", "row-highlight-gold", "row-highlight-gold", "", "", "", "row-highlight-orange", "row-highlight-red", "row-highlight-red"],
  );
  assert.deepEqual(
    Array.from({ length: 10 }, (_, index) => getHighlight("Division 2", index + 1)),
    ["row-highlight-green", "row-highlight-green", "row-highlight-blue", "", "", "", "", "row-highlight-orange", "row-highlight-red", "row-highlight-red"],
  );
  assert.deepEqual(
    Array.from({ length: 10 }, (_, index) => getHighlight("Division 3", index + 1)),
    ["row-highlight-green", "row-highlight-green", "row-highlight-blue", "", "", "", "row-highlight-red", "row-highlight-red", "row-highlight-red", "row-highlight-red"],
  );
});

test("published season preserves sparse playoff slots, void matches and qualifier placements", async () => {
  const { superLeagueSeasonView } = await import("../superleague/published-results.mjs");
  const player = { id: "a", display_name: "Player A", seed: 3, has_qualifier_signup: true, discord_user_id: "123" };
  const stage = key => ({ id: key, stage_key: key });
  const data = {
    edition: { edition_key: "7" },
    stages: ["regular", "playoffs", "divisions", "qualifier-winners"].map(stage),
    entrants: [player],
    stage_entries: [
      { stage_id: "regular", entrant_id: "a", slot: 2 },
      { stage_id: "qualifier-winners", entrant_id: "a", display_name: "Player A (qualifier)" },
      { id: "place", stage_id: "divisions", from_match_id: "w1", group_key: "1", slot: 1, details: { qualification: "Final winner" } },
    ],
    matches: [
      { id: "withdrawal", stage_id: "regular", sort_order: 2, week: 1, group_key: "2", a_entrant_id: "a" },
      { id: "tiebreak", stage_id: "regular", sort_order: 86, round_code: "tiebreak" },
      { id: "promotion", stage_id: "playoffs", sort_order: 142, match_number: 3, details: { a_seed: 8, a_label: "NO CONTEST" } },
      { id: "w1", stage_id: "qualifier-winners", sort_order: 1, round_code: "Final" },
    ],
    match_games: [{ match_id: "promotion", game_number: 1, score_a: 0, score_b: -1 }],
    match_game_results: [{ match_id: "withdrawal", is_void: true }],
    round_robin_standings: [{ stage_id: "regular", stage_entry_id: "entry", entrant_id: "a", group_key: "2", slot: 2,
      withdrawn: true, match_wins: 0, match_losses: 0, games_won: 0, games_lost: 0, diff: 0 }],
    bracket_state: [{ match_id: "w1", stage_id: "qualifier-winners", a_entrant_id: "a", b_is_bye: true, display_number: null }],
    stage_placements: [{ stage_entry_id: "place", entrant_id: "a" }],
    entrant_seed_points: [],
  };
  const view = superLeagueSeasonView(data);
  assert.deepEqual(view.divisions[1], [["Player A", 0, 0, 0, 0, 0, true]]);
  assert.equal(view.schedule.length, 1);
  assert.equal(view.schedule[0][4], "");
  assert.equal(view.schedule[0][20], true);
  assert.deepEqual(view.playoffs[2], []);
  assert.deepEqual(view.playoffs[4].slice(2, 5), [8, "NO CONTEST", 0]);
  assert.deepEqual(view.winnerBracket, [["BYE", "Final", 3, "Player A (qualifier)", "", "", "BYE", ""]]);
  assert.deepEqual(view.seeds, [[3, "Player A"]]);
  assert.deepEqual(view.placements, [["1", "Player A (qualifier)", "Final winner"]]);
  assert.deepEqual(view.identities, [["123", "Player A"], ["123", "Player A (qualifier)"]]);
});

test("tied standings remain neutral across different movement outcomes", () => {
  const rows = [{rank:"1"},{rank:"2"},{rank:"T3"},{rank:"T3"}];
  applyRowHighlights(rows, "Division 2", 7);
  assert.deepEqual(rows.map(row => row.highlightClass), ["row-highlight-green","row-highlight-green","",""]);
  assert.equal(getDivisionRankHighlight("Division 1", 7, 6), "row-highlight-orange");
  assert.equal(getDivisionRankHighlight("Division 1", 7, 7), "");
});

test("Season 3 standings mark only the Division 1 playoff places", () => {
  assert.equal(hasDivisionMovement(3), false);
  assert.equal(hasDivisionMovement(4), true);
  assert.deepEqual([1, 4, 5, 7, 8].map(position => getDivisionRankHighlight("Division 1", position, 3)),
    ["row-highlight-gold", "row-highlight-gold", "", "", ""]);
  assert.deepEqual([1, 3, 7, 8].map(position => getDivisionRankHighlight("Division 2", position, 3)), ["", "", "", ""]);
  assert.equal(getDivisionRankHighlight("Division 3", 8, 4), "row-highlight-red");
  const legend = superLeagueLegendHtml({ showMovement: false });
  assert.match(legend, /D1 Playoffs/);
  assert.doesNotMatch(legend, /Moves up division/);
});
