import test from "node:test";
import assert from "node:assert/strict";
import { listedProLeagueSeasons, listedProLeagueStages, proLeagueCaptainNames, proLeagueSeasonNumbers, proLeagueStageValues, projectProLeagueRange } from "../proleague/published-results.mjs";
import { normalizeAllStars } from "../proleague/all-stars.mjs";

function fixture(stages) {
  return {
    edition: { settings: {} }, stages, teams: [], entrants: [], stage_entries: [],
    stroke_rounds: [], stroke_player_totals: [], stroke_player_group_totals: [],
    stroke_team_totals: [], stroke_team_group_totals: [],
  };
}

test("Pro League retains empty roster slots, even par and ties at the weekly cutoff", () => {
  const data = fixture([{ id: 1, stage_key: "stage-2" }]);
  data.teams = [{ id: 1, name: "First" }, { id: 2, name: "Second" }];
  data.stage_entries = [
    { id: 1, stage_id: 1, team_id: 1, slot: 4 },
    { id: 2, stage_id: 1, team_id: 2, slot: 9 },
  ];
  const scores = [-6, -5, -4, -2, 0, 0, 1];
  for (const [index, score] of scores.entries()) {
    const id = 3 + index;
    const slot = [5, 6, 7, 10, 11, 12, 13][index];
    const entry = { id, stage_id: 1, entrant_id: id, slot };
    const total = { ...entry, stage_entry_id: id, total_rank: score === 0 ? 5 : index + 1, list_position: index + 1 };
    data.entrants.push({ id, display_name: `Player ${id}` });
    data.stage_entries.push(entry);
    data.stroke_player_totals.push({ ...total, counting_scores: [score], total: score });
    data.stroke_rounds.push({ ...entry, round_key: "1-1", score });
    data.stroke_player_group_totals.push({ ...total, round_group: "w1", group_rank: total.total_rank, group_total: score });
  }
  const read = range => projectProLeagueRange(data, `'Season 6, Stage 2'!${range}`);
  assert.deepEqual(read("C7:C9"), [["Player 5"], [""], ["Second"]]);
  assert.deepEqual(read("L11:S11"), [[0, "", "", "", "", "", "", ""]]);
  assert.deepEqual(read("Z8:AC13"), [[5, "", "Player 7", 0], [5, "", "Player 8", 0]]);
  assert.deepEqual(projectProLeagueRange(data, "'Season 6, Championship'!K4:K6"), []);
  assert.deepEqual(projectProLeagueRange(null, "'Season 6, Stage 2'!A3:S63"), []);
});

test("championship bracket uses the played final and the named stage winner's actual best", () => {
  const data = fixture([{ id: 1, stage_key: "stage-1" }, { id: 2, stage_key: "stage-2" }, { id: 3, stage_key: "championship" }]);
  data.edition.settings.championship = {
    champion: "Team A", qualified: [{ slot: "1", team: "Team B" }, { slot: "2", team: "Team A" }, { slot: "3", team: "Team A" }],
  };
  const letter = id => String.fromCharCode("A".charCodeAt(0) + id - 1);
  const scores = [[-48, -19], [-40, -44], [-36, -36], [-36, -33]];
  for (const [index, weeks] of scores.entries()) {
    const id = index + 1;
    const slot = 4 + index * 5;
    data.teams.push({ id, name: `Team ${letter(id)}` });
    data.stage_entries.push({ id, stage_id: 3, seed: id, team_id: id, slot });
    weeks.forEach((score, week) => data.stroke_team_totals.push({ stage_id: week + 1, team_id: id, slot, total: score }));
    for (const [phase, total] of [["sf", [-20, -16, -18, -20][index]], ["f", [-20, null, -18, null][index]]]) {
      data.stroke_team_group_totals.push({ stage_id: 3, stage_entry_id: id, team_id: id, slot, round_group: phase, group_total: total });
    }
  }
  const read = range => projectProLeagueRange(data, `'Season 7, Championship'!${range}`);
  assert.deepEqual(read("J4:L6"), [[1, "Team B", -44], [2, "Team A", -48], [3, "Team A", -48]]);
  assert.deepEqual(read("J13:L24"), [[1, "Team C", -36], [1, "Team D", -36]]);
  assert.deepEqual(read("L10:L10"), [[2]]);
  assert.deepEqual(read("R4:S4"), [["Team A", -20]]);
  assert.deepEqual(read("R8:S8"), [["Team C", -18]]);
  assert.deepEqual(read("U6:U6"), [["Team A"]]);
});

