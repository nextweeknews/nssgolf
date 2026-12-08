"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const sharp = require("sharp");

const { createFakeSupabase } = require("./fake-supabase.test-helper");
const {
  DIVISION_TITLES,
  LEADERBOARD_FILENAMES,
  applyRowHighlights,
  buildDivisionImages,
  buildHeadToHeadByDivision,
  buildLeaderboardImages,
  buildMessagePayload,
  createLeaderboardImageLoader,
  findSuperLeagueDisplayMessageInPages,
  headToHeadRowsFromResults,
  isSuperLeagueDisplayMessage,
  loadSuperLeagueStandings,
  mapRows,
  rankDivisionRows,
  renderTextLayer,
  standingsValuesFromResults,
  topTenRows,
} = require("./super-league-standings");

const divisionValues = [
  ["Aidan", "7", "2", "14", "5", "9"],
  ["Balt", "7", "2", "13", "6", "7"],
  ["Ciberian", "6", "3", "13", "7", "6"],
  ["Dan", "5", "4", "11", "9", "2"],
  ["Eli", "4", "5", "10", "10", "0"],
  ["Fran", "4", "5", "9", "11", "-2"],
  ["Gus", "3", "6", "8", "12", "-4"],
  ["Hana", "2", "7", "6", "14", "-8"],
  ["Ian", "1", "8", "4", "16", "-12"],
  ["Jonas", "0", "9", "2", "18", "-16"],
];

test("limits Sharp memory use for the Fly bot", () => {
  assert.equal(sharp.concurrency(), 1);
  assert.equal(sharp.cache().memory.max, 0);
});

test("reuses unchanged standings images and retries failed changes", async () => {
  let attempts = 0;
  const load = createLeaderboardImageLoader(async () => {
    attempts++;
    if (attempts === 2) throw new Error("render failed");
    return [Buffer.from(String(attempts))];
  });
  const standings = [{ title: "Division 1", rows: [{ player: "Ada", rank: "2" }] }];
  const first = await load(standings, 7);
  assert.strictEqual(await load(structuredClone(standings), 7), first);
  standings[0].rows[0].rank = "1";
  await assert.rejects(load(standings, 7), /render failed/);
  const changed = await load(standings, 7);
  assert.notStrictEqual(changed, first);
  assert.strictEqual(await load(standings, 7), changed);
  assert.notStrictEqual(await load(standings, 8), changed);
  assert.equal(attempts, 4);
});

function completedScheduleRow(division, winner, loser) {
  const row = Array(20).fill("");
  row[1] = division;
  row[3] = winner;
  row[10] = "W";
  row[12] = loser;
  row[19] = "L";
  return row;
}

test("keeps the three-division layout of the website", () => {
  assert.deepEqual(DIVISION_TITLES, ["Division 1", "Division 2", "Division 3"]);
});

