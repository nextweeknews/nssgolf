import { getProLeagueTeamStyle } from "../proleague/team-presentation.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  lightningCupPlayerResults,
  lightningCupSetCounts,
  playerEditions,
  proLeagueSummaries,
  readPlayerResults,
  resolveChampionshipPlacement,
  worldCupTeamData,
  worldOpenPlayerResults,
} from "../player-results.mjs";
import { championshipProjectionMatches, normalizeChampionshipRound } from "../gpi-championship-bracket.mjs";

// An edition as published_player_results returns it: every list present.
function slice(competition, edition, rows = {}) {
  return {
    edition: { competition_key: competition, edition_key: edition, settings: {}, ...rows.edition },
    player_entrant_ids: [], stages: [], teams: [], entrants: [], stage_entries: [], matches: [],
    match_games: [], match_game_results: [], bracket_state: [], stage_rounds: [], stroke_rounds: [],
    stroke_player_totals: [], stroke_player_group_totals: [], stroke_team_totals: [],
    stroke_team_group_totals: [], round_robin_standings: [],
    ...rows, edition: { competition_key: competition, edition_key: edition, settings: {}, ...rows.edition },
  };
}

function state(match, sides, rest = {}) {
  return {
    match_id: match.id, stage_id: match.stage_id, sort_order: match.sort_order,
    a_entrant_id: null, a_team_id: null, a_is_bye: false, a_pending_match_id: null,
    b_entrant_id: null, b_team_id: null, b_is_bye: false, b_pending_match_id: null,
    status: "pending", winner_side: null, ...sides, ...rest,
  };
}

test("Pro League summaries list each stage with team and player standings", () => {
  const legacy = slice("proleague", "3", {
    player_entrant_ids: [10],
    stages: [{ id: 1, stage_key: "season", format: "stroke" }],
    teams: [{ id: 5, name: "Copper Kettles" }],
    entrants: [{ id: 10, display_name: "Wren Alder" }],
    stage_entries: [{ id: 100, stage_id: 1, entrant_id: 10, team_id: 5 }, { id: 101, stage_id: 1, entrant_id: null, team_id: 5 }],
    stroke_rounds: [
      { stage_id: 1, entrant_id: 10, round_key: "1-1", score: -3 },
      { stage_id: 1, entrant_id: 10, round_key: "2-2", score: 0 },
      { stage_id: 1, entrant_id: 10, round_key: "4-2", score: 2 },
    ],
    stroke_player_totals: [{ stage_entry_id: 100, stage_id: 1, total: -1, total_rank: 4, counting_scores: [-3, 0, 2] }],
    stroke_team_totals: [{ stage_entry_id: 101, stage_id: 1, team_id: 5, total: -12, total_rank: 2 }],
  });
  const staged = slice("proleague", "6", {
    edition: { settings: { championship: { champion: "Copper Kettles", qualified: [] } } },
    player_entrant_ids: [20],
    stages: [
      { id: 2, stage_key: "stage-1", format: "stroke" },
      { id: 3, stage_key: "stage-2", format: "stroke" },
      { id: 4, stage_key: "championship", format: "stroke" },
    ],
    teams: [{ id: 6, name: "Copper Kettles" }],
    entrants: [{ id: 20, display_name: "Wren Alder" }],
    stage_entries: [
      { id: 200, stage_id: 2, entrant_id: 20, team_id: null },
      { id: 201, stage_id: 3, entrant_id: 20, team_id: 6 },
      { id: 202, stage_id: 4, entrant_id: 20, team_id: 6 },
    ],
    stroke_player_totals: [{ stage_entry_id: 200, stage_id: 2, total: null, total_rank: null, counting_scores: [] }],
  });
  const allStars = slice("proleague", "all-stars-2026", {
    player_entrant_ids: [30], stages: [{ id: 9, stage_key: "all-stars" }],
    stage_entries: [{ id: 300, stage_id: 9, entrant_id: 30 }],
  });

  const summaries = proLeagueSummaries([legacy, staged, allStars, slice("worldopen", "2026")]);
  assert.deepEqual(summaries.map(row => [row.season, row.stage]), [[3, null], [6, 1], [6, 2], [6, "championship"]]);
  assert.deepEqual(summaries[0], {
    season: 3, stage: null, teamName: "Copper Kettles", teamRank: 2, teamScore: -12, playerRank: 4, playerScore: -1,
    stats: { stageScore: -1, best: [-3, 0, 2], rounds: [-3, null, null, 0, null, null, null, 2] }, isChampionship: false,
  });
  // A solo player with no rounds keeps the stage, with no team or totals.
  assert.equal(summaries[1].teamName, null);
  assert.equal(summaries[1].playerRank, null);
  assert.equal(summaries[3].champResult, "champion");
});

