import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEFAULT_HOMEPAGE_SECTIONS,
  HOMEPAGE_SECTIONS,
  inactiveHomepageSections,
  moveHomepageSection,
  normalizeHomepageSections,
} from "../homepage-sections.mjs";
import { tournamentEditionFromSearch, tournamentEditionUrl } from "../tournament-edition-url.mjs";
import { bracketRounds, groupStandings, tournamentSummaryHtml } from "../home-sections.mjs";
import { noptationalLeaders } from "../noptational-results.mjs";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("Full results URLs round-trip the displayed edition for every tournament", () => {
  for (const section of HOMEPAGE_SECTIONS.filter(section => section.kind === "tournament")) {
    for (const edition of ["2027", "2027-winter"]) {
      const url = new URL(tournamentEditionUrl(section.publicPath, edition), "https://example.org");
      assert.equal(url.pathname, section.publicPath);
      assert.equal(tournamentEditionFromSearch(url.search), edition);
    }
  }
  assert.equal(tournamentEditionFromSearch("?round=2"), "2026");
});

test("the section catalogue matches the database's list of sections", () => {
  const migration = read("supabase/migrations/20261209014709_add_homepage_configuration.sql");
  for (const section of HOMEPAGE_SECTIONS) assert.match(migration, new RegExp(`'${section.key}'`), section.key);
  assert.deepEqual(DEFAULT_HOMEPAGE_SECTIONS, ["ranked", "proleague", "superleague"]);
  assert.deepEqual(HOMEPAGE_SECTIONS.filter(section => section.required).map(section => section.key), ["ranked", "proleague"]);
});

test("a saved list keeps known sections once each and always shows both required leagues", () => {
  assert.deepEqual(normalizeHomepageSections(null), ["ranked", "proleague", "superleague"]);
  assert.deepEqual(normalizeHomepageSections(["worldcup", "ranked", "gpi", "worldcup", "proleague"]), ["worldcup", "ranked", "proleague"]);
  assert.deepEqual(normalizeHomepageSections(["masters"]), ["ranked", "proleague", "masters"]);
  assert.deepEqual(inactiveHomepageSections(["ranked", "proleague", "masters"]),
    ["superleague", "worldopen", "lightningcup", "noptational", "championship", "worldcup"]);
});

test("moving a section reorders, shows and hides it, but never hides a required league", () => {
  const shown = ["ranked", "proleague", "superleague"];
  assert.deepEqual(moveHomepageSection(shown, "worldcup", 1), ["ranked", "worldcup", "proleague", "superleague"]);
  assert.deepEqual(moveHomepageSection(shown, "superleague", 0), ["superleague", "ranked", "proleague"]);
  // Dropping below its own place counts the gap it leaves.
  assert.deepEqual(moveHomepageSection(shown, "ranked", 2), ["proleague", "ranked", "superleague"]);
  assert.deepEqual(moveHomepageSection(shown, "ranked", 3), ["proleague", "superleague", "ranked"]);
  assert.deepEqual(moveHomepageSection(shown, "superleague", null), ["ranked", "proleague"]);
  assert.deepEqual(moveHomepageSection(shown, "proleague", null), shown);
  assert.deepEqual(moveHomepageSection(shown, "gpi", 0), shown);
});

const bracketData = {
  stages: [{ id: "s", stage_key: "bracket", format: "bracket" }],
  entrants: [{ id: "e1", display_name: "Ace" }, { id: "e2", display_name: "Birdie" }, { id: "e3", display_name: "Eagle" }, { id: "e4", display_name: "<Par>" }],
  stage_entries: [],
  matches: [
    { id: "m1", stage_id: "s", round_code: "SF", sort_order: 1, score_a: 3, score_b: 1 },
    { id: "m2", stage_id: "s", round_code: "SF", sort_order: 2, score_a: 0, score_b: 3 },
    { id: "m3", stage_id: "s", round_code: "F", sort_order: 3, score_a: 2, score_b: 3 },
    { id: "m4", stage_id: "s", round_code: "3rd", sort_order: 4, score_a: 3, score_b: 0 },
  ],
  bracket_state: [
    { match_id: "m1", a_entrant_id: "e1", b_entrant_id: "e2", winner_side: "a" },
    { match_id: "m2", a_entrant_id: "e3", b_entrant_id: "e4", winner_side: "b" },
    { match_id: "m3", a_entrant_id: "e1", b_entrant_id: "e4", winner_side: "b" },
    { match_id: "m4", a_entrant_id: "e2", b_entrant_id: "e3", winner_side: "a" },
  ],
};

