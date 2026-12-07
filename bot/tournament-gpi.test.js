"use strict";

const assert = require("node:assert/strict");
const { replayPlackettLuceGpi } = require("./internal-ranked-core");
const { createFakeSupabase } = require("./fake-supabase.test-helper");
const {
  buildEventMatchCandidates,
  collectTournamentMatches,
  defaultTournamentPlShrinkageMatches,
  eventOrder,
  fetchAndUpsert,
  isQualifierTournamentMatch,
  isReplayableTournamentEvent,
  normalizeAliasKey,
  normalizeDiscordId,
  normalizeWorldChampionshipRound,
  replayStoredTournamentMatches,
  resolveIdentity,
  resultsSourceForEvent,
} = require("./tournament-gpi");

const identityMap = {
  exact: new Map([
    ["Alice", { discordUserId: "100", displayName: "Alice", source: "test" }],
    ["Bob", { discordUserId: "200", displayName: "Bob", source: "test" }],
  ]),
  key: new Map([
    ["alice", { discordUserId: "100", displayName: "Alice", source: "test" }],
    ["bob", { discordUserId: "200", displayName: "Bob", source: "test" }],
  ]),
  ambiguousKeys: new Set(),
};

{
  assert.equal(resolveIdentity(identityMap, "Alice")?.discordUserId, "100");
  assert.equal(resolveIdentity(identityMap, " BOB ")?.discordUserId, "200");
  assert.equal(resolveIdentity(identityMap, "Carol"), null);
}

{
  assert.equal(isReplayableTournamentEvent({ status: "active", name: "World Open" }), true);
  assert.equal(isReplayableTournamentEvent({ status: "historical", name: "World Open" }), true);
  assert.equal(isReplayableTournamentEvent({ status: "planned", name: "World Open" }), false);
  assert.equal(isReplayableTournamentEvent({ status: "active", name: "World Open Qualifiers" }), false);
  assert.equal(isQualifierTournamentMatch({ round_label: "Qualifiers - Round 2" }), true);
  assert.equal(isQualifierTournamentMatch({ event_name: "World Championship", round_label: "Final" }), false);
}

{
  assert.equal(defaultTournamentPlShrinkageMatches, 20);
  assert.equal(normalizeDiscordId("<@!123456789012345678>"), "123456789012345678");
  assert.equal(normalizeDiscordId("123456789012345678"), "123456789012345678");
  assert.equal(normalizeDiscordId("abc123def"), "");
  assert.equal(normalizeDiscordId("Dylan3594"), "");
  assert.equal(normalizeAliasKey(" Alice Smith! "), "alicesmith");
}

{
  const matchRows = [];
  for (let index = 0; index < 10; index += 1) {
    matchRows.push({
      match_hash: `full-confidence-tournament-${index}`,
      season: 1,
      timestamp_ms: 1_000 + index,
      played_at: new Date(1_000 + index).toISOString(),
      raw_match: {
        timestamp: 1_000 + index,
        versus: "1v1",
        team_sizes: [1, 1],
        results: [
          { place: 1, players: [{ player_id: "100", display_name: "Alice" }] },
          { place: 2, players: [{ player_id: "200", display_name: "Bob" }] },
        ],
      },
    });
  }

  const replay = replayPlackettLuceGpi(matchRows, {
    baseRating: 1200,
    priorStrength: 20,
    shrinkageMatches: defaultTournamentPlShrinkageMatches,
    matchWeightMultiplier: 2,
    reliabilityBasis: "weighted_matches",
  });
  const winner = replay.finalRatings.find((row) => row.discord_user_id === "100");

  assert.equal(winner.reliability, 1);
  assert.equal(winner.rating, winner.raw_rating);
}