test("profiles keep extra published stages after a season rollover", () => {
  const season = number => slice("proleague", String(number), {
    player_entrant_ids:[1],
    stages:[{id:1, stage_key:"stage-2"}, {id:2, stage_key:"stage-4"}],
    stage_entries:[{id:11, stage_id:1, entrant_id:1}, {id:12, stage_id:2, entrant_id:1}],
  });
  const published = [season(8), season(9), season(10)];
  const visible = (currentSeason, currentStage) => proLeagueSummaries(published, { currentSeason, currentStage }).map(row => [row.season, row.stage]);
  assert.deepEqual(visible(8, 4), [[8, 2], [8, 4]]);
  assert.deepEqual(visible(9, 2), [[8, 2], [8, 4], [9, 2]]);
});

test("Pro League Championship results follow the final-phase totals and the champion", () => {
  const championship = (champion, finalTotal) => slice("proleague", "7", {
    edition: { settings: { championship: { champion, qualified: [] } } },
    player_entrant_ids: [1],
    stages: [{ id: 1, stage_key: "championship" }],
    teams: [{ id: 2, name: "Tin Lanterns" }],
    stage_entries: [{ id: 3, stage_id: 1, entrant_id: 1, team_id: 2 }],
    stroke_team_group_totals: [
      { stage_id: 1, team_id: 2, round_group: "sf", group_total: -9 },
      { stage_id: 1, team_id: 2, round_group: "f", group_total: finalTotal },
    ],
  });
  assert.equal(proLeagueSummaries([championship("Brass Owls", -11)])[0].champResult, "runner-up");
  assert.equal(proLeagueSummaries([championship("Brass Owls", null)])[0].champResult, "semi-finalist");
  // Until a champion is recorded, the Championship is not listed.
  assert.deepEqual(proLeagueSummaries([championship("", -11)]), []);
});

test("a finalist decided by semifinal scores gets the same placement as the Pro League page", async () => {
  const candidate = { season: 7, teamName: "Tin Lanterns", champResult: "semi-finalist" };
  const read = async range => {
    assert.equal(range, "'Season 7, Championship'!R4:R8");
    return [["Brass Owls"], [], [], [], ["Tin Lanterns"]];
  };
  assert.equal((await resolveChampionshipPlacement(candidate, read)).champResult, "runner-up");
  assert.equal((await resolveChampionshipPlacement({ ...candidate, teamName: "Pines" }, read)).champResult, "semi-finalist");
});

function lightningCup() {
  const matches = [
    { id: 1, stage_id: 1, sort_order: 1, match_number: 3, round_code: "R64", group_key: "2", score_a: null, score_b: null },
    { id: 2, stage_id: 1, sort_order: 2, match_number: 33, round_code: "R32", group_key: "2", score_a_text: "W", score_b_text: "F" },
    { id: 3, stage_id: 1, sort_order: 3, match_number: 49, round_code: "R16", group_key: "2", score_a: 1, score_b: 2 },
    { id: 4, stage_id: 1, sort_order: 4, match_number: 57, round_code: "R8", group_key: "2" },
  ];
  return slice("lightningcup", "2026", {
    player_entrant_ids: [10],
    stages: [{ id: 1, stage_key: "bracket" }],
    entrants: [
      { id: 10, display_name: "Wren Alder", discord_user_id: "100000000000000001", seed: 7 },
      { id: 11, display_name: "Juniper Vale", discord_user_id: "100000000000000002" },
      { id: 12, display_name: "Moss Harrow", discord_user_id: null },
      { id: 13, display_name: "Ivy Thorne", discord_user_id: "100000000000000003" },
    ],
    stage_entries: [
      { id: 1, stage_id: 1, entrant_id: 10, seed: 4 },
      { id: 2, stage_id: 1, entrant_id: 11, seed: 13 },
      { id: 3, stage_id: 1, entrant_id: 12, seed: 5, display_name: "Moss H." },
    ],
    matches,
    match_games: [
      { match_id: 1, kind: "set", game_number: 1, score_a: 2, score_b: 1 },
      { match_id: 1, kind: "set", game_number: 2, score_a: 3, score_b: 1 },
      { match_id: 1, kind: "set", game_number: 3, score_a: 2, score_b: 2 },
      { match_id: 3, kind: "round", game_number: 1, score_a: 9, score_b: 1 },
    ],
    bracket_state: [
      // Sets are counted from the game scores: higher wins a set.
      state(matches[0], { a_entrant_id: 10, b_entrant_id: 11 }, { status: "played", winner_side: "a" }),
      state(matches[1], { a_entrant_id: 10, b_entrant_id: 12 }, { status: "forfeit", winner_side: "a" }),
      state(matches[2], { a_entrant_id: 13, b_entrant_id: 10 }, { status: "played", winner_side: "b" }),
      state(matches[3], { a_entrant_id: 10, b_pending_match_id: 9 }),
    ],
  });
}