// Invented Season 7 results in the database: names are fixtures, not players.
// Division 1 has four active players and one who withdrew (decision 7).
function standingsFixture({ status = "published" } = {}) {
  const entrants = ["Alder", "Birch", "Cedar", "Dogwood", "Elm", "Fir", "Gum"]
    .map((name, index) => ({ id: index + 1, edition_id: 70, name_key: name.toLowerCase(), display_name: name }));
  const standing = (entrantId, groupKey, slot, record, withdrawn = false) => ({
    stage_entry_id: 100 + entrantId, stage_id: 701, entrant_id: entrantId, group_key: groupKey, slot, withdrawn,
    match_wins: record[0], match_losses: record[1], games_won: record[2], games_lost: record[3], diff: record[4],
  });
  const result = (matchId, a, b, values) => ({
    match_id: matchId, edition_id: 70, stage_id: 701, sort_order: matchId, round_code: null, group_key: "1", week: 1,
    a_entrant_id: a, b_entrant_id: b, is_pending: false, is_void: false, games_won_a: null, games_won_b: null,
    result_a: null, result_b: null, ...values,
  });
  return {
    tables: {
      results_editions: [{ id: 70, competition_key: "superleague", edition_key: "7", label: "Season 7", ordinal: 7, status }],
      results_stages: [
        { id: 701, edition_id: 70, stage_key: "regular", label: "Season", format: "round_robin", sort_order: 1, rules: {} },
        { id: 702, edition_id: 70, stage_key: "playoffs", label: "Playoffs", format: "bracket", sort_order: 2, rules: {} },
      ],
      results_entrants: entrants,
      results_stage_entries: [
        { id: 102, edition_id: 70, stage_id: 701, entrant_id: 2, display_name: "Birch B.", withdrawn: false },
        { id: 105, edition_id: 70, stage_id: 701, entrant_id: 5, display_name: null, withdrawn: true },
      ],
      results_round_robin_standings: [
        standing(1, "1", 1, [2, 1, 4, 3, -2]),
        standing(2, "1", 2, [2, 1, 5, 2, -6]),
        standing(3, "1", 3, [1, 1, 2, 2, 0]),
        standing(4, "1", 4, [0, 2, 1, 4, 8]),
        standing(5, "1", 5, [0, 0, 0, 0, 0], true),
        standing(6, "2", 1, [1, 0, 2, 0, -4]),
        standing(7, "2", 2, [0, 1, 0, 2, 4]),
      ],
      results_match_game_results: [
        // Alder beat Birch head to head, so Alder ranks first on equal records.
        result(1, 1, 2, { games_won_a: 2, games_won_b: 1, result_a: "W", result_b: "L" }),
        result(2, 2, 4, { games_won_a: 2, games_won_b: 0, result_a: "W", result_b: "L" }),
        // Void: a match of the withdrawn player counts for nothing.
        result(3, 5, 1, { is_void: true }),
        // Pending: not played yet.
        result(4, 3, 4, { is_pending: true }),
      ],
    },
  };
}

test("reads Super League standings from the results database", async () => {
  const supabase = createFakeSupabase(standingsFixture());
  const divisions = await loadSuperLeagueStandings(7, { supabase });

  assert.deepEqual(divisions.map((division) => division.title), DIVISION_TITLES);
  assert.deepEqual(
    divisions[0].rows.map((row) => [row.rank, row.player, row.matches, row.games, row.diffText]),
    [
      ["1", "Alder", "2-1", "4-3", "-2"],
      ["2", "Birch B.", "2-1", "5-2", "-6"],
      ["3", "Cedar", "1-1", "2-2", "0"],
      ["4", "Dogwood", "0-2", "1-4", "+8"],
      ["WD", "Elm", "0-0", "0-0", "0"],
    ]
  );
  assert.equal(divisions[0].rows[4].highlightClass, "");
  assert.deepEqual(divisions[1].rows.map((row) => row.player), ["Fir", "Gum"]);
  assert.deepEqual(divisions[2].rows, []);
  assert.equal(supabase.calls.some((call) => call.action && call.action !== "select"), false);
});

test("leaves void and pending matches out of head-to-head", () => {
  const { tables } = standingsFixture();
  const names = new Map(tables.results_entrants.map((entrant) => [entrant.id, entrant.display_name]));
  const rows = headToHeadRowsFromResults(tables.results_match_game_results, (stageId, id) => names.get(id));
  assert.deepEqual(rows.map((row) => [row[3], row[10], row[12], row[19]]), [
    ["Alder", "W", "Birch", "L"],
    ["Birch", "W", "Dogwood", "L"],
  ]);
  assert.deepEqual(
    standingsValuesFromResults(tables.results_round_robin_standings.slice(3, 5), (stageId, id) => names.get(id)),
    [["Dogwood", 0, 2, 1, 4, 8, false], ["Elm", 0, 0, 0, 0, 0, true]]
  );
});

test("refuses a draft season and a missing client", async () => {
  await assert.rejects(
    loadSuperLeagueStandings(7, { supabase: createFakeSupabase(standingsFixture({ status: "draft" })) }),
    /superleague 7 is draft/
  );
  await assert.rejects(
    loadSuperLeagueStandings(8, { supabase: createFakeSupabase(standingsFixture()) }),
    /superleague 8 is not in the results database/
  );
  await assert.rejects(loadSuperLeagueStandings(7), /service-role Supabase client/);
});