{
  assert.equal(normalizeWorldChampionshipRound("QF"), "R8");
  assert.equal(normalizeWorldChampionshipRound("SF"), "R4");
  assert.equal(normalizeWorldChampionshipRound("Championship"), "Final");
  assert.deepEqual(resultsSourceForEvent({ key: "super_league_s7" }), {
    competitionKey: "superleague",
    editionKey: "7",
    format: "super_league",
    stageKeys: ["regular", "playoffs"],
    optionalStageKeys: ["playoffs"],
  });
  assert.equal(resultsSourceForEvent({ key: "world_championship_2026" }).competitionKey, "championship");
  assert.equal(resultsSourceForEvent({ key: "unknown_event" }), null);
  for (const event of eventOrder) assert.ok(resultsSourceForEvent(event), event.key);
}

// Invented results: names and Discord IDs here are fixtures, not players.
const ids = {
  alder: "100000000000000001",
  birch: "100000000000000002",
  cedar: "100000000000000003",
  dogwood: "100000000000000004",
  elm: "100000000000000005",
  gum: "100000000000000007",
  hazel: "100000000000000008",
};

function played(matchId, winnerSide, a, b, extra = {}) {
  return { match_id: matchId, status: "played", winner_side: winnerSide, a_entrant_id: a, b_entrant_id: b,
    a_is_bye: false, b_is_bye: false, ...extra };
}