test("a bracket summary shows its rounds, crowns the champion and escapes names", () => {
  const rounds = bracketRounds(bracketData);
  assert.deepEqual(rounds.map(round => round.title), ["Semi-finals", "Final", "3rd"]);
  assert.deepEqual(rounds[1].matches[0].bottom, { name: "<Par>", score: "3", won: true });
  const html = tournamentSummaryHtml(bracketData, "Test");
  assert.match(html, /tournament-champion-name">&lt;Par&gt;</);
  assert.match(html, /--round-count:2/);
  assert.match(html, /match-row winner highlight-gold/);
  assert.match(html, /3rd place/);
  assert.doesNotMatch(html, /<Par>/);
});

test("the World Cup preview follows assigned teams from the Round of 16 to the final", () => {
  const data = {
    stages: [{ id: 1, stage_key: "finals" }],
    teams: [{ id: 1, name: "Japan" }, { id: 2, name: "Ireland" }],
    matches: ["R16", "QF", "SF", "F", "3rd"].map((round, index) => ({
      id: index + 1, stage_id: 1, sort_order: index, round_code: round,
    })),
    bracket_state: [
      { match_id: 1, a_team_id: 1, b_team_id: 2, winner_side: "a" },
      { match_id: 2, b_is_bye: true },
    ],
  };
  const preview = () => tournamentSummaryHtml(data, "World Cup", "worldcup");
  const titles = html => Array.from(html.matchAll(/class="tournament-round" aria-label="([^"]+)"/g), match => match[1]);

  const opening = preview();
  assert.deepEqual(titles(opening), ["Round of 16"]);
  assert.match(opening, /Japan/);
  assert.match(opening, /Ireland/);
  assert.doesNotMatch(opening, /tournament-champion-name|highlight-gold|3rd place/);

  data.bracket_state[1].a_team_id = 1;
  assert.deepEqual(titles(preview()), ["Round of 16", "Quarter-finals"]);
  data.bracket_state.push({ match_id: 3, b_team_id: 1 }, { match_id: 4, a_team_id: 1 });
  assert.deepEqual(titles(preview()), ["Quarter-finals", "Semi-finals", "Final"]);
});

test("the Noptational summary follows its cut rules and a group stage shows its groups", () => {
  // Columns 1-2 Classic (cut -12), 3-4 Resort (-10), 5-7 Specials (-3), 8-9 18 Holes (-22).
  const rows = [
    ["Player", "C1", "C2", "R1", "R2", "S1", "S2", "S3", "H1", "H2"],
    ["Ace\nace_golf", -12, -10, -11, "", -4, "", "", -24, ""],
    ["Birdie", -13, "", -10, "", -3, "", "", -22, -23],
    ["Missed", -11, -10, "", "", "", "", "", "", ""],
    ["<Eagle>", -14, "", "", "", "", "", "", "", ""],
    ["Unplayed", "", "", "", "", "", "", "", "", ""],
  ];
  assert.deepEqual(noptationalLeaders(rows), [
    { rank: 1, name: "Birdie", rounds: 5, total: -71 },
    { rank: 2, name: "Ace", rounds: 5, total: -61 },
    { rank: 3, name: "<Eagle>", rounds: 1, total: -14 },
    { rank: "Cut", name: "Missed", rounds: 2, total: -21 },
  ]);
  assert.equal(noptationalLeaders(rows, 1).length, 1);
  // With everyone cut, a later course's cut comes first, as on the Noptational page.
  const allCut = noptationalLeaders([rows[0], ["Early", -11, "", "", "", "", "", "", "", ""], ["Late", -12, "", -10, "", -3, "", "", -20, ""]]);
  assert.deepEqual(allCut.map(row => `${row.rank} ${row.name}`), ["Cut Late", "Cut Early"]);

  const groups = {
    stages: [{ id: "g", stage_key: "groups", format: "round_robin" }, { id: "f", stage_key: "finals", format: "bracket" }],
    teams: [{ id: "t1", name: "Ireland" }, { id: "t2", name: "Japan" }],
    stage_entries: [
      { stage_id: "g", group_key: "B", team_id: "t2", slot: 1, typed_record: "2-0-0", typed_points: 6 },
      { stage_id: "g", group_key: "A", team_id: "t1", slot: 1, typed_record: "1-1-0", details: { points_text: "3" } },
    ],
    matches: [{ id: "f1", stage_id: "f", round_code: "QF", sort_order: 1 }],
    bracket_state: [{ match_id: "f1" }],
  };
  assert.deepEqual(groupStandings(groups).map(group => group.name), ["Group A", "Group B"]);
  assert.match(tournamentSummaryHtml(groups, "World Cup"), /tournament-groups/);
});

test("the homepage tags its league bands and the admin dashboard holds the homepage layout", () => {
  const index = read("index.html");
  for (const [id, key] of [["ranked-league", "ranked"], ["shotgun-pro-league", "proleague"], ["super-league", "superleague"]]) {
    assert.match(index, new RegExp(`id="${id}" data-homepage-section="${key}"`));
  }
  assert.match(index, /localStorage\.getItem\("nssgolf\.homepageSections\.v1"\)/);
  assert.match(read("homepage-configuration.mjs"), /SAVED_HOMEPAGE_SECTIONS_KEY = "nssgolf\.homepageSections\.v1"/);
  assert.match(index, /<script type="module" src="\/home-sections\.mjs\?v=[0-9a-f]{12}"><\/script>/);
  const admin = read("admin/homepage.js");
  assert.match(admin, /rpc\("update_homepage_configuration", \{\s*p_sections:next,\s*p_super_league_playoffs_visible:nextPlayoffs,\s*p_expected_sections:saved,/);
  assert.match(admin, /forgetSavedHomepageSections\(\)/);
});

test("each homepage section takes the colour token of its public page", () => {
  const theme = read("site-theme.css");
  const tokens = {
    ranked: "--c-ranked", proleague: "--c-pro", superleague: "--c-super", worldopen: "--c-worldopen",
    lightningcup: "--c-lightning", noptational: "--c-noptational", championship: "--c-championship",
    masters: "--c-masters", worldcup: "--c-worldcup",
  };
  for (const section of HOMEPAGE_SECTIONS) {
    const token = tokens[section.key];
    const [, fallback] = section.color.match(new RegExp(`^var\\(${token},(#[0-9a-f]{6})\\)$`)) || [];
    assert.ok(fallback, `${section.key} uses ${token}`);
    assert.match(theme, new RegExp(`${token}:${fallback}[;}]`), `${section.key} fallback matches site-theme.css`);
  }
});

// homepage-configuration.mjs keeps one request per page, so each case imports a fresh copy.
async function loadConfigurationWith(respond, saved = null){
  const requests = [];
  const store = new Map(saved ? [["nssgolf.homepageSections.v1", JSON.stringify(saved)]] : []);
  const previous = { fetch:globalThis.fetch, localStorage:globalThis.localStorage, warn:console.warn };
  globalThis.fetch = async (url) => { requests.push(String(url)); return respond(requests.length); };
  Object.defineProperty(globalThis, "localStorage", { configurable:true, value:{
    getItem:key => store.get(key) ?? null, setItem:(key, value) => store.set(key, value), removeItem:key => store.delete(key),
  } });
  console.warn = () => {};
  try{
    const module = await import(`../homepage-configuration.mjs?case=${Math.random()}`);
    const [first, second] = await Promise.all([module.loadHomepageConfiguration(), module.loadHomepageSections()]);
    return { first, second, requests, saved:JSON.parse(store.get("nssgolf.homepageSections.v1") || "null") };
  }finally{
    globalThis.fetch = previous.fetch;
    Object.defineProperty(globalThis, "localStorage", { configurable:true, value:previous.localStorage });
    console.warn = previous.warn;
  }
}

test("the homepage reads its sections and Super League playoff setting in one shared request", async () => {
  const row = { sections:["ranked", "superleague", "proleague"], super_league_playoffs_visible:false };
  const result = await loadConfigurationWith(() => ({ ok:true, status:200, json:async () => [row] }));
  assert.deepEqual(result.first, { sections:row.sections, superLeaguePlayoffsVisible:false });
  assert.deepEqual(result.second, row.sections);
  assert.equal(result.requests.length, 1);
  assert.match(result.requests[0], /select=sections,super_league_playoffs_visible$/);
  assert.deepEqual(result.saved, result.first);
});

test("the homepage shows the Super League playoffs when the setting is missing or unreadable", async () => {
  // A database from before the setting refuses its column; the sections are read without it.
  const answers = [{ ok:false, status:400 }, { ok:true, status:200, json:async () => [{ sections:["ranked", "proleague"] }] }];
  const before = await loadConfigurationWith(() => answers.shift());
  assert.deepEqual(before.first, { sections:["ranked", "proleague"], superLeaguePlayoffsVisible:true });
  assert.equal(before.requests.length, 2);
  assert.match(before.requests[1], /select=sections$/);

  // Offline, the last saved values are used; a saved copy from before the setting shows the playoffs.
  const offline = () => { throw new Error("offline"); };
  const hidden = await loadConfigurationWith(offline, { sections:["ranked", "proleague", "worldcup"], superLeaguePlayoffsVisible:false });
  assert.deepEqual(hidden.first, { sections:["ranked", "proleague", "worldcup"], superLeaguePlayoffsVisible:false });
  const older = await loadConfigurationWith(offline, { sections:["ranked", "proleague"] });
  assert.equal(older.first.superLeaguePlayoffsVisible, true);
  const none = await loadConfigurationWith(offline);
  assert.deepEqual(none.first, { sections:[...DEFAULT_HOMEPAGE_SECTIONS], superLeaguePlayoffsVisible:true });
});

test("every homepage script shares one copy of the homepage configuration module", () => {
  const imports = ["home-leagues.js", "home-sections.mjs", "admin/homepage.js"]
    .map(path => read(path).match(/from "\.?\/homepage-configuration\.mjs\?v=([0-9a-f]{12})"/)?.[1]);
  assert.ok(imports.every(Boolean), "each script imports a versioned copy");
  assert.equal(new Set(imports).size, 1);
});