test("Lightning Cup lists decided matches with opponent, seed and sets", () => {
  const { results, summary } = lightningCupPlayerResults(lightningCup());
  assert.deepEqual(summary, { regionId: 2, seed: 4 });
  assert.deepEqual(results.map(row => [row.id, row.round, row.result.result]), [
    [3, "R64", "W, 2-0"], [33, "R32", "W, 0-0"], [49, "R16", "W, 2-1"],
  ]);
  assert.deepEqual(results[1].result, {
    opponent: "Moss H.", opponentSeed: "5", opponentDiscordId: "", result: "W, 0-0", score: "0-0",
    resultLabel: "W", outcome: "win",
  });
  assert.equal(results[2].result.opponent, "Ivy Thorne");
  assert.equal(results[2].result.opponentSeed, "");
  assert.deepEqual(lightningCupPlayerResults(null), { results: [], summary: null });
});

test("Lightning Cup set counts prefer a typed score", () => {
  const side = (score, gameScores = []) => ({ score, gameScores });
  assert.deepEqual(lightningCupSetCounts(side("2"), side("")), { player: 2, opponent: 0 });
  assert.deepEqual(lightningCupSetCounts(side("", ["3", "1", "0"]), side("", ["2", "4", "0"])), { player: 1, opponent: 1 });
});

test("World Open lists every drawn match and honours the draw release", () => {
  const matches = [
    { id: 1, stage_id: 1, match_number: 4, round_code: "R1", score_a: 3, score_b: 1 },
    { id: 2, stage_id: 1, match_number: 40, round_code: "R2", score_a: 2, score_b: 2 },
    { id: 3, stage_id: 1, match_number: 52, round_code: "R32", score_a: 1, score_b: 4 },
    { id: 4, stage_id: 1, match_number: 66, round_code: "R16" },
  ];
  const data = released => slice("worldopen", "2026", {
    player_entrant_ids: [10],
    stages: [{ id: 1, stage_key: "bracket", rules: { draw_released: released } }],
    entrants: [
      { id: 10, display_name: "Wren Alder" },
      { id: 11, display_name: "Juniper Vale", discord_user_id: "100000000000000002" },
    ],
    matches,
    bracket_state: [
      state(matches[0], { a_entrant_id: 10, b_entrant_id: 11 }, { status: "played", winner_side: "a" }),
      state(matches[1], { a_entrant_id: 11, b_entrant_id: 10 }),
      state(matches[2], { a_entrant_id: 11, b_entrant_id: 10 }, { status: "played", winner_side: "b" }),
      state(matches[3], { a_entrant_id: 10, b_pending_match_id: 9 }),
    ],
  });
  const all = worldOpenPlayerResults(data({ R1: true, R2: true }));
  assert.deepEqual(all.map(row => [row.round, row.opponent, row.score, row.outcome, row.resultLabel]), [
    ["First Round", "Juniper Vale", "3-1", "win", "Win"],
    ["Second Round", "Juniper Vale", "2-2", "tie", "Tie"],
    ["Round of 32", "Juniper Vale", "4-1", "win", "Win"],
    ["Round of 16", "TBD", "-", "pending", "Pending"],
  ]);
  assert.equal(all[0].opponentDiscordId, "100000000000000002");
  assert.deepEqual(worldOpenPlayerResults(data({ R1: true })).map(row => row.roundKey), ["r1", "r3", "r4"]);
  assert.deepEqual(worldOpenPlayerResults(null), []);
});

test("World Cup team data takes the World Cup page layout", () => {
  const matches = [
    { id: 1, stage_id: 1, match_key: "g-a-1-2", group_key: "A", week: 1, a_team_id: 5, b_team_id: 6, score_a: 3, score_b: 1 },
    { id: 2, stage_id: 1, match_key: "g-a-2-1", group_key: "A", week: 2, a_team_id: 5, b_is_bye: true },
    { id: 3, stage_id: 2, match_key: "f-1", match_number: 7, round_code: "QF", a_team_id: 6, b_team_id: 5, score_a_text: "F", score_b_text: "W" },
  ];
  const data = worldCupTeamData(slice("worldcup", "2025", {
    player_entrant_ids: [10],
    stages: [{ id: 1, stage_key: "groups" }, { id: 2, stage_key: "finals" }],
    teams: [{ id: 5, name: "Northwind" }, { id: 6, name: "Saltmarsh" }],
    entrants: [
      { id: 10, display_name: "Wren Alder", discord_user_id: "100000000000000001", team_id: 5, sort_order: 1 },
      { id: 11, display_name: "Juniper Vale", discord_user_id: "100000000000000002", team_id: 5, sort_order: 2 },
    ],
    stage_entries: [{ id: 1, stage_id: 1, team_id: 5, group_key: "A", slot: 2, typed_points: 6, typed_diff: null, typed_record: "2-1-0", details: { diff_text: "+4" } }],
    matches,
  }));
  assert.equal(data.year, 2025);
  assert.deepEqual(data.rosterTeamMap.get("Northwind").players.map(player => player.playerName), ["Wren Alder", "Juniper Vale"]);
  assert.deepEqual(data.groupByTeam.get("Northwind").standing, { rank: 2, team: "Northwind", points: "6", differential: "+4", record: "2-1-0" });
  assert.deepEqual(data.groups[0].games.map(game => [game.team1, game.score1, game.team2, game.score2]), [
    ["Northwind", "3", "Saltmarsh", "1"], ["Northwind", "", "Bye", ""],
  ]);
  assert.deepEqual(data.bracket, [{ id: 7, round: "QF", team1: "Saltmarsh", score1: "F", team2: "Northwind", score2: "W", label1: "", label2: "" }]);
});