function resultsFixture({ superLeagueStatus = "published" } = {}) {
  const match = (id, edition, stage, key, sortOrder, a, b, extra = {}) => ({
    id, edition_id: edition, stage_id: stage, match_key: key, sort_order: sortOrder, match_number: null,
    round_code: null, group_key: null, week: null, a_entrant_id: a, b_entrant_id: b, a_is_bye: false,
    b_is_bye: false, score_a: null, score_b: null, score_a_text: null, score_b_text: null, outcome: "normal",
    details: {}, ...extra,
  });
  const regular = (id, key, sortOrder, week, a, b, extra = {}) =>
    match(id, 50, 501, key, sortOrder, a, b, { week, group_key: "1", ...extra });
  return {
    tables: {
      player_league_aliases: [
        { league_player_name: "Cedar", discord_user_id: ids.cedar, active: true },
      ],
      results_editions: [
        { id: 50, competition_key: "superleague", edition_key: "5", label: "Season 5", ordinal: 5, status: superLeagueStatus },
        { id: 60, competition_key: "superleague", edition_key: "6", label: "Season 6", ordinal: 6, status: "published" },
        { id: 70, competition_key: "lightningcup", edition_key: "2026", label: "2026", ordinal: 2026, status: "published" },
      ],
      results_stages: [
        { id: 501, edition_id: 50, stage_key: "regular", label: "Season", format: "round_robin", sort_order: 1, rules: {} },
        { id: 502, edition_id: 50, stage_key: "playoffs", label: "Playoffs", format: "bracket", sort_order: 2, rules: {} },
        { id: 503, edition_id: 50, stage_key: "qualifier-winners", label: "Qualifier", format: "bracket", sort_order: 3, rules: {} },
        { id: 701, edition_id: 70, stage_key: "bracket", label: "Bracket", format: "bracket", sort_order: 1, rules: {} },
      ],
      results_entrants: [
        { id: 1, edition_id: 50, name_key: "alder", display_name: "Alder", discord_user_id: ids.alder },
        { id: 2, edition_id: 50, name_key: "birch", display_name: "Birch", discord_user_id: ids.birch },
        { id: 3, edition_id: 50, name_key: "cedar", display_name: "Cedar", discord_user_id: null },
        { id: 4, edition_id: 50, name_key: "elm", display_name: "Elm", discord_user_id: ids.elm },
        { id: 5, edition_id: 50, name_key: "fir", display_name: "Fir", discord_user_id: null },
        { id: 6, edition_id: 50, name_key: "dogwood", display_name: "Dogwood", discord_user_id: null },
        { id: 16, edition_id: 60, name_key: "dogwood", display_name: "Dogwood", discord_user_id: ids.dogwood },
        { id: 21, edition_id: 70, name_key: "alder", display_name: "Alder", discord_user_id: ids.alder },
        { id: 22, edition_id: 70, name_key: "birch", display_name: "Birch", discord_user_id: ids.birch },
        { id: 27, edition_id: 70, name_key: "gum", display_name: "Gum", discord_user_id: ids.gum },
        { id: 28, edition_id: 70, name_key: "hazel", display_name: "Hazel", discord_user_id: ids.hazel },
      ],
      results_stage_entries: [
        { id: 901, edition_id: 50, stage_id: 501, entrant_id: 2, display_name: "Birch B.", withdrawn: false },
        { id: 902, edition_id: 50, stage_id: 501, entrant_id: 4, display_name: null, withdrawn: true },
      ],
      results_matches: [
        regular(11, "w1-1-2", 2, 1, 1, 2),
        regular(12, "w1-4-3", 3, 1, 4, 3, { outcome: "void" }),
        regular(13, "w2-3-2", 4, 2, 3, 2),
        regular(14, "w2-6-3", 5, 2, 6, 3),
        regular(15, "w3-5-1", 6, 3, 5, 1),
        regular(16, "tiebreak-1", 86, null, 1, 2, { round_code: "tiebreak", group_key: null }),
        match(21, 50, 502, "p1", 87, 2, 1, { match_number: 1 }),
        match(31, 50, 503, "1", 1, 1, 2, { round_code: "R1" }),
        match(41, 70, 701, "1", 1, 21, 22, { round_code: "R64", outcome: "forfeit", score_b_text: "F" }),
        match(42, 70, 701, "2", 2, 28, 27, { round_code: "R64", score_a: 0, score_b: 2 }),
        match(43, 70, 701, "17", 17, null, 21, { round_code: "R64", a_is_bye: true }),
        match(44, 70, 701, "33", 33, null, null, { round_code: "R32" }),
      ],
      results_match_game_results: [
        { match_id: 11, edition_id: 50, stage_id: 501, sort_order: 2, games_won_a: 2, games_won_b: 1, result_a: "W", result_b: "L", is_void: false, is_pending: false },
        { match_id: 12, edition_id: 50, stage_id: 501, sort_order: 3, games_won_a: null, games_won_b: null, result_a: null, result_b: null, is_void: true, is_pending: false },
        { match_id: 13, edition_id: 50, stage_id: 501, sort_order: 4, games_won_a: null, games_won_b: null, result_a: null, result_b: null, is_void: false, is_pending: true },
        { match_id: 14, edition_id: 50, stage_id: 501, sort_order: 5, games_won_a: 0, games_won_b: 2, result_a: "L", result_b: "W", is_void: false, is_pending: false },
        { match_id: 15, edition_id: 50, stage_id: 501, sort_order: 6, games_won_a: 2, games_won_b: 0, result_a: "W", result_b: "L", is_void: false, is_pending: false },
        { match_id: 21, edition_id: 50, stage_id: 502, sort_order: 87, games_won_a: 1, games_won_b: 2, result_a: "L", result_b: "W", is_void: false, is_pending: false },
      ],
    },
    rpc: {
      results_bracket_state: ({ p_edition_id: editionId }) => ({
        50: [
          played(11, "a", 1, 2),
          { match_id: 12, status: "void", winner_side: null, a_entrant_id: 4, b_entrant_id: 3 },
          { match_id: 13, status: "pending", winner_side: null, a_entrant_id: 3, b_entrant_id: 2 },
          played(14, "b", 6, 3),
          played(15, "a", 5, 1),
          played(16, "a", 1, 2),
          played(21, "b", 2, 1),
          played(31, "a", 1, 2),
        ],
        70: [
          { match_id: 41, status: "forfeit", winner_side: "a", a_entrant_id: 21, b_entrant_id: 22 },
          played(42, "b", 28, 27),
          { match_id: 43, status: "bye", winner_side: "b", a_entrant_id: null, b_entrant_id: 21, a_is_bye: true },
          { match_id: 44, status: "pending", winner_side: null, a_entrant_id: 27, b_entrant_id: 21 },
        ],
      })[editionId] || [],
    },
  };
}

const feedEvents = ["super_league_s5", "lightning_cup_2026"].map((key) => eventOrder.find((event) => event.key === key));