test("both finalists and rosters are available after the semifinals, before the final starts", () => {
  const data = fixture([{ id: 1, stage_key: "championship" }]);
  for (const [index, team] of ["Blue", "Red", "Green", "Gold"].entries()) {
    const id = index + 1;
    const slot = 4 + index * 5;
    const bestRound = -id;
    data.teams.push({ id, name: team });
    data.stage_entries.push({ id, stage_id: 1, team_id: id, seed: id, slot });
    data.stroke_team_group_totals.push({ stage_id: 1, stage_entry_id: id, team_id: id, slot, round_group: "sf", group_total: 4 * bestRound });
    for (let member = 1; member <= 4; member++) {
      const player = 10 * id + member;
      data.entrants.push({ id: player, display_name: `${team} ${member}` });
      data.stage_entries.push({ id: player, stage_id: 1, entrant_id: player, team_id: id, slot: slot + member });
      data.stroke_player_group_totals.push({ stage_id: 1, stage_entry_id: player, team_id: id, slot: slot + member, round_group: "sf", group_total: bestRound, rounds_played: 2 });
    }
  }
  const read = (payload, range) => projectProLeagueRange(payload, `'Season 6, Championship'!${range}`);
  assert.deepEqual(read(data, "R4:S4"), [["Gold", ""]]);
  assert.deepEqual(read(data, "R8:S8"), [["Green", ""]]);
  assert.deepEqual(read(data, "B15:B18").flat(), ["Green 1", "Green 2", "Green 3", "Green 4"]);
  assert.deepEqual(read(data, "B20:B23").flat(), ["Gold 1", "Gold 2", "Gold 3", "Gold 4"]);

  const partial = structuredClone(data);
  partial.stroke_player_group_totals[0].rounds_played = 1;
  assert.deepEqual(read(partial, "R4:S4"), []);
  assert.deepEqual(read(partial, "R8:S8"), [["Green", ""]]);

  const tied = structuredClone(data);
  tied.stroke_team_group_totals[0].group_total = -16;
  assert.deepEqual(read(tied, "R4:S4"), []);

  const ambiguous = structuredClone(data);
  for (const team of [ambiguous.stroke_team_group_totals[0], ambiguous.stroke_team_group_totals[3]]) {
    ambiguous.stroke_team_group_totals.push({ ...team, round_group: "f", group_total: 0 });
  }
  assert.deepEqual(read(ambiguous, "R4:S4"), []);

  const cleared = structuredClone(data);
  cleared.edition.settings.championship = { finalists: [] };
  assert.deepEqual(read(cleared, "R4:S4"), []);
  assert.deepEqual(read(cleared, "R8:S8"), []);

  // A ticked semifinal winner advances whatever the scores say.
  const ticked = structuredClone(partial);
  ticked.edition.settings.championship = { finalists: ["Blue", "Red"] };
  assert.deepEqual(read(ticked, "R4:S4"), [["Blue", ""]]);
  assert.deepEqual(read(ticked, "R8:S8"), [["Red", ""]]);
});

test("All-Stars uses the published two-counting-round score for a single played round", () => {
  const data = fixture([{ id: 1, stage_key: "all-stars" }]);
  data.entrants.push({ id: 2, display_name: "Solo" });
  data.stage_entries.push({ id: 3, stage_id: 1, entrant_id: 2, slot: 4 });
  data.stroke_rounds.push({ stage_id: 1, entrant_id: 2, round_key: "1-2", score: -12 });
  data.stroke_player_totals.push({ stage_id: 1, stage_entry_id: 3, slot: 4, total: 0 });
  const [player] = normalizeAllStars(projectProLeagueRange(data, "'2026 All-Stars'!B3:G35"));
  assert.deepEqual([player.name, player.score, player.best, player.played], ["Solo", 0, [-12, null], 1]);
});