test("matches website ranking, score formatting, and head-to-head ordering", () => {
  const headToHead = buildHeadToHeadByDivision([
    completedScheduleRow("Division 1", "Balt", "Aidan"),
  ]);
  const rows = rankDivisionRows(mapRows(divisionValues), "Division 1", headToHead, 7);

  assert.deepEqual(rows.slice(0, 2).map((row) => row.player), ["Balt", "Aidan"]);
  assert.deepEqual(rows.slice(0, 2).map((row) => row.rank), ["1", "2"]);
  assert.equal(rows[0].matches, "7-2");
  assert.equal(rows[0].games, "13-6");
  assert.equal(rows[0].diffText, "+7");
});

test("preserves everyone tied at the top-10 cutoff", () => {
  assert.deepEqual(
    topTenRows([
      { rank: "9", player: "Ciberian" },
      { rank: "T10", player: "Ap13" },
      { rank: "T10", player: "Anderson" },
      { rank: "12", player: "Tim/TJS" },
    ]).map((row) => row.player),
    ["Ciberian", "Ap13", "Anderson"]
  );
});

test("matches the website's Season 7 movement colors", () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ rank: String(index + 1) }));
  assert.deepEqual(
    applyRowHighlights(structuredClone(rows), "Division 1", 7).map((row) => row.highlightClass),
    ["row-highlight-gold", "row-highlight-gold", "row-highlight-gold", "row-highlight-gold", "", "", "", "row-highlight-orange", "row-highlight-red", "row-highlight-red"]
  );
  assert.deepEqual(
    applyRowHighlights(structuredClone(rows), "Division 3", 7).map((row) => row.highlightClass),
    ["row-highlight-green", "row-highlight-green", "row-highlight-blue", "", "", "", "row-highlight-red", "row-highlight-red", "row-highlight-red", "row-highlight-red"]
  );
});

test("renders bundled Inter without missing-glyph boxes or undersized Linux text", async () => {
  const layer = (text) => renderTextLayer({
    text,
    x: 0,
    y: 0,
    size: 30,
    weight: 850,
    color: "#fff5ff",
    anchor: "left",
    letterSpacing: 0,
  });
  const [narrow, wide] = await Promise.all([layer("IIII"), layer("WWWW")]);
  const [narrowMetadata, wideMetadata] = await Promise.all([
    sharp(narrow.input).metadata(),
    sharp(wide.input).metadata(),
  ]);

  assert.ok(narrowMetadata.height >= 40);
  assert.ok(wideMetadata.width > narrowMetadata.width * 2);
});

test("identifies only the persistent bot-authored Super League display", () => {
  const message = {
    author: { id: "bot-1" },
    webhookId: null,
    attachments: new Map(LEADERBOARD_FILENAMES.map((name, index) => [index, { name }])),
  };

  assert.equal(isSuperLeagueDisplayMessage(message, "bot-1"), true);
  assert.equal(isSuperLeagueDisplayMessage({ ...message, webhookId: "interaction" }, "bot-1"), false);
  assert.equal(isSuperLeagueDisplayMessage({ ...message, author: { id: "bot-2" } }, "bot-1"), false);
  assert.equal(
    isSuperLeagueDisplayMessage({ ...message, attachments: new Map([[0, { name: "division-1.png" }]]) }, "bot-1"),
    false
  );
  assert.equal(
    isSuperLeagueDisplayMessage({
      ...message,
      attachments: new Map(),
      flags: { bitfield: 1n << 15n },
    }, "bot-1"),
    true
  );
});

test("finds a persistent Super League display beyond the newest 100 messages", async () => {
  const newerMessages = new Map(
    Array.from({ length: 100 }, (_, index) => [`new-${index}`, { id: `new-${index}` }])
  );
  const display = {
    id: "display",
    author: { id: "bot-1" },
    webhookId: null,
    attachments: new Map(LEADERBOARD_FILENAMES.map((name, index) => [index, { name }])),
  };
  const pages = [newerMessages, new Map([[display.id, display]])];
  const beforeValues = [];

  const result = await findSuperLeagueDisplayMessageInPages((before) => {
    beforeValues.push(before);
    return pages.shift();
  }, "bot-1");

  assert.equal(result, display);
  assert.deepEqual(beforeValues, [undefined, "new-99"]);
});