async function testDatabaseFeed() {
  const supabase = createFakeSupabase(resultsFixture());
  const { matches, warnings } = await collectTournamentMatches(supabase, feedEvents);

  assert.deepEqual(warnings.map((warning) => [warning.event_key, warning.source_match_id, warning.reason]), [
    ["super_league_s5", "week-3-1-3", "unresolved player identity: Fir"],
  ]);
  assert.deepEqual(matches.map((row) => [row.event_key, row.source_match_id, row.round_label, row.match_order]), [
    ["super_league_s5", "week-1-1-1", "Week 1 1", 1],
    ["super_league_s5", "week-2-1-2", "Week 2 1", 2],
    ["super_league_s5", "playoff-1", "Division 1 Semi-Final", 4],
    ["lightning_cup_2026", "1", "R64", 1],
    ["lightning_cup_2026", "2", "R64", 2],
  ]);

  const [first, second, playoff, forfeit, lightning] = matches;
  // A decided game-scored match: winner and games from the database.
  assert.equal(first.event_order, 1);
  assert.equal(first.player_a_discord_user_id, ids.alder);
  assert.equal(first.player_b_name, "Birch B.");
  assert.equal(first.player_a_score, "2");
  assert.equal(first.player_b_score, "1");
  assert.equal(first.winner_discord_user_id, ids.alder);
  assert.equal(first.raw_match.results[0].players[0].player_id, ids.alder);
  assert.deepEqual(first.raw_source, {
    type: "results_database", competition_key: "superleague", edition_key: "5", stage_key: "regular",
    match_key: "w1-1-2", match_id: 11, status: "played", winner_side: "a",
  });
  // An entrant with no ID resolves from player_league_aliases, or from the
  // same name linked in another edition of the competition.
  assert.equal(second.player_a_discord_user_id, ids.dogwood);
  assert.equal(second.winner_discord_user_id, ids.cedar);
  assert.equal(playoff.winner_discord_user_id, ids.alder);
  // A Lightning Cup forfeit has a winner in the sheet's Winner column, so
  // the feed has always counted it.
  assert.equal(forfeit.winner_discord_user_id, ids.alder);
  assert.equal(forfeit.player_b_score, "F");
  assert.equal(forfeit.raw_source.status, "forfeit");
  assert.equal(lightning.event_order, 3);
  assert.equal(lightning.winner_discord_user_id, ids.gum);
  assert.equal(lightning.player_b_score, "2");
  // Void (withdrawn player), pending, bye, tiebreak and qualifier matches
  // never reach the feed.
  const fed = new Set(matches.map((row) => row.raw_source.match_id));
  for (const excluded of [12, 13, 16, 31, 43, 44]) assert.equal(fed.has(excluded), false, `match ${excluded}`);
}

async function testSecondRunAddsNoDuplicates() {
  const fixture = resultsFixture();
  fixture.tables.internal_tournament_matches = [
    { match_hash: "stale-s5", event_key: "super_league_s5", source_match_id: "week-9-1-99" },
    { match_hash: "other-event", event_key: "world_open_2026", source_match_id: "r1-1" },
  ];
  const supabase = createFakeSupabase(fixture);
  const options = { events: feedEvents };

  const firstRun = await fetchAndUpsert(options, supabase);
  const afterFirst = supabase.rows("internal_tournament_matches").map((row) => row.match_hash).sort();
  const secondRun = await fetchAndUpsert(options, supabase);
  const afterSecond = supabase.rows("internal_tournament_matches").map((row) => row.match_hash).sort();

  assert.equal(firstRun.length, 5);
  assert.deepEqual(secondRun.map((row) => row.match_hash), firstRun.map((row) => row.match_hash));
  assert.deepEqual(afterSecond, afterFirst);
  assert.equal(afterSecond.length, 6);
  assert.equal(afterSecond.includes("stale-s5"), false);
  assert.equal(afterSecond.includes("other-event"), true);
  const keys = supabase.rows("internal_tournament_matches").map((row) => `${row.event_key}/${row.source_match_id}`);
  assert.equal(new Set(keys).size, keys.length);
}