test("playerEditions selects one competition", () => {
  const results = [slice("proleague", "1"), slice("superleague", "7"), slice("proleague", "2")];
  assert.deepEqual(playerEditions(results, "proleague").map(row => row.edition.edition_key), ["1", "2"]);
  assert.deepEqual(playerEditions(null, "proleague"), []);
});

test("readPlayerResults posts one request per player and keeps it briefly", async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, json: async () => [slice("worldopen", "2026")] };
  };
  const first = await readPlayerResults("100000000000000009", [" Wren ", "Alder", "Wren", ""]);
  await readPlayerResults("100000000000000009", ["Alder", "Wren"]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/rpc\/published_player_results$/);
  assert.deepEqual(calls[0].body, { p_discord_user_id: "100000000000000009", p_proleague_names: ["Alder", "Wren"] });
  assert.equal(first.length, 1);

  globalThis.fetch = async () => ({ ok: false, status: 400 });
  await assert.rejects(readPlayerResults("100000000000000008"), /could not be loaded \(400\)/);
  delete globalThis.fetch;
});

test("GPI projects the Championship bracket from the published edition", () => {
  const stage = { id: 1, stage_key: "bracket" };
  const matches = [
    { id: 1, stage_id: 1, match_number: 2, round_code: "R64", score_a: 2, score_b: 0 },
    { id: 2, stage_id: 1, match_number: 1, round_code: "R64", score_a_text: "F", score_b_text: "W" },
    { id: 3, stage_id: 1, match_number: 33, round_code: "R32" },
    { id: 4, stage_id: 1, match_number: 63, round_code: "3rd" },
    { id: 5, stage_id: 1, match_number: 62, round_code: "QF" },
  ];
  const data = {
    stages: [stage], matches, match_games: [],
    entrants: [
      { id: 1, display_name: "Wren Alder", discord_user_id: "100000000000000001", seed: 1 },
      { id: 2, display_name: "Juniper Vale", discord_user_id: "100000000000000002", seed: 64 },
      { id: 3, display_name: "Moss Harrow", discord_user_id: null, seed: 32 },
      { id: 4, display_name: "Ivy Thorne", discord_user_id: "100000000000000004", seed: 33 },
    ],
    stage_entries: [],
    bracket_state: [
      state(matches[0], { a_entrant_id: 1, b_entrant_id: 2 }, { status: "played", winner_side: "a" }),
      state(matches[1], { a_entrant_id: 3, b_entrant_id: 4 }, { status: "forfeit", winner_side: "b" }),
      state(matches[2], { a_entrant_id: 4, b_entrant_id: 1 }),
      state(matches[3], {}),
      state(matches[4], {}),
    ],
  };
  const projected = championshipProjectionMatches(data, slot => slot.discordId ? `id:${slot.discordId}` : `name:${slot.name}`);
  assert.deepEqual(projected.map(match => [match.id, match.round, match.winnerKey]), [
    [1, "R64", "id:100000000000000004"], [2, "R64", "id:100000000000000001"], [33, "R32", ""], [62, "R8", ""],
  ]);
  assert.deepEqual(projected[1].top, { seed: 1, name: "Wren Alder", discordId: "100000000000000001", score: "2" });
  assert.deepEqual(projected[0].top, { seed: 32, name: "Moss Harrow", discordId: "", score: "F" });
  assert.deepEqual(championshipProjectionMatches(null, () => ""), []);
  assert.equal(normalizeChampionshipRound("Semifinals"), "R4");
});

test("player history reads Pro League colours from its own results payload", () => {
  const team = { id: 9, name: "Profile Test Team", color_bg: "#123456", color_fg: "#ffffff" };
  assert.equal(getProLeagueTeamStyle(team.name), null);
  proLeagueSummaries([slice("proleague", "9", {teams: [team]})]);
  assert.deepEqual(getProLeagueTeamStyle(team.name), {bg: team.color_bg, fg: team.color_fg});
});