test("the public All-Stars range includes players added after the imported roster", () => {
  const data = fixture([{ id: 1, stage_key: "all-stars" }]);
  data.entrants.push({ id: 7, display_name: "New player" });
  data.stage_entries.push({ id: 8, stage_id: 1, entrant_id: 7, slot: 36 });
  data.stroke_rounds.push({ stage_id: 1, entrant_id: 7, round_key: "1-1", score: -7 });
  data.stroke_player_totals.push({ stage_id: 1, stage_entry_id: 8, slot: 36, total: 0 });
  const players = normalizeAllStars(projectProLeagueRange(data, "'2026 All-Stars'!B3:G"));
  assert.deepEqual(players.map(p => [p.name, p.best]), [["New player", [-7, null]]]);
  assert.deepEqual(normalizeAllStars(projectProLeagueRange(data, "'2026 All-Stars'!B3:G35")), []);
});

test("Pro League captains are the stage's flagged players, by the names its tables list", () => {
  const data = fixture([{ id: 1, stage_key: "stage-1" }, { id: 2, stage_key: "stage-2" }]);
  data.entrants = [{ id: 1, display_name: "Ava Alpha" }, { id: 2, display_name: "Blake Bravo" }];
  data.stage_entries = [
    { id: 1, stage_id: 1, entrant_id: 1, team_id: 1, is_captain: true },
    { id: 2, stage_id: 1, entrant_id: 2, team_id: 1, is_captain: false },
    { id: 3, stage_id: 2, entrant_id: 2, team_id: 1, is_captain: true, display_name: "Blake B." },
  ];
  assert.deepEqual([...proLeagueCaptainNames(data, "Season 7, Stage 1")], ["Ava Alpha"]);
  assert.deepEqual([...proLeagueCaptainNames(data, "Season 7, Stage 2")], ["Blake B."]);
  assert.deepEqual([...proLeagueCaptainNames(data, "Season 7, Championship")], []);
});

test("a season's published stages are listed as the stage dropdown values them", () => {
  assert.deepEqual(proLeagueStageValues(fixture([{ id: 1, stage_key: "stage-1" }])), ["1"]);
  assert.deepEqual(proLeagueStageValues(fixture([{ id: 3, stage_key: "stage-3" }])), ["3"]);
  assert.deepEqual(proLeagueStageValues(fixture([
    { id: 1, stage_key: "stage-1" }, { id: 2, stage_key: "stage-2" }, { id: 9, stage_key: "championship" },
  ])), ["1", "2", "championship"]);
  assert.deepEqual(proLeagueStageValues(fixture([{ id: 1, stage_key: "season" }])), []);
  assert.deepEqual(proLeagueStageValues(null), []);
});

test("the published numbered seasons are listed in order, without other editions", () => {
  assert.deepEqual(proLeagueSeasonNumbers(["7", "1", "all-stars-2026", "6", "deleted-12"]), [1, 6, 7]);
  assert.deepEqual(proLeagueSeasonNumbers([]), []);
  assert.deepEqual(proLeagueSeasonNumbers(null), []);
});

test("published periods replace fallback options for dropdowns and player history", () => {
  assert.deepEqual(listedProLeagueSeasons([6, 9], [6, 7, 8]), [9, 6]);
  assert.deepEqual(listedProLeagueSeasons([], [6]), []);
  assert.deepEqual(listedProLeagueSeasons(null, [6, 7]), [7, 6]);
  assert.deepEqual(listedProLeagueStages(["2", "4", "championship"], 3), ["2", "4", "championship"]);
  assert.deepEqual(listedProLeagueStages([], 2), []);
  assert.deepEqual(listedProLeagueStages(null, 2), ["1", "2", "championship"]);
});