async function testNothingIsWrittenWhenAReadFails() {
  const draft = createFakeSupabase(resultsFixture({ superLeagueStatus: "draft" }));
  draft.rows("internal_tournament_matches").push({ match_hash: "kept", event_key: "super_league_s5" });
  await assert.rejects(fetchAndUpsert({ events: feedEvents }, draft), /superleague 5 is draft/);
  assert.deepEqual(draft.rows("internal_tournament_matches").map((row) => row.match_hash), ["kept"]);

  // The public pages do not show a locked edition, so the feed does not read one.
  const locked = createFakeSupabase(resultsFixture({ superLeagueStatus: "locked" }));
  await assert.rejects(fetchAndUpsert({ events: feedEvents }, locked), /superleague 5 is locked/);
  assert.equal(locked.calls.some((call) => call.table === "internal_tournament_matches"), false);

  for (const [stageId, expected] of [[501, /Missing required stage regular/], [701, /Missing required stage bracket/]]) {
    const fixture = resultsFixture();
    fixture.tables.results_stages = fixture.tables.results_stages.filter((stage) => stage.id !== stageId);
    const saved = [{ event_key: "lightning_cup_2026", match_hash: "previous-match" }];
    fixture.tables.internal_tournament_matches = saved;
    const db = createFakeSupabase(fixture);
    await assert.rejects(fetchAndUpsert({ events: feedEvents }, db), expected);
    assert.deepEqual(db.rows("internal_tournament_matches"), saved);
    assert.ok(db.calls.every((call) => !call.action || call.action === "select"));
  }

  const strict = createFakeSupabase(resultsFixture());
  await assert.rejects(fetchAndUpsert({ events: feedEvents, failOnUnresolved: true }, strict), /1 unresolved/);
  assert.equal(strict.calls.some((call) => call.table === "internal_tournament_matches"), false);

  await assert.rejects(
    collectTournamentMatches(createFakeSupabase(resultsFixture()), [{ key: "mystery_cup", name: "Mystery Cup", status: "active" }]),
    /No results database source for mystery_cup/
  );
}

async function testPublishedIdentitiesAndOptionalPlayoffs() {
  for (const status of ["draft", "locked"]) {
    const fixture = resultsFixture();
    fixture.tables.results_editions.find((edition) => edition.id === 60).status = status;
    fixture.tables.results_stages = fixture.tables.results_stages.filter((stage) => stage.id !== 502);
    const { matches, warnings } = await collectTournamentMatches(createFakeSupabase(fixture), [feedEvents[0]]);
    assert.deepEqual(matches.map((match) => match.raw_source.match_id), [11]);
    assert.ok(warnings.some((warning) => warning.reason.includes("unresolved player identity: Dogwood")));
  }
}

async function testDryRunWritesNothing() {
  const supabase = createFakeSupabase(resultsFixture());
  const options = {
    events: feedEvents,
    dryRun: true,
    baseRating: 1200,
    plPrior: 20,
    plShrinkageMatches: defaultTournamentPlShrinkageMatches,
    plIterations: 200,
    plTolerance: 1e-9,
  };
  const matches = await fetchAndUpsert(options, supabase);
  assert.equal(await replayStoredTournamentMatches(options, supabase, { matches }), null);
  const writes = supabase.calls.filter((call) => call.action && call.action !== "select");
  assert.deepEqual(writes, []);
}