test("renders five separate transparent Discord images and ordered components", async () => {
  const rows = applyRowHighlights(
    rankDivisionRows(mapRows(divisionValues), "Division 1", new Map(), 7),
    "Division 1",
    7
  );
  const divisions = [1, 2, 3].map((division) => ({
    title: `Division ${division}`,
    rows: rows.map((row) => ({ ...row })),
  }));
  const divisionImages = await buildDivisionImages(divisions);
  const divisionMetadata = await Promise.all(divisionImages.map((image) => sharp(image).metadata()));

  assert.equal(divisionImages.length, 3);
  assert.deepEqual(divisionMetadata.map(({ format, width, height, hasAlpha }) => ({ format, width, height, hasAlpha })), [
    { format: "png", width: 3200, height: 1940, hasAlpha: true },
    { format: "png", width: 3200, height: 1940, hasAlpha: true },
    { format: "png", width: 3200, height: 1940, hasAlpha: true },
  ]);
  for (const image of divisionImages) {
    const titleStats = await sharp(image)
      .extract({ left: 96, top: 20, width: 700, height: 120 })
      .stats();
    assert.ok(titleStats.channels[3].mean > 5);
    for (let rowIndex = 0; rowIndex < 10; rowIndex += 1) {
      const rowCenter = (150 + rowIndex * 78 + 35) * 2;
      const rowPixel = await sharp(image)
        .extract({ left: 100, top: rowCenter, width: 1, height: 1 })
        .raw()
        .toBuffer();
      assert.equal(rowPixel[3], 255);
      const rightRowPixel = await sharp(image)
        .extract({ left: 3100, top: rowCenter, width: 1, height: 1 })
        .raw()
        .toBuffer();
      assert.equal(rightRowPixel[3], 255);
      const rankTextStats = await sharp(image)
        .extract({ left: 160, top: rowCenter - 30, width: 100, height: 60 })
        .stats();
      assert.ok(rankTextStats.channels[0].stdev > 10);
    }
  }

  const images = await buildLeaderboardImages(divisions, 7);
  const metadata = await Promise.all(images.map((image) => sharp(image).metadata()));
  assert.equal(images.length, 5);
  assert.deepEqual(LEADERBOARD_FILENAMES, [
    "super-league-header.png",
    "division-1.png",
    "division-2.png",
    "division-3.png",
    "super-league-legend.png",
  ]);
  assert.deepEqual(metadata.map(({ format, width, height, hasAlpha }) => ({ format, width, height, hasAlpha })), [
    { format: "png", width: 2400, height: 840, hasAlpha: true },
    { format: "png", width: 3200, height: 1940, hasAlpha: true },
    { format: "png", width: 3200, height: 1940, hasAlpha: true },
    { format: "png", width: 3200, height: 1940, hasAlpha: true },
    { format: "png", width: 2400, height: 704, hasAlpha: true },
  ]);
  for (const image of images) {
    const stats = await sharp(image).stats();
    assert.equal(stats.channels[3].min, 0);
    assert.equal(stats.channels[3].max, 255);
    const corner = await sharp(image)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer();
    assert.equal(corner[3], 0);
  }

  const payload = buildMessagePayload(7, new Date("2026-10-05T00:00:00Z"));
  const components = payload.components[0].components;
  assert.equal(payload.flags, 32768);
  assert.equal(payload.components[0].accent_color, 0xba61df);
  assert.deepEqual(
    components.slice(0, 5).map((component) => component.items[0].media.url),
    LEADERBOARD_FILENAMES.map((filename) => `attachment://${filename}`)
  );
  assert.equal(components[5].components[0].url, "https://nssgolf.com/superleague");
  assert.equal(components[6].content, "Updated <t:1791158400:R>");
});