{
  // World Open: rounds keep the sheet feed's ids and labels; a round whose
  // draw is not released is skipped. A pairing with no result yet keeps its
  // place in the order and has no winner, as in the sheet feed.
  const candidates = buildEventMatchCandidates(resultsSourceForEvent({ key: "world_open_2026" }), {
    edition: { edition_key: "2026" },
    stages: [{ id: 1, stage_key: "bracket", rules: { draw_released: { R1: false, R2: true } } }],
    entrants: [
      { id: 1, display_name: "Alder", discord_user_id: ids.alder },
      { id: 2, display_name: "Birch", discord_user_id: ids.birch },
    ],
    matches: [
      { id: 1, stage_id: 1, match_key: "r1-1", sort_order: 1, round_code: "R1", score_a: 2, score_b: 0 },
      { id: 2, stage_id: 1, match_key: "r2-1", sort_order: 33, round_code: "R2", score_a: 0, score_b: 2 },
      { id: 3, stage_id: 1, match_key: "r32-3", sort_order: 51, round_code: "R32", score_a: 3, score_b: 1 },
      { id: 4, stage_id: 1, match_key: "r32-4", sort_order: 52, round_code: "R32" },
      { id: 5, stage_id: 1, match_key: "r32-5", sort_order: 53, round_code: "R32" },
      { id: 6, stage_id: 1, match_key: "r16-1", sort_order: 67, round_code: "R16", score_a: 1, score_b: 3 },
    ],
    bracketState: [
      played(1, "a", 1, 2), played(2, "b", 1, 2), played(3, "a", 2, 1),
      { match_id: 4, status: "pending", winner_side: null, a_entrant_id: 1, b_entrant_id: 2 },
      { match_id: 5, status: "pending", winner_side: null, a_entrant_id: 1, b_entrant_id: null },
      played(6, "b", 1, 2),
    ],
  });
  assert.deepEqual(candidates.map((row) => [row.sourceMatchId, row.roundLabel, row.winnerSide, row.scoreA]), [
    ["r2-1", "Second Round", "b", "0"],
    ["r3-3", "Round of 32", "a", "3"],
    ["r3-4", "Round of 32", "", ""],
    ["r4-1", "Round of 16", "b", "1"],
  ]);
}

{
  // Championship: rounds sort as the bracket reads, QF and SF keep the feed's
  // R8 and R4 labels, typed forfeits are left out.
  const candidates = buildEventMatchCandidates(resultsSourceForEvent({ key: "world_championship_2026" }), {
    edition: { edition_key: "2026" },
    stages: [{ id: 1, stage_key: "bracket", rules: {} }],
    entrants: [
      { id: 1, display_name: "Alder", discord_user_id: ids.alder },
      { id: 2, display_name: "Birch", discord_user_id: ids.birch },
    ],
    matches: [
      { id: 61, stage_id: 1, match_key: "61", sort_order: 61, round_code: "SF", score_a: 4, score_b: 2 },
      { id: 57, stage_id: 1, match_key: "57", sort_order: 57, round_code: "QF", score_a: 3, score_b: 0 },
      { id: 30, stage_id: 1, match_key: "30", sort_order: 30, round_code: "R64", score_a_text: "W", score_b_text: "F" },
      { id: 64, stage_id: 1, match_key: "64", sort_order: 64, round_code: "3rd" },
    ],
    bracketState: [
      played(61, "a", 1, 2),
      played(57, "a", 2, 1),
      { match_id: 30, status: "forfeit", winner_side: "a", a_entrant_id: 1, b_entrant_id: 2 },
      { match_id: 64, status: "pending", winner_side: null, a_entrant_id: 1, b_entrant_id: 2 },
    ],
  });
  assert.deepEqual(candidates.map((row) => [row.sourceMatchId, row.roundLabel]), [["57", "R8"], ["61", "R4"]]);
}

async function runAsyncTests() {
  await testDatabaseFeed();
  await testSecondRunAddsNoDuplicates();
  await testNothingIsWrittenWhenAReadFails();
  await testPublishedIdentitiesAndOptionalPlayoffs();
  await testDryRunWritesNothing();
}

const { log: originalLog, warn: originalWarn } = console;
console.log = () => {};
console.warn = () => {};
function restoreConsole() {
  console.log = originalLog;
  console.warn = originalWarn;
}
runAsyncTests().then(() => {
  restoreConsole();
  console.log("tournament GPI tests passed");
}).catch((error) => {
  restoreConsole();
  console.error(error);
  process.exitCode = 1;
});
