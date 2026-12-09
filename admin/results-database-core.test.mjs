import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  COMPETITIONS,
  actionLabel,
  aliasIdentities,
  applyIdentityNames,
  entrantIdentities,
  chunk,
  defaultEditionKey,
  defaultStage,
  deleteTarget,
  isNewPlayerEdit,
  newPlayerRows,
  newPlayerSaves,
  editableStages,
  editorSearch,
  gamesPayload,
  isConflictError,
  matchEditFromInputs,
  matchIsDirty,
  matchResultLabel,
  matchRows,
  matchStageModel,
  memberSearchTerm,
  normalizePlayerAliasKey,
  nextStrokeSort,
  parseEditorRoute,
  parsePlayerName,
  parseResultCell,
  parseScoreInput,
  parseStrokeScore,
  orderedMatchDrafts,
  planMatchSave,
  saveMatchDraft,
  saveResultCalls,
  resultCellText,
  rowMatchesPlayerFilter,
  rpcErrorMessage,
  settledConfirmPrompt,
  settledEditionNotice,
  editionSeries,
  sortStrokePlayers,
  stageScreen,
  standingEdit,
  standingPlayers,
  strokeChanges,
  strokeDefaultSections,
  strokeStageModel,
  strokeStandings,
  strokeTotal,
  isNumberedSeason,
  nextSeasonNumber,
  stageAddOptions,
  teamImportSummary,
  teamSlotLocked,
  teamSlotOptions,
  teamStageKind,
  worldCupRosterTeams,
  worldCupRosterPlaces,
  worldCupTeamDraftErrors,
  nextWorldCupTeamName,
  nextWorldCupYear,
  sortWorldCupCountries,
  championshipBracket,
  championshipTeamChoices,
  isChampionshipStage,
  rankMemberMatches,
  joinNames,
  strokeGroupTotals,
  playerSlotOptions,
} from "./results-database-core.mjs";
import { RESULT_EVENTS } from "./dashboard-core.mjs";

// Invented players and rows only.
function superLeaguePayload(){
  return {
    edition:{ id:1, competition_key:"superleague", status:"published", can_edit:true, row_version:10 },
    stages:[
      { id:13, stage_key:"qualifier-winners", label:"Qualifier", format:"bracket", sort_order:1, rules:{ tie_winner:"b" } },
      { id:14, stage_key:"divisions", label:"Divisions", format:"field", sort_order:2, rules:{} },
      { id:11, stage_key:"regular", label:"Regular Season", format:"round_robin", sort_order:3, rules:{ match_scoring:"games" } },
      { id:12, stage_key:"playoffs", label:"Playoffs", format:"bracket", sort_order:4, rules:{ match_scoring:"games" } },
    ],
    teams:[],
    entrants:[
      { id:1, display_name:"Ava Alpha" },
      { id:2, display_name:"Blake Bravo" },
      { id:3, display_name:"Casey Charlie" },
    ],
    stage_entries:[
      { id:21, stage_id:11, entrant_id:1, group_key:"1", slot:1, withdrawn:false, row_version:31 },
      { id:22, stage_id:11, entrant_id:2, group_key:"1", slot:2, withdrawn:false, row_version:32 },
      { id:23, stage_id:11, entrant_id:3, group_key:"1", slot:3, withdrawn:true, row_version:33 },
    ],
    matches:[
      { id:101, stage_id:11, match_key:"1", sort_order:1, group_key:"1", week:1, a_entrant_id:1, b_entrant_id:2, outcome:"normal", row_version:501 },
      { id:102, stage_id:11, match_key:"2", sort_order:2, group_key:"1", week:1, a_entrant_id:1, b_entrant_id:3, outcome:"void", row_version:502 },
      { id:103, stage_id:11, match_key:"3", sort_order:3, group_key:"1", week:2, a_entrant_id:2, b_entrant_id:1, outcome:"normal", row_version:503 },
      { id:104, stage_id:11, match_key:"4", sort_order:4, group_key:"1", week:2, a_entrant_id:1, b_entrant_id:2, round_code:"tiebreak", outcome:"normal", row_version:504 },
      { id:201, stage_id:13, match_key:"q1", sort_order:1, round_code:"SF", a_entrant_id:1, b_entrant_id:2, score_a:3, score_b:1, outcome:"normal", row_version:601 },
      { id:202, stage_id:13, match_key:"q2", sort_order:2, round_code:"SF", a_entrant_id:3, b_is_bye:true, outcome:"normal", row_version:602 },
      { id:203, stage_id:13, match_key:"q3", sort_order:3, round_code:"Final", a_from_match_id:201, a_from_outcome:"winner", b_from_match_id:202, b_from_outcome:"winner", outcome:"normal", row_version:603 },
    ],
    match_games:[
      { match_id:101, kind:"round", game_number:1, score_a:-3, score_b:-1 },
      { match_id:101, kind:"round", game_number:2, score_a:-2, score_b:-4 },
      { match_id:101, kind:"round", game_number:3, score_a:0, score_b:1 },
      { match_id:104, kind:"round", game_number:1, score_a:2, score_b:-1 },
    ],
    match_game_results:[
      { match_id:101, is_pending:false, is_void:false, games_won_a:2, games_won_b:1, result_a:"W", result_b:"L" },
      { match_id:102, is_pending:false, is_void:true, games_won_a:null, games_won_b:null, result_a:null, result_b:null },
      { match_id:103, is_pending:true, is_void:false, games_won_a:null, games_won_b:null, result_a:null, result_b:null },
      { match_id:104, is_pending:false, is_void:false, games_won_a:0, games_won_b:1, result_a:"L", result_b:"W" },
    ],
    round_robin_standings:[
      { stage_entry_id:21, stage_id:11, match_wins:1, match_losses:1, games_won:2, games_lost:1, diff:-1 },
      { stage_entry_id:22, stage_id:11, match_wins:1, match_losses:1, games_won:1, games_lost:2, diff:1 },
      { stage_entry_id:23, stage_id:11, match_wins:0, match_losses:0, games_won:0, games_lost:0, diff:0 },
    ],
    bracket_state:[
      { match_id:101, stage_id:11, status:"played" },
      { match_id:201, stage_id:13, a_entrant_id:1, b_entrant_id:2, status:"played", winner_side:"a", display_number:1 },
      { match_id:202, stage_id:13, a_entrant_id:3, b_is_bye:true, status:"bye", winner_side:"a", display_number:null },
      { match_id:203, stage_id:13, a_entrant_id:1, b_entrant_id:3, status:"pending", winner_side:null, display_number:2 },
    ],
  };
}

// A bracket that keeps a match score with rounds and sudden death beside it
// (the Masters shape), and a group stage between teams with typed standings
// (the World Cup shape).
function eventPayload(){
  return {
    edition:{ id:3, competition_key:"worldcup", status:"published", can_edit:true },
    stages:[
      { id:51, stage_key:"groups", label:"Group stage", format:"round_robin", sort_order:1, rules:{ standings:"typed" } },
      { id:52, stage_key:"finals", label:"Final stage", format:"bracket", sort_order:2, rules:{ score_required:"both" } },
    ],
    teams:[{ id:1, name:"Kestrels" }, { id:2, name:"Herons" }],
    entrants:[],
    stage_entries:[
      { id:61, stage_id:51, team_id:1, group_key:"A", slot:1, withdrawn:false, typed_points:6, typed_diff:4, typed_record:"2-0-0", row_version:71 },
      { id:62, stage_id:51, team_id:2, group_key:"A", slot:2, withdrawn:false, typed_points:null, typed_diff:null, typed_record:null, row_version:72 },
    ],
    matches:[
      { id:301, stage_id:51, match_key:"a-md1-1", sort_order:1, group_key:"A", week:1, round_code:"MD1", a_team_id:1, b_team_id:2, score_a:2, score_b:0, outcome:"normal", row_version:801 },
      { id:302, stage_id:52, match_key:"f", sort_order:1, round_code:"F", a_team_id:1, b_team_id:2, score_a:null, score_b:null, score_a_text:"W", score_b_text:"F", outcome:"forfeit", forfeit_side:"b", row_version:802 },
      { id:303, stage_id:52, match_key:"3rd", sort_order:2, round_code:"3rd", a_team_id:2, b_team_id:1, score_a:2, score_b:1, outcome:"normal", row_version:803 },
    ],
    match_games:[
      { match_id:303, kind:"round", game_number:1, score_a:-3, score_b:-2 },
      { match_id:303, kind:"round", game_number:2, score_a:null, score_b:null, score_a_text:"-", score_b_text:"-" },
      { match_id:303, kind:"sudden_death", game_number:1, score_a:3, score_b:4 },
    ],
    match_game_results:[],
    round_robin_standings:[],
    bracket_state:[
      { match_id:301, stage_id:51, status:"played", winner_side:"a" },
      { match_id:302, stage_id:52, status:"forfeit", winner_side:"a" },
      { match_id:303, stage_id:52, status:"played", winner_side:"a" },
    ],
  };
}

function proLeaguePayload(){
  return {
    edition:{ id:2, competition_key:"proleague", status:"published", can_edit:true },
    stages:[
      { id:31, stage_key:"stage-1", label:"Stage 1", format:"stroke", sort_order:1, rules:{} },
      { id:32, stage_key:"championship", label:"Championship", format:"stroke", sort_order:2, rules:{} },
    ],
    teams:[{ id:7, name:"Team Kestrel" }, { id:8, name:"Team Osprey" }, { id:9, name:"Team Heron" }],
    entrants:[
      { id:1, display_name:"Ava Alpha", team_id:7 },
      { id:2, display_name:"Blake Bravo", team_id:null },
    ],
    stage_entries:[
      { id:41, stage_id:31, entrant_id:2, slot:66 },
      { id:42, stage_id:31, entrant_id:1, team_id:7, slot:5 },
      { id:43, stage_id:31, team_id:7, slot:4 },
      { id:44, stage_id:31, team_id:8, slot:3 },
    ],
    stage_rounds:[
      { stage_id:31, round_key:"1-2", round_group:"w1", round_order:2, label:"1-2" },
      { stage_id:31, round_key:"1-1", round_group:"w1", round_order:1, label:"1-1" },
      { stage_id:31, round_key:"2-1", round_group:"w2", round_order:3, label:"2-1" },
    ],
    stroke_rounds:[
      { stage_id:31, entrant_id:1, round_key:"1-1", score:-4, row_version:901 },
      { stage_id:31, entrant_id:2, round_key:"1-1", score:0, row_version:902 },
    ],
    stroke_player_totals:[
      { stage_id:31, entrant_id:1, total:-4, total_rank:1, list_position:1 },
      { stage_id:31, entrant_id:2, total:0, total_rank:2, list_position:2 },
    ],
  };
}

test("parses score cells: blank, even par, signed whole numbers, and refuses the rest", () => {
  assert.deepEqual(parseScoreInput(""), { ok:true, value:null });
  assert.deepEqual(parseScoreInput("  "), { ok:true, value:null });
  assert.deepEqual(parseScoreInput("E"), { ok:true, value:0 });
  assert.deepEqual(parseScoreInput("+2"), { ok:true, value:2 });
  assert.deepEqual(parseScoreInput(" -3 "), { ok:true, value:-3 });
  assert.deepEqual(parseScoreInput("0"), { ok:true, value:0 });
  for(const bad of ["1.5", "abc", "--1", "1e2", "1000"]){
    assert.equal(parseScoreInput(bad).ok, false, bad);
  }
  assert.equal(parseStrokeScore("-99").ok, true);
  assert.equal(parseStrokeScore("-100").ok, false);
  assert.equal(parseStrokeScore("200").ok, false);
});

test("reads a match score cell as a number or the short text the sheets used", () => {
  assert.deepEqual(parseResultCell(""), { ok:true, score:null, text:null });
  assert.deepEqual(parseResultCell(" 3 "), { ok:true, score:3, text:null });
  assert.deepEqual(parseResultCell("-2"), { ok:true, score:-2, text:null });
  assert.deepEqual(parseResultCell("F"), { ok:true, score:null, text:"F" });
  assert.deepEqual(parseResultCell("-"), { ok:true, score:null, text:"-" });
  assert.equal(parseResultCell("x".repeat(17)).ok, false);
  assert.equal(parseResultCell("1000").ok, false);
  // A stage scored by games takes numbers only: the numbers decide the result.
  assert.deepEqual(parseResultCell("E", { allowText:false }), { ok:true, score:0, text:null });
  assert.equal(parseResultCell("F", { allowText:false }).ok, false);
  assert.equal(resultCellText(2, null), "2");
  assert.equal(resultCellText(null, "W"), "W");
  assert.equal(resultCellText(null, null), "");
});

test("edits every competition the admin dashboard lists", () => {
  assert.deepEqual(Object.keys(COMPETITIONS), RESULT_EVENTS.map((event) => event.key));
  RESULT_EVENTS.forEach((event) => assert.equal(COMPETITIONS[event.key].label, event.label));
});

test("keeps the editor route to known competitions and safe keys", () => {
  assert.deepEqual(parseEditorRoute("?competition=proleague&edition=8&stage=stage-2"), { competition:"proleague", edition:"8", stage:"stage-2", view:"" });
  assert.deepEqual(parseEditorRoute("?competition=masters&edition=../x&stage=<b>"), { competition:"masters", edition:"", stage:"", view:"" });
  assert.deepEqual(parseEditorRoute("?competition=constructor&edition=all-stars-2026"), { competition:"proleague", edition:"all-stars-2026", stage:"", view:"" });
  assert.equal(editorSearch({ competition:"superleague", edition:"7", stage:"" }), "?competition=superleague&edition=7");
  // Only a World Cup year has a Rosters tab.
  assert.equal(parseEditorRoute("?competition=worldcup&edition=2026&view=rosters").view, "rosters");
  assert.equal(parseEditorRoute("?competition=proleague&view=rosters").view, "");
  assert.equal(parseEditorRoute("?competition=worldcup&view=<b>").view, "");
  assert.equal(editorSearch({ competition:"worldcup", edition:"2026", stage:"", view:"rosters" }), "?competition=worldcup&edition=2026&view=rosters");
});

test("offers every stage that holds results, in order, and opens on the right one", () => {
  const superLeague = superLeaguePayload();
  assert.deepEqual(editableStages(superLeague).map((stage) => stage.stage_key), ["qualifier-winners", "regular", "playoffs"]);
  assert.deepEqual(editableStages(proLeaguePayload()).map((stage) => stage.stage_key), ["stage-1", "championship"]);
  assert.deepEqual(editableStages(null), []);
  assert.equal(stageScreen(superLeague.stages[0]), "matches");
  assert.equal(stageScreen(proLeaguePayload().stages[0]), "rounds");
  // The stage asked for, else the last stage with results, else the first.
  assert.equal(defaultStage(superLeague, "regular").stage_key, "regular");
  assert.equal(defaultStage(superLeague, "missing").stage_key, "regular");
  assert.equal(defaultStage(superLeague, "playoffs").stage_key, "playoffs");
  assert.equal(defaultStage(proLeaguePayload()).stage_key, "stage-1");
  assert.equal(defaultStage({ stages:[] }), null);
});

test("opens a competition on the newest edition of its main series", () => {
  const editions = [
    { edition_key:"all-stars-2026", ordinal:2026 },
    { edition_key:"7", ordinal:7 },
    { edition_key:"8", ordinal:8 },
  ];
  assert.equal(defaultEditionKey(editions), "8");
  assert.equal(defaultEditionKey([{ edition_key:"all-stars-2026", ordinal:2026 }]), "all-stars-2026");
  assert.equal(defaultEditionKey([]), "");
});

test("builds Super League rows with void and withdrawn states and division records", () => {
  const model = matchStageModel(superLeaguePayload(), 11);
  assert.equal(model.scoring, "games");
  assert.deepEqual(model.columns.map((column) => column.label), ["R1", "R2", "R3"]);
  assert.equal(model.isRoundRobin, true);
  assert.equal(model.groups.length, 1);
  const [group] = model.groups;
  assert.equal(group.label, "Division 1");
  assert.deepEqual(group.players.map((player) => [player.name, player.withdrawn, player.record.wins, player.canWithdraw]), [
    ["Ava Alpha", false, 1, true], ["Blake Bravo", false, 1, true], ["Casey Charlie", true, 0, true],
  ]);
  assert.deepEqual(group.sections.map((section) => [section.label, section.matches.map((row) => row.id)]), [
    ["Week 1", [101, 102]], ["Week 2 · tiebreak", [103, 104]],
  ]);
  const [played, withdrawn, pending, tiebreak] = matchRows(model);
  assert.equal(played.status, "played");
  assert.deepEqual(played.cells, { a:["-3", "-2", "0"], b:["-1", "-4", "1"] });
  assert.equal(matchResultLabel(played, model), "2–1 Ava Alpha");
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(withdrawn.withdrawnSide, "b");
  assert.equal(withdrawn.editable, false);
  assert.equal(matchResultLabel(withdrawn, model), "Void · withdrawn");
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.cells, { a:["", "", ""], b:["", "", ""] });
  assert.equal(matchResultLabel(tiebreak, model), "Blake Bravo wins tiebreak");

  const locked = superLeaguePayload();
  locked.edition.can_edit = false;
  assert.equal(matchRows(matchStageModel(locked, 11))[0].editable, false);
  assert.equal(matchStageModel(superLeaguePayload(), 14), null, "a field stage has nothing to score");
});

test("saves changed rounds of a games-scored match in one call", () => {
  const model = matchStageModel(superLeaguePayload(), 11);
  const [row] = matchRows(model);
  const edit = matchEditFromInputs(row, model, { text:{ cells:{ a:{ "round:3":"" }, b:{ "round:3":"" } } } });
  assert.equal(matchIsDirty(row, edit), true);
  assert.deepEqual(planMatchSave(row, model, edit), [{
    fn:"results_admin_set_match_games",
    args:{
      p_match_id:101,
      p_expected_version:501,
      p_games:[
        { kind:"round", game_number:1, score_a:-3, score_b:-1 },
        { kind:"round", game_number:2, score_a:-2, score_b:-4 },
      ],
    },
  }]);
  const unchanged = matchEditFromInputs(row, model, { text:{ cells:{ a:{ "round:2":" -2 ", "round:3":"E" }, b:{ "round:3":"+1" } } } });
  assert.equal(matchIsDirty(row, unchanged), false);
  assert.deepEqual(planMatchSave(row, model, unchanged), []);
  assert.deepEqual(gamesPayload(model, matchEditFromInputs(row, model, { text:{ cells:{ a:{ "round:1":"", "round:2":"", "round:3":"" }, b:{ "round:1":"", "round:2":"", "round:3":"" } } } })), []);
});

test("plans outcome changes first, and a void save alone", () => {
  const model = matchStageModel(superLeaguePayload(), 11);
  const row = matchRows(model)[2];
  const text = { cells:{ a:{ "round:1":"-1" }, b:{ "round:1":"0" } } };
  const voided = matchEditFromInputs(row, model, { text, outcome:"void" });
  assert.deepEqual(planMatchSave(row, model, voided), [{
    fn:"results_admin_set_match_result",
    args:{ p_match_id:103, p_expected_version:503, p_outcome:"void", p_forfeit_side:null, p_winner_override:null },
  }]);

  const reopened = { ...row, outcome:"void", status:"void" };
  const calls = planMatchSave(reopened, model, matchEditFromInputs(reopened, model, { text, outcome:"normal" }));
  assert.deepEqual(calls.map((call) => [call.fn, call.args.p_expected_version]), [
    ["results_admin_set_match_result", 503],
    ["results_admin_set_match_games", "previous"],
  ]);
  assert.equal(matchIsDirty(reopened, matchEditFromInputs(reopened, model, { text, outcome:"void" })), false);

  const forfeit = matchEditFromInputs(row, model, { outcome:"forfeit", forfeitSide:"b", winnerOverride:"a" });
  assert.deepEqual(planMatchSave(row, model, forfeit)[0].args, {
    p_match_id:103, p_expected_version:503, p_outcome:"forfeit", p_forfeit_side:"b", p_winner_override:"a",
  });
});

test("reports bad round input without planning a save", () => {
  const model = matchStageModel(superLeaguePayload(), 11);
  const [row] = matchRows(model);
  const edit = matchEditFromInputs(row, model, { text:{ cells:{ a:{ "round:2":"x" } } } });
  assert.equal(edit.errors.length, 1);
  assert.match(edit.errors[0], /not a whole number/);
  assert.equal(matchIsDirty(row, edit), true);
});

test("builds a bracket from match scores, byes and feeder links", () => {
  const model = matchStageModel(superLeaguePayload(), 13);
  assert.equal(model.scoring, "score");
  assert.equal(model.isBracket, true);
  assert.deepEqual(model.columns, [], "no games are kept beside these match scores");
  assert.deepEqual(model.groups.map((group) => [group.label, group.players.length]), [["Bracket", 0]]);
  assert.deepEqual(model.groups[0].sections.map((section) => section.label), ["SF", "Final"]);
  const [semi, bye, final] = matchRows(model);
  assert.deepEqual(semi.score, { a:"3", b:"1" });
  assert.equal(matchResultLabel(semi, model), "Ava Alpha wins");
  assert.equal(bye.bName, "Bye");
  assert.equal(matchResultLabel(bye, model), "Bye");
  // A decided feeder shows the player who came through.
  assert.deepEqual([final.aName, final.bName, final.status], ["Ava Alpha", "Casey Charlie", "pending"]);

  const undecided = superLeaguePayload();
  undecided.bracket_state = undecided.bracket_state.map((row) => (row.match_id === 203 ? { ...row, a_entrant_id:null } : row));
  assert.equal(matchRows(matchStageModel(undecided, 13))[2].aName, "Winner of match 1");

  const edit = matchEditFromInputs(final, model, { text:{ score:{ a:"2", b:"4" } } });
  assert.deepEqual(planMatchSave(final, model, edit), [{
    fn:"results_admin_set_match_result",
    args:{
      p_match_id:203, p_expected_version:603, p_outcome:"normal", p_forfeit_side:null, p_winner_override:null,
      p_score_a:2, p_score_b:4, p_score_a_text:null, p_score_b_text:null,
    },
  }]);
  assert.deepEqual(matchStageModel(superLeaguePayload(), 13, { extraGames:2 }).columns.map((column) => column.label), ["R1", "R2"]);
});

test("adding rounds before a Masters sudden-death draft preserves the game IDs in the save", () => {
  const payload = eventPayload();
  payload.edition.competition_key = "masters";
  payload.stages.find(stage => stage.id === 52).stage_key = "bracket";
  const initial = matchStageModel(payload, 52);
  const draft = { text:{ cells:{ b:{ "sudden_death:1":"5" } } } };

  const expanded = matchStageModel(payload, 52, { extraGames:2, retainedColumns:initial.columns });
  const row = matchRows(expanded).find(match => match.id === 303);
  const plannedGames = () => planMatchSave(row, expanded, matchEditFromInputs(row, expanded, draft))[0].args.p_games;
  const originalRounds = [
    { kind:"round", game_number:1, score_a:-3, score_b:-2 },
    { kind:"round", game_number:2, score_a:null, score_b:null, score_a_text:"-", score_b_text:"-" },
  ];
  const suddenDeath = { kind:"sudden_death", game_number:1, score_a:3, score_b:5 };
  assert.deepEqual(expanded.columns.map(column => column.key), ["round:1", "round:2", "round:3", "round:4", "sudden_death:1"]);
  assert.deepEqual(plannedGames(), [...originalRounds, suddenDeath]);

  draft.text.cells.b["round:3"] = "0";
  assert.deepEqual(plannedGames(), [...originalRounds, { kind:"round", game_number:3, score_a:null, score_b:0 }, suddenDeath]);
  const reloaded = matchStageModel(payload, 52, { retainedColumns:expanded.columns });
  const reloadedRow = matchRows(reloaded).find(match => match.id === row.id);
  assert.deepEqual(planMatchSave(reloadedRow, reloaded, matchEditFromInputs(reloadedRow, reloaded, draft))[0].args.p_games, plannedGames());
});

test("keeps typed scores and the games beside a match score", () => {
  const model = matchStageModel(eventPayload(), 52);
  assert.deepEqual(model.columns.map((column) => column.label), ["R1", "R2", "SD1"]);
  const [forfeit, third] = matchRows(model);
  assert.deepEqual(forfeit.score, { a:"W", b:"F" });
  assert.equal(matchResultLabel(forfeit, model), "Forfeit by Herons");
  assert.deepEqual(third.cells, { a:["-3", "-", "3"], b:["-2", "-", "4"] });

  // Nothing changed: the typed "-" round is not rewritten or dropped.
  const same = matchEditFromInputs(third, model, { text:{ score:{ a:"2", b:"1" }, cells:{ a:{ "round:2":"-" }, b:{ "round:2":"-" } } } });
  assert.equal(matchIsDirty(third, same), false);

  // One sudden-death score changes: the result is untouched and every game is sent as it stands.
  const edit = matchEditFromInputs(third, model, { text:{ cells:{ b:{ "sudden_death:1":"5" } } } });
  assert.deepEqual(planMatchSave(third, model, edit), [{
    fn:"results_admin_set_match_games",
    args:{
      p_match_id:303,
      p_expected_version:803,
      p_games:[
        { kind:"round", game_number:1, score_a:-3, score_b:-2 },
        { kind:"round", game_number:2, score_a:null, score_b:null, score_a_text:"-", score_b_text:"-" },
        { kind:"sudden_death", game_number:1, score_a:3, score_b:5 },
      ],
    },
  }]);

  // A score and a game together: the result first, then the games on the new version.
  const both = matchEditFromInputs(third, model, { text:{ score:{ a:"1", b:"2" }, cells:{ a:{ "round:2":"-1" }, b:{ "round:2":"-4" } } } });
  assert.deepEqual(planMatchSave(third, model, both).map((call) => [call.fn, call.args.p_expected_version]), [
    ["results_admin_set_match_result", 803],
    ["results_admin_set_match_games", "previous"],
  ]);

  // Clearing a forfeit sends blank scores, not the old F and W.
  const cleared = matchEditFromInputs(forfeit, model, { text:{ score:{ a:"", b:"" } }, outcome:"normal" });
  assert.deepEqual(planMatchSave(forfeit, model, cleared)[0].args, {
    p_match_id:302, p_expected_version:802, p_outcome:"normal", p_forfeit_side:null, p_winner_override:null,
    p_score_a:null, p_score_b:null, p_score_a_text:null, p_score_b_text:null,
  });
});

test("edits typed group standings for teams", () => {
  const model = matchStageModel(eventPayload(), 51);
  assert.equal(model.typedStandings, true);
  assert.equal(model.groups[0].label, "Group A");
  assert.deepEqual(model.groups[0].sections.map((section) => section.label), ["Week 1 · MD1"]);
  const [kestrels, herons] = standingPlayers(model);
  assert.deepEqual([kestrels.name, kestrels.typed, kestrels.canWithdraw], ["Kestrels", { points:"6", diff:"4", record:"2-0-0" }, false]);
  assert.equal(standingEdit(kestrels, { points:"6", diff:"4", record:" 2-0-0 " }).dirty, false);
  assert.deepEqual(standingEdit(herons, { points:"3", diff:"-2", record:"1-1-0" }), {
    errors:[],
    dirty:true,
    args:{ p_stage_entry_id:62, p_expected_version:72, p_points:3, p_diff:-2, p_record:"1-1-0" },
  });
  assert.deepEqual(standingEdit(kestrels, { points:"", diff:"", record:"" }).args, {
    p_stage_entry_id:61, p_expected_version:71, p_points:null, p_diff:null, p_record:null,
  });
  const bad = standingEdit(herons, { points:"three", diff:"", record:"" });
  assert.equal(bad.dirty, true);
  assert.match(bad.errors[0], /^Points: /);
});

test("builds the Pro League grid by week in page order and sends only changed cells with their versions", () => {
  const model = strokeStageModel(proLeaguePayload(), 31);
  assert.deepEqual(model.rounds.map((round) => round.round_key), ["1-1", "1-2", "2-1"]);
  assert.deepEqual(model.groups.map((group) => [group.label, group.rounds.length]), [["Week 1", 2], ["Week 2", 1]]);
  assert.equal(model.hasTeams, true);
  assert.deepEqual(model.players.map((player) => [player.name, player.teamName, player.total]), [
    ["Ava Alpha", "Team Kestrel", -4], ["Blake Bravo", "", 0],
  ]);
  assert.equal(strokeStageModel(superLeaguePayload(), 11), null);
  // Only teams with their own entry in the stage can take players; Team Heron plays elsewhere.
  assert.deepEqual(model.stageTeams.map(({ id, name }) => ({ id, name })), [{ id:8, name:"Team Osprey" }, { id:7, name:"Team Kestrel" }]);
  assert.deepEqual(model.players.map((player) => [player.entryId, player.teamId]), [[42, 7], [41, null]]);

  const edits = new Map([
    ["1:1-1", { text:"-4", version:901 }],
    ["1:1-2", { text:"-2", version:null }],
    ["2:1-1", { text:"", version:802 }],
    ["2:2-1", { text:"E", version:null }],
  ]);
  assert.deepEqual(strokeChanges(model, edits), {
    changes:[
      { entrant_id:1, round_key:"1-2", expected_version:null, score:-2 },
      { entrant_id:2, round_key:"1-1", expected_version:802, score:null },
      { entrant_id:2, round_key:"2-1", expected_version:null, score:0 },
    ],
    errors:[],
  });
  const invalid = strokeChanges(model, new Map([["1:1-1", { text:"-4.5", version:901 }]]));
  assert.equal(invalid.changes.length, 0);
  assert.match(invalid.errors[0], /^Ava Alpha, 1-1: /);
});

test("checks a new player's name before asking the database to add them", () => {
  const model = strokeStageModel(proLeaguePayload(), 31);
  assert.deepEqual(parsePlayerName("  Drew   Delta ", model), { ok:true, name:"Drew Delta" });
  assert.equal(parsePlayerName("", model).ok, false);
  assert.equal(parsePlayerName("x".repeat(65), model).ok, false);
  assert.match(parsePlayerName("blake  BRAVO", model).error, /Blake Bravo is already entered in Stage 1/);
  assert.equal(actionLabel({ action_type:"stage_entry_added" }), "Player added");
  assert.equal(actionLabel({ action_type:"entry_standings" }), "Standings");
});

test("sorts the Pro League table by team, player, total and rank, keeping blanks last", () => {
  const players = [
    { name:"Cara", teamName:"Osprey", total:-2, rank:2 },
    { name:"abe", teamName:"", total:null, rank:null },
    { name:"Bo", teamName:"kestrel", total:-6, rank:1 },
    { name:"Dee", teamName:"Osprey", total:-2, rank:2 },
  ];
  const names = (sorted) => sorted.map((player) => player.name);
  assert.deepEqual(names(sortStrokePlayers(players, null)), ["Cara", "abe", "Bo", "Dee"]);
  assert.deepEqual(names(sortStrokePlayers(players, { key:"team", direction:"asc" })), ["Bo", "Cara", "Dee", "abe"]);
  assert.deepEqual(names(sortStrokePlayers(players, { key:"team", direction:"desc" })), ["Cara", "Dee", "Bo", "abe"]);
  assert.deepEqual(names(sortStrokePlayers(players, { key:"player", direction:"asc" })), ["abe", "Bo", "Cara", "Dee"]);
  assert.deepEqual(names(sortStrokePlayers(players, { key:"total", direction:"asc" })), ["Bo", "Cara", "Dee", "abe"]);
  assert.deepEqual(names(sortStrokePlayers(players, { key:"rank", direction:"desc" })), ["Cara", "Dee", "Bo", "abe"]);
  // The shown (Discord) name decides the player order.
  const shown = { Cara:"Zed", abe:"Yan", Bo:"Xia", Dee:"Wu" };
  assert.deepEqual(names(sortStrokePlayers(players, { key:"player", direction:"asc" }, (player) => shown[player.name])), ["Dee", "Bo", "abe", "Cara"]);
  assert.deepEqual(nextStrokeSort(null, "rank"), { key:"rank", direction:"asc" });
  assert.deepEqual(nextStrokeSort({ key:"rank", direction:"asc" }, "rank"), { key:"rank", direction:"desc" });
  assert.equal(nextStrokeSort({ key:"rank", direction:"desc" }, "rank"), null);
  assert.deepEqual(nextStrokeSort({ key:"rank", direction:"desc" }, "team"), { key:"team", direction:"asc" });
});

test("totals a player's rounds by the stage's counting rules, as the stroke views do", () => {
  assert.equal(strokeTotal([3, -2, null, 1]), 2);
  assert.equal(strokeTotal([3, -2, 1, 0], { counting_rounds:2 }), -2);
  assert.equal(strokeTotal([3, -2, 1, 0], { counting_rounds:"3" }), -1);
  assert.equal(strokeTotal([], {}), 0);
  assert.equal(strokeTotal([null, null], { blank_unplayed_total:true }), null);
  assert.equal(strokeTotal([-5], { counting_rounds:3, require_counting_rounds:true }), 0);
  assert.equal(strokeTotal([-5, 1], { total_scoring:"none" }), null);
});

test("ranks players and teams by their totals, with unsaved scores typed over the saved ones", () => {
  const payload = proLeaguePayload();
  payload.entrants.push({ id:3, display_name:"Cleo Charlie", team_id:8 }, { id:4, display_name:"Dev Delta", team_id:7 });
  payload.stage_entries.push({ id:45, stage_id:31, entrant_id:3, team_id:8, slot:7 }, { id:46, stage_id:31, entrant_id:4, team_id:7, slot:8 });
  payload.stroke_rounds.push(
    { stage_id:31, entrant_id:3, round_key:"1-1", score:-3, row_version:903 },
    { stage_id:31, entrant_id:4, round_key:"1-2", score:2, row_version:904 },
  );
  const model = strokeStageModel(payload, 31);
  const saved = strokeStandings(model);
  assert.deepEqual(Object.fromEntries(saved.players), {
    1:{ total:-4, rank:1 }, 2:{ total:0, rank:3 }, 3:{ total:-3, rank:2 }, 4:{ total:2, rank:4 },
  });
  // Kestrel -4 + 2; Osprey -3. Heron plays in no team entry of this stage and has no players.
  assert.deepEqual(Object.fromEntries(saved.teams), { 7:{ total:-2, rank:2 }, 8:{ total:-3, rank:1 } });
  const edited = strokeStandings(model, new Map([
    ["4:1-2", { text:"-1", version:904 }],
    ["3:2-1", { text:"abc", version:null }],
  ]));
  assert.deepEqual(edited.teams.get(7), { total:-5, rank:1 });
  assert.deepEqual(edited.teams.get(8), { total:-3, rank:2 });
  assert.deepEqual(edited.players.get(3), { total:-3, rank:2 });
  model.stage.rules = { total_scoring:"none" };
  assert.deepEqual(strokeStandings(model).teams.get(7), { total:null, rank:null });
});

test("carries each team's colours, logo and captain, and totals a team by its own counting rounds", () => {
  const payload = proLeaguePayload();
  payload.teams[0] = { id:7, name:"Team Kestrel", color_bg:"#123456", color_fg:"#ffffff", logo_path:"7/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png", brand_version:55 };
  payload.stage_entries[1] = { ...payload.stage_entries[1], is_captain:true, team_counting_rounds:1 };
  payload.stroke_rounds.push({ stage_id:31, entrant_id:1, round_key:"1-2", score:-2, row_version:903 });
  const model = strokeStageModel(payload, 31);
  assert.deepEqual(model.teams.get(7), {
    id:7, name:"Team Kestrel", colorBg:"#123456", colorFg:"#ffffff",
    logoPath:"7/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png", brandVersion:55,
  });
  assert.deepEqual(model.teams.get(8), { id:8, name:"Team Osprey", colorBg:null, colorFg:null, logoPath:null, brandVersion:null });
  const ava = model.players.find((player) => player.entrantId === 1);
  assert.equal(ava.isCaptain, true);
  assert.equal(model.players.find((player) => player.entrantId === 2).isCaptain, false);
  // Ava plays -4 and -2; her team counts only her best round, her own total counts both.
  const standings = strokeStandings(model);
  assert.equal(standings.players.get(1).total, -6);
  assert.equal(standings.teams.get(7).total, -4);
});

test("lists the default view as team sections by rank, then the solo players", () => {
  const payload = proLeaguePayload();
  payload.entrants.push(
    { id:3, display_name:"Cleo Charlie", team_id:8 },
    { id:4, display_name:"Dev Delta", team_id:8 },
    { id:5, display_name:"Abe Echo", team_id:null },
  );
  payload.stage_entries.push(
    { id:45, stage_id:31, entrant_id:3, team_id:8, slot:7 },
    { id:46, stage_id:31, entrant_id:4, team_id:8, slot:8 },
    { id:47, stage_id:31, entrant_id:5, slot:9 },
  );
  payload.stroke_rounds.push(
    { stage_id:31, entrant_id:3, round_key:"1-1", score:-2, row_version:903 },
    { stage_id:31, entrant_id:4, round_key:"1-1", score:-2, row_version:904 },
    { stage_id:31, entrant_id:5, round_key:"1-1", score:0, row_version:905 },
  );
  const model = strokeStageModel(payload, 31);
  const view = (sections) => sections.map((section) => [section.team?.name ?? "Solo", section.players.map((player) => player.name)]);
  // Osprey -4 and Kestrel -4 tie and are listed by name; tied players are listed by name too.
  assert.deepEqual(view(strokeDefaultSections(model)), [
    ["Team Kestrel", ["Ava Alpha"]],
    ["Team Osprey", ["Cleo Charlie", "Dev Delta"]],
    ["Solo", ["Abe Echo", "Blake Bravo"]],
  ]);
  // The shown (Discord) name breaks ties.
  const shown = { "Cleo Charlie":"Zed", "Dev Delta":"Yan" };
  assert.deepEqual(strokeDefaultSections(model, (player) => shown[player.name] ?? player.name)[1].players.map((player) => player.name), ["Dev Delta", "Cleo Charlie"]);
  // A saved score reorders the teams.
  payload.stroke_rounds.push({ stage_id:31, entrant_id:3, round_key:"1-2", score:-6, row_version:906 });
  assert.deepEqual(view(strokeDefaultSections(strokeStageModel(payload, 31))).slice(0, 2), [
    ["Team Osprey", ["Cleo Charlie", "Dev Delta"]],
    ["Team Kestrel", ["Ava Alpha"]],
  ]);
});

test("summarises a team import: each source team with its players and what happens to them", () => {
  const summary = teamImportSummary({
    kind:"regular",
    source:{ stage_id:21, stage_label:"Stage 3", edition_label:"Season 6" },
    teams:[{ name:"Team Kestrel", listed:false }, { name:"Team Osprey", listed:true }],
    players:[
      { name:"Ava Alpha", team:"Team Kestrel", action:"add", captain:true },
      { name:"Blake Bravo", team:"Team Kestrel", action:"move", captain:false },
      { name:"Cleo Charlie", team:"Team Osprey", action:"keep", captain:false },
    ],
  });
  assert.equal(summary.sourceLabel, "Season 6 Stage 3");
  assert.deepEqual(summary.counts, { teamsAdded:1, playersAdded:1, playersMoved:1, captainsAssigned:0 });
  assert.equal(summary.changes, 3);
  assert.deepEqual(summary.teams[0], {
    name:"Team Kestrel",
    listed:false,
    players:[{ name:"Ava Alpha", action:"add", captain:true, assignCaptain:false }, { name:"Blake Bravo", action:"move", captain:false, assignCaptain:false }],
  });
  const captainOnly = teamImportSummary({
    teams:[{name:"Team Kestrel", listed:true}],
    players:[{name:"Ava Alpha", team:"Team Kestrel", action:"keep", captain:true, assign_captain:true}],
  });
  assert.equal(captainOnly.changes, 1);
  assert.equal(captainOnly.counts.captainsAssigned, 1);
  assert.equal(captainOnly.teams[0].players[0].assignCaptain, true);
  const empty = teamImportSummary({ kind:"championship", source:null, teams:[], players:[] });
  assert.equal(empty.source, null);
  assert.equal(empty.changes, 0);
  assert.equal(teamImportSummary(null).changes, 0);
});

test("knows the Pro League team stages, the next season, and the stages a season can add", () => {
  assert.equal(teamStageKind({ stage_key:"stage-3", format:"stroke" }), "regular");
  assert.equal(teamStageKind({ stage_key:"season", format:"stroke" }), "regular");
  assert.equal(teamStageKind({ stage_key:"championship", format:"stroke" }), "championship");
  assert.equal(teamStageKind({ stage_key:"all-stars", format:"stroke" }), "");
  assert.equal(teamStageKind({ stage_key:"stage-1", format:"stroke" }, "superleague"), "");
  assert.equal(isNumberedSeason({ edition_key:"7" }), true);
  assert.equal(isNumberedSeason({ edition_key:"all-stars-2026" }), false);
  assert.equal(nextSeasonNumber([{ edition_key:"7" }, { edition_key:"all-stars-2026" }, { edition_key:"12" }]), 13);
  assert.equal(nextSeasonNumber([]), 1);

  const options = stageAddOptions(proLeaguePayload());
  assert.equal(options.regular.label, "Stage 2");
  assert.equal(options.regular.available, true);
  assert.equal(options.championship.available, false);
  assert.match(options.championship.reason, /already has a championship/);
  const single = stageAddOptions({ stages:[{ stage_key:"season", format:"stroke" }] });
  assert.equal(single.regular.available, false);
  assert.equal(single.championship.available, false);
  const legacy = stageAddOptions({ edition:{ edition_key:"5" }, stages:[] });
  assert.equal(legacy.regular.available, false);
  assert.equal(legacy.championship.available, false);
  const full = stageAddOptions({ edition:{ edition_key:"9" }, stages:[{ stage_key:"stage-99" }] });
  assert.equal(full.regular.available, false);
  assert.equal(full.championship.available, true);
  // The championship is added without teams; its seeds are chosen on its page.
  const empty = stageAddOptions({ stages:[], teams:[] });
  assert.equal(empty.championship.available, true);
  assert.equal(empty.championship.reason, "");
  assert.equal(empty.regular.label, "Stage 1");
});

// A championship: seeds 1 to 4, two semifinal rounds and two final rounds, each week's lower round counting.
function championshipPayload(settings = {}){
  const teams = [[7, "Kestrel"], [8, "Osprey"], [9, "Heron"], [10, "Plover"]];
  return {
    edition:{ id:2, competition_key:"proleague", status:"published", can_edit:true, row_version:5, settings:{ championship:{ qualified:[], ...settings } } },
    stages:[{ id:32, stage_key:"championship", label:"Championship", format:"stroke", sort_order:2,
      rules:{ group_scoring:"min", total_scoring:"none", blank_unplayed_team_group:true } }],
    teams:teams.map(([id, name]) => ({ id, name })),
    entrants:[1, 2, 3, 4, 5].map((id) => ({ id, display_name:`Player ${id}` })),
    stage_entries:[
      // Seeds by slot: 1 at 4, 2 at 9, 3 at 14, 4 at 19.
      ...teams.map(([id], index) => ({ id:50 + index, stage_id:32, team_id:id, slot:4 + index * 5, seed:index + 1 })),
      { id:61, stage_id:32, entrant_id:1, team_id:7, slot:5 },
      { id:62, stage_id:32, entrant_id:2, team_id:7, slot:6 },
      { id:63, stage_id:32, entrant_id:3, team_id:10, slot:20 },
      { id:64, stage_id:32, entrant_id:4, team_id:8, slot:10 },
      { id:65, stage_id:32, entrant_id:5, slot:66 },
    ],
    stage_rounds:["sf-1", "sf-2", "f-1", "f-2"].map((key, index) => ({
      stage_id:32, round_key:key, round_group:key.split("-")[0], round_order:index + 1, label:key.toUpperCase(),
    })),
    stroke_rounds:[
      { stage_id:32, entrant_id:1, round_key:"sf-1", score:-5, row_version:1 },
      { stage_id:32, entrant_id:1, round_key:"sf-2", score:-8, row_version:2 },
      { stage_id:32, entrant_id:2, round_key:"sf-2", score:-3, row_version:3 },
      { stage_id:32, entrant_id:3, round_key:"sf-1", score:-9, row_version:4 },
      { stage_id:32, entrant_id:5, round_key:"sf-1", score:-12, row_version:5 },
    ],
    stroke_player_totals:[],
  };
}

test("a championship week counts each player's lower round, and the team's week is the sum", () => {
  const model = strokeStageModel(championshipPayload(), 32);
  assert.equal(isChampionshipStage(model.stage), true);
  assert.equal(isChampionshipStage({ stage_key:"stage-1", format:"stroke" }), false);
  const weeks = strokeGroupTotals(model);
  assert.equal(weeks.players.get(1).get("sf"), -8);
  assert.equal(weeks.players.get(2).get("sf"), -3);
  assert.equal(weeks.players.get(1).get("f"), null);
  // Kestrel -8 + -3; Plover -9; a team that has not played the week is blank; a solo player counts for no team.
  assert.equal(weeks.teams.get(7).get("sf"), -11);
  assert.equal(weeks.teams.get(10).get("sf"), -9);
  assert.equal(weeks.teams.get(8)?.get("sf") ?? null, null);
  assert.equal(weeks.teams.get(7).get("f") ?? null, null);
  // Unsaved edits count as they are typed.
  const edited = strokeGroupTotals(model, new Map([["2:sf-1", { text:"-10" }], ["3:f-1", { text:"E" }]]));
  assert.equal(edited.teams.get(7).get("sf"), -18);
  assert.equal(edited.teams.get(10).get("f"), 0);
  // A regular stage sums a week's rounds.
  const regular = strokeGroupTotals({ ...model, stage:{ ...model.stage, rules:{ group_scoring:"sum" } } });
  assert.equal(regular.teams.get(7).get("sf"), -16);
});

test("a championship lists its teams as the bracket pairs them, with the ticked winners", () => {
  const open = championshipBracket(strokeStageModel(championshipPayload(), 32));
  assert.deepEqual(open.order.map((team) => team.name), ["Kestrel", "Plover", "Osprey", "Heron"]);
  assert.deepEqual([...open.status.values()], ["", "", "", ""]);
  assert.equal(open.opponent(7).name, "Plover");
  assert.equal(open.opponent(8).name, "Heron");
  assert.equal(open.opponent(99), null);

  const model = strokeStageModel(championshipPayload({ finalists:["Kestrel", "Heron"] }), 32);
  const bracket = championshipBracket(model);
  assert.deepEqual([...bracket.finalists], [7, 9]);
  assert.deepEqual(Object.fromEntries(bracket.status), { 7:"finalist", 8:"out", 9:"finalist", 10:"out" });
  const decided = championshipBracket(strokeStageModel(championshipPayload({ finalists:["Kestrel", "Heron"], champion:"Heron" }), 32));
  assert.equal(decided.champion, 9);
  assert.deepEqual(Object.fromEntries(decided.status), { 7:"runner-up", 8:"out", 9:"champion", 10:"out" });
  // A name that is not a seeded team of the stage is ignored.
  assert.equal(championshipBracket(model, { championship:{ finalists:["Nobody"], champion:"Nobody" } }).champion, null);

  // The default view lists the teams in bracket order, then the solo players.
  assert.deepEqual(strokeDefaultSections(model).map((section) => section.team?.name ?? "Solo"), ["Kestrel", "Plover", "Osprey", "Heron", "Solo"]);
});

test("an empty championship seed keeps its bracket place and is filled from the season's other teams", () => {
  const payload = championshipPayload();
  assert.deepEqual(championshipTeamChoices(payload).map((team) => team.name), ["Heron", "Kestrel", "Osprey", "Plover"]);
  // Seeds 2 (Osprey) and 3 (Heron) have no team yet.
  payload.stage_entries = payload.stage_entries.filter((entry) => ![51, 52, 64].includes(entry.id));
  const model = strokeStageModel(payload, 32);
  assert.deepEqual(championshipTeamChoices(payload, model).map((team) => team.name), ["Heron", "Osprey"]);
  assert.deepEqual(strokeDefaultSections(model).map((section) => section.team?.name ?? (section.seed ? `Seed ${section.seed}` : "Solo")),
    ["Kestrel", "Plover", "Seed 2", "Seed 3", "Solo"]);
  // A championship with no teams lists its four seeds in bracket order.
  payload.stage_entries = [];
  assert.deepEqual(strokeDefaultSections(strokeStageModel(payload, 32)).map((section) => section.seed), [1, 4, 2, 3]);
  assert.equal(actionLabel({ action_type:"championship_winner" }), "Winner");
});

test("resolves Pro League players to Discord members through their aliases, as the database does", () => {
  assert.equal(normalizePlayerAliasKey("  Rae  Red-1 "), "raered1");
  assert.equal(normalizePlayerAliasKey(null), "");
  const identities = aliasIdentities(
    [{ id:1, display_name:"RAE RED" }, { id:2, display_name:"Bea Blue" }, { id:3, display_name:"Nobody" }],
    [
      { league_player_key:"raered", discord_user_id:"11", updated_at:"2026-01-01" },
      { league_player_key:"raered", discord_user_id:"12", updated_at:"2026-02-01" },
      { league_player_key:"beablue", discord_user_id:"13", updated_at:"2026-01-01" },
    ],
    [
      { discord_user_id:"12", display_name:"Old Rae", username:"rae", avatar_url:"a.png", is_current_member:false, updated_at:"2026-03-01" },
      { discord_user_id:"12", display_name:"Rae", username:"rae", avatar_url:"a.png", server_avatar_url:"s.png", is_current_member:true, updated_at:"2026-01-01" },
    ],
  );
  // The newest alias wins, and a current member's server avatar is used.
  assert.deepEqual(identities.get(1), {
    entrant_id:1, row_version:null, discord_user_id:null, resolved_discord_user_id:"12", mapped_by:"alias",
    member_display_name:"Rae", member_username:"rae", avatar_url:"s.png",
  });
  // An alias whose member is not listed still counts as mapped, with no name.
  assert.equal(identities.get(2).mapped_by, "alias");
  assert.equal(identities.get(2).member_display_name, null);
  assert.equal(identities.get(3).mapped_by, null);
});

test("keeps a member search to characters safe in a filter, and filters rows by chosen players", () => {
  assert.equal(memberSearchTerm("  Rae (Red), *x*  "), "Rae Red x");
  assert.equal(memberSearchTerm("ｒａｅ_red.1-2"), "rae_red.1-2");
  assert.equal(memberSearchTerm("a".repeat(60)).length, 40);
  assert.equal(memberSearchTerm(null), "");
  const selected = new Map([["rae red", "Rae Red"]]);
  assert.equal(rowMatchesPlayerFilter(["bea blue"], new Map()), true);
  assert.equal(rowMatchesPlayerFilter(["bea blue"], selected), false);
  assert.equal(rowMatchesPlayerFilter(["Bea Blue", "Rae Red"], selected), true);
});

test("splits large saves into batches the database accepts", () => {
  const cells = Array.from({ length:450 }, (_, index) => index);
  assert.deepEqual(chunk(cells).map((part) => part.length), [200, 200, 50]);
  assert.deepEqual(chunk([]), []);
});

test("explains a concurrent change instead of showing the raw database error", () => {
  assert.match(rpcErrorMessage({ code:"PT409", message:"This match changed since it was loaded." }), /Someone changed this/);
  assert.equal(isConflictError({ code:"PT409" }), true);
  assert.equal(isConflictError({ code:"40001" }), false);
  assert.equal(rpcErrorMessage({ code:"42501", message:"Admin access required." }), "Admin access is required.");
  assert.equal(rpcErrorMessage({ code:"22023", message:"Scores must be between -999 and 999." }), "Scores must be between -999 and 999.");
  assert.equal(rpcErrorMessage(null, "Fallback"), "Fallback");
});

// The 2026 World Cup draws its Round of 16 with four wildcard slots open.
function wildcardPayload(){
  return {
    edition:{ id:4, competition_key:"worldcup", status:"published", can_edit:true },
    stages:[{ id:52, stage_key:"finals", label:"Final stage", format:"bracket", sort_order:2, rules:{ score_required:"both" } }],
    teams:[{ id:1, name:"USA 1", sort_order:1 }, { id:2, name:"Laos 1", sort_order:2 }, { id:3, name:"China 2", sort_order:3 },
      { id:4, name:"Canada 1", sort_order:4 }, { id:5, name:"England 2", sort_order:5 }],
    entrants:[],
    stage_entries:[],
    matches:[
      { id:401, stage_id:52, match_key:"1", sort_order:1, match_number:1, round_code:"R16", a_team_id:1, b_team_id:null, b_label:"Wildcard 4", outcome:"normal", row_version:901 },
      { id:402, stage_id:52, match_key:"2", sort_order:2, match_number:2, round_code:"R16", a_team_id:2, b_team_id:3, b_label:"Wildcard 1", outcome:"normal", row_version:902 },
      { id:403, stage_id:52, match_key:"3", sort_order:3, match_number:3, round_code:"QF", a_from_match_id:401, a_from_outcome:"winner", b_from_match_id:402, b_from_outcome:"winner", outcome:"normal", row_version:903 },
      { id:404, stage_id:52, match_key:"4", sort_order:4, match_number:4, round_code:"R16", a_team_id:4, b_team_id:null, b_label:"Wildcard 2", score_a:2, outcome:"normal", row_version:904 },
    ],
    match_games:[],
    match_game_results:[],
    round_robin_standings:[],
    bracket_state:[
      { match_id:401, stage_id:52, status:"pending", a_team_id:1, display_number:1 },
      { match_id:402, stage_id:52, status:"pending", a_team_id:2, b_team_id:3, display_number:2 },
      { match_id:403, stage_id:52, status:"pending", a_pending_match_id:401, b_pending_match_id:402, display_number:3 },
      { match_id:404, stage_id:52, status:"pending", a_team_id:4, display_number:4 },
    ],
  };
}

test("an open bracket slot names its wildcard and offers the teams without a place", () => {
  const payload = wildcardPayload();
  const model = matchStageModel(payload, 52);
  // Rows come by round: the Round of 16, then the quarterfinal.
  const [first, second, scored, quarter] = matchRows(model);
  assert.equal(first.bName, "Wildcard 4", "an empty slot shows its label");
  assert.deepEqual(first.slots, { a:null, b:{ teamId:null, label:"Wildcard 4" } }, "a seeded team stays fixed");
  assert.deepEqual(second.slots.b, { teamId:3, label:"Wildcard 1" }, "a filled wildcard can still change");
  assert.deepEqual(quarter.slots, { a:null, b:null }, "a side fed by an earlier match is not a slot");
  assert.equal(quarter.aName, "Winner of match 1");

  // Teams already in the bracket are not offered again; the slot's own team is.
  assert.deepEqual(teamSlotOptions(payload, model, first, "b").map((team) => team.name), ["England 2"]);
  assert.deepEqual(teamSlotOptions(payload, model, second, "b").map((team) => team.name), ["China 2", "England 2"]);
  assert.deepEqual(teamSlotOptions(payload, model, first, "a"), []);

  assert.equal(teamSlotLocked(first), false);
  assert.equal(teamSlotLocked(scored), true, "a match with a saved score keeps its teams");

  // Editions without teams (player brackets) have no slots.
  const players = { ...wildcardPayload(), teams:[] };
  assert.deepEqual(matchRows(matchStageModel(players, 52))[0].slots, { a:null, b:null });
  // Nor does a group stage.
  assert.deepEqual(matchRows(matchStageModel(eventPayload(), 51))[0].slots, { a:null, b:null });
});

// Super League playoffs: semi-finals and the Division 1/2 match placed by an
// admin, a final and 3rd place fed by the semi-finals.
function playoffPayload(){
  const payload = superLeaguePayload();
  payload.entrants.push({ id:4, display_name:"Drew Delta" }, { id:5, display_name:"Emery Echo" }, { id:6, display_name:"Finley Fox" });
  payload.stage_entries.push(
    { id:24, stage_id:11, entrant_id:4, group_key:"1", slot:4, withdrawn:false, row_version:34 },
    { id:25, stage_id:11, entrant_id:5, group_key:"2", slot:1, withdrawn:false, row_version:35 },
    { id:26, stage_id:11, entrant_id:6, group_key:"1", slot:5, withdrawn:false, row_version:36 },
  );
  payload.matches.push(
    { id:301, stage_id:12, match_key:"p1", sort_order:138, a_entrant_id:1, b_entrant_id:4, outcome:"normal", row_version:701 },
    { id:302, stage_id:12, match_key:"p2", sort_order:139, a_entrant_id:null, b_entrant_id:null, outcome:"normal", row_version:702 },
    { id:303, stage_id:12, match_key:"final", sort_order:140, a_from_match_id:301, a_from_outcome:"winner", b_from_match_id:302, b_from_outcome:"winner", outcome:"normal", row_version:703 },
    { id:304, stage_id:12, match_key:"third-place", sort_order:141, a_from_match_id:301, a_from_outcome:"loser", b_from_match_id:302, b_from_outcome:"loser", outcome:"normal", row_version:704 },
    { id:305, stage_id:12, match_key:"p3", sort_order:142, a_entrant_id:null, a_label:"NO CONTEST", b_entrant_id:5, score_a:null, outcome:"normal", row_version:705 },
  );
  payload.match_games.push({ match_id:305, kind:"round", game_number:1, score_a:-2, score_b:-1 });
  payload.bracket_state.push(
    { match_id:301, stage_id:12, a_entrant_id:1, b_entrant_id:4, status:"pending", display_number:1 },
    { match_id:302, stage_id:12, status:"pending", display_number:2 },
    { match_id:303, stage_id:12, a_pending_match_id:301, b_pending_match_id:302, status:"pending", display_number:3 },
    { match_id:304, stage_id:12, a_pending_match_id:301, b_pending_match_id:302, status:"pending", display_number:4 },
    { match_id:305, stage_id:12, b_entrant_id:5, status:"pending", display_number:5 },
  );
  return payload;
}

test("a Super League playoff place offers the season's players without a place", () => {
  const payload = playoffPayload();
  const model = matchStageModel(payload, 12);
  const [semiOne, semiTwo, final, thirdPlace, oneOff] = matchRows(model);
  assert.deepEqual(semiOne.slots, {
    a:{ player:true, entrantId:1, label:"" },
    b:{ player:true, entrantId:4, label:"" },
  }, "a placed player can still change");
  assert.deepEqual(semiTwo.slots.a, { player:true, entrantId:null, label:"" });
  assert.deepEqual(final.slots, { a:null, b:null }, "the final follows the semi-finals");
  assert.deepEqual(thirdPlace.slots, { a:null, b:null }, "so does 3rd place");
  assert.equal(final.aName, "Winner of match 1");
  assert.equal(thirdPlace.bName, "Loser of match 2");
  assert.equal(oneOff.slots.a.label, "NO CONTEST");

  // A saved assignment remains visible after withdrawal. Other slots still exclude that player.
  payload.stage_entries.find((entry) => entry.stage_id === 11 && entry.entrant_id === 4).withdrawn = true;
  const options = (row, side) => playerSlotOptions(payload, model, row, side).map((player) => `${player.groupLabel}: ${player.name}`);
  assert.deepEqual(options(semiTwo, "a"), ["Division 1: Blake Bravo", "Division 1: Finley Fox"]);
  assert.deepEqual(options(semiOne, "b"), ["Division 1: Blake Bravo", "Division 1: Drew Delta", "Division 1: Finley Fox"]);
  assert.deepEqual(playerSlotOptions(payload, model, final, "a"), []);

  assert.equal(teamSlotLocked(semiTwo), false);
  assert.equal(teamSlotLocked(oneOff), true, "a match with saved games keeps its players");

  // A historical final repeats players directly. Keep its stored assignments intact.
  const historical = playoffPayload();
  const typedFinal = historical.matches.find((match) => match.match_key === "final");
  Object.assign(typedFinal, { match_key:"p3-final", a_entrant_id:1, b_entrant_id:4, a_from_match_id:null, b_from_match_id:null });
  const historicalRows = matchRows(matchStageModel(historical, 12));
  assert.ok(historicalRows.every((row) => !row.slots.a && !row.slots.b));
  assert.ok(historicalRows.find((row) => row.matchKey === "p1").editable, "historical scores remain editable");

  // Other Super League brackets (the qualifiers) and other competitions have no player places.
  assert.deepEqual(matchRows(matchStageModel(payload, 13))[0].slots, { a:null, b:null });
  const masters = { ...playoffPayload(), edition:{ ...playoffPayload().edition, competition_key:"masters" } };
  assert.deepEqual(matchRows(matchStageModel(masters, 12))[0].slots, { a:null, b:null });
});

test("the editor writes results only through the admin functions", async () => {
  const script = await readFile(new URL("./results-database.js", import.meta.url), "utf8");
  // Tables are read directly only for public Discord names: the member search, and
  // the alias and member lists when the editor's identity function is unavailable.
  // Storage is written only to upload a team logo, which the brand function then checks.
  const reads = [...script.matchAll(/(?<!storage)\.from\(([^)]+)\)/g)].map((match) => match[1]);
  assert.deepEqual(reads, ["table", '"discord_guild_members"']);
  assert.deepEqual([...script.matchAll(/storage\.from\(([^)]+)\)\.(\w+)\(/g)].map((match) => [match[1], match[2]]), [['"team-logos"', "upload"]]);
  assert.match(script, /upsert:false/);
  assert.match(script, /readIn\(\s*"player_league_aliases"/);
  assert.match(script, /readIn\(\s*"discord_guild_members"/);
  for(const index of [...script.matchAll(/(?<!storage)\.from\(/g)].map((match) => match.index)){
    const query = script.slice(index).split(";")[0];
    assert.match(query, /^\.from\([^)]+\)\.select\(|^\.from\("discord_guild_members"\)\s*\.select\(/);
    assert.doesNotMatch(query, /\.(insert|update|upsert|delete|rpc)\(/);
  }
  assert.doesNotMatch(script, /fetch\(/);
  assert.doesNotMatch(script, /innerHTML/);
  for(const name of [
    "results_admin_editions",
    "results_admin_edition",
    "results_admin_set_stroke_rounds",
    "results_admin_add_stroke_player",
    "results_admin_set_entry_withdrawn",
    "results_admin_entrant_identities",
    "results_admin_set_entry_team",
    "results_admin_map_player",
    "results_admin_unmap_player",
    "results_admin_stage_team_import_preview",
    "results_admin_import_stage_teams",
    "results_admin_add_season",
    "results_admin_add_stage",
    "results_admin_add_stage_team",
    "results_admin_remove_stage_team",
    "results_admin_set_team_brand",
    "results_admin_set_captain",
    "results_admin_set_championship_winner",
    "results_admin_set_championship_seed",
    "results_admin_add_team_member",
    "results_admin_add_stage_members",
    "results_admin_delete_stage",
    "results_admin_delete_season",
    "results_admin_set_match_team",
  ]){
    assert.match(script, new RegExp(`rpc\\("${name}"`), name);
  }
  const core = await readFile(new URL("./results-database-core.mjs", import.meta.url), "utf8");
  for(const name of ["results_admin_set_match_result", "results_admin_set_match_games"]){
    assert.match(core, new RegExp(`fn:"${name}"`), name);
  }
  assert.match(script, /fn:"results_admin_set_entry_standings"/);
  // Saves go straight to the public page: the editor has no draft/published control.
  assert.doesNotMatch(script, /results_admin_set_edition_status|resultsStatusSelect/);
  const page = await readFile(new URL("./results-database.html", import.meta.url), "utf8");
  assert.doesNotMatch(page, /resultsStatusSelect|resultsStatusBtn|Set status/);
  // Events are chosen from the admin sidebar, not a dropdown in the editor.
  assert.doesNotMatch(page + script, /resultsCompetitionSelect|competitionSelect/);
  // Edits end in Save changes or Cancel: no reload, completion control or status card.
  assert.match(page, /id="resultsSaveBtn"[\s\S]*Save changes/);
  assert.match(page, /id="resultsCancelBtn"[\s\S]*>Cancel</);
  assert.doesNotMatch(page + script, /resultsReloadBtn|resultsResetBtn|resultsCompleteBtn|resultsStatusBar|Mark complete|results_admin_set_edition_complete/);
  assert.doesNotMatch(script, /Blank means no round|Saves show on the public page/);
  // Changes are listed and undone on the Action Logs page, not under the table.
  assert.doesNotMatch(page + script, /resultsHistory|Recent changes|results_admin_undo|Adds a player without a team/);
  // The player filter adds chips from a list; importing teams asks first in a dialog.
  for(const id of ["resultsPlayerFilterChips", "resultsPlayerFilterInput", "resultsPlayerFilterOptions", "resultsPlayerFilterClear", "resultsImportDialog", "resultsImportConfirm"]){
    assert.match(page, new RegExp(`id="${id}"`), id);
  }
  assert.match(page, /id="resultsImportConfirm"[^>]*>Import teams</);
  // The toolbar adds seasons, stages and teams to the left of Import teams, in that order.
  const toolbar = script.slice(script.indexOf("const toolbar = [defaultButton];"), script.indexOf("const parts = [element(\"div\", { className:\"results-db-table-toolbar\" }"));
  const order = ["\"Add season\"", "\"Add stage\"", "\"Create team\"", "\"Import teams\""].map((label) => toolbar.indexOf(label));
  assert.ok(order.every((index, position) => index > 0 && (position === 0 || index > order[position - 1])), order.join());
  // A championship has no Create team, Import teams or Add player: its teams come from its seeds.
  assert.match(toolbar, /if\(kind === "regular"\)\{\s*toolbarButton\("users", "Create team"[\s\S]*toolbarButton\("import", "Import teams"[^\n]*\n\s*\}/);
  // Every toolbar action leads with a Lucide icon; Delete is red and the Add actions green.
  assert.match(script, /toolbarLabel\("rotate-ccw", "Default view"\)/);
  assert.match(toolbar, /toolbarButton\("trash-2", deleting\.button, [^\n]*"is-danger"\);/);
  assert.match(toolbar, /toolbarButton\("calendar-plus", "Add season", [^\n]*"is-add"\);/);
  assert.match(toolbar, /isNumberedSeason\(state\.payload\?\.edition\), "is-add"\);/);
  // A Pro League regular-season stage adds players from the player filter, so neither stage shows Add player.
  assert.match(script, /bracket \|\| addsMembers\(\) \? null : element\("div", \{ className:"results-db-add-player" \}/);
  // A season with one stage shows no Stage dropdown, like a season played as a single stage.
  assert.match(page, /<label class="editor-select-wrap" id="resultsStageField">/);
  assert.match(script, /stageField\.hidden = stages\.length < 2;/);
  // Add stage asks for a regular-season stage or the championship; Create team asks for a name.
  assert.match(page, /id="resultsStageDialog"[\s\S]*value="regular"[\s\S]*value="championship"/);
  // Add stage has no descriptive copy or seed choices: the championship's seeds are chosen on its page.
  const stageDialogHtml = page.slice(page.indexOf('id="resultsStageDialog"'), page.indexOf("</dialog>", page.indexOf('id="resultsStageDialog"')));
  assert.doesNotMatch(stageDialogHtml, /results-db-dialog-(copy|note)|data-seed|resultsStageError|Kind of stage/);
  assert.match(stageDialogHtml, /<legend>Stage type<\/legend>/);
  // Add season asks only whether to add the season.
  assert.doesNotMatch(script, /can't be undone or deleted here|once Season Configuration moves to it/);
  assert.doesNotMatch(script, /p_team_ids|results-db-stage-seed/);
  assert.match(page, /id="resultsBrandNameInput"[^>]*maxlength="60"/);
  // Each team colour has a system colour picker before its hex value.
  for(const key of ["Bg", "Fg"]){
    assert.match(page, new RegExp(`id="resultsBrand${key}Swatch" type="color"[^>]*/>\\s*<input[^>]*id="resultsBrand${key}Input"`));
  }
  assert.match(script, /menuItem\("Remove team", \(\) => removeTeam\(team\), \{ danger:true \}\)/);
  assert.equal(actionLabel({ action_type:"teams_imported" }), "Teams imported");
  assert.equal(actionLabel({ action_type:"edition_added" }), "Season added");
  // The player menu offers one "Add to team" entry that opens a picker of this stage's teams.
  assert.match(page, /id="resultsTeamDialog"[\s\S]*id="resultsTeamOptions"/);
  assert.match(script, /menuItem\(player\.teamId \? "Change team" : "Add to team"/);
  assert.doesNotMatch(script, /Move" : "Add"\} to \$\{team\.name\}/);
  assert.match(script, /teamDialog\.showModal\(\)/);
  // Icons are Lucide's, not text characters.
  assert.doesNotMatch(script, /text:"[⋯×▲▼↕]"/);
  assert.match(script, /lucideIcon\("ellipsis"/);
  // The player menu has no header line; it lists its actions only.
  assert.doesNotMatch(script, /results-db-menu-title/);
  // A Pro League player's menu maps an unmapped player, or removes a mapping.
  assert.match(script, /menuItem\("Remove Discord mapping"/);
  assert.match(script, /menuItem\("Map to user"/);
  assert.equal(actionLabel({ action_type:"player_alias" }), "Player mapping");
  // Sortable headings carry no icons; the sorted one is coloured.
  const sortHeading = script.slice(script.indexOf("function sortHeader("), script.indexOf("function strokeGrouped("));
  assert.doesNotMatch(sortHeading, /lucideIcon|chevron/);
  // Only the Team column takes a team's colours.
  const playerCell = script.slice(script.indexOf("function playerCell("), script.indexOf("function sortHeader("));
  assert.doesNotMatch(playerCell, /applyTeamStyle/);
  // The default view lists team sections; a sort or a player filter shows the flat list with its Team column.
  assert.match(script, /return showTeams && !state\.sort && !state\.selectedPlayers\.size;/);
  assert.match(script, /defaultButton\.disabled = isDefaultView\(\);/);
  assert.match(script, /text:"Solo players"/);
  // Typed scores update the totals and ranks in place.
  assert.match(script, /updateLiveTotals\(\);\n    updateActions\(\);/);
  assert.match(script, /importDialog\.showModal\(\)/);
  assert.match(script, /returnValue !== "confirm"/);
  // Team rows in the default view open a menu to edit the team's branding or its roster.
  assert.match(script, /menu\.dataset\.teamMenu = String\(section\.team\.id\);/);
  assert.match(script, /menuItem\("Edit team info", \(\) => openBrandDialog\(team\)\)/);
  // The logo is dropped on, or clicked to choose, beside the team name; the dialog has no explanation paragraph.
  assert.match(page, /id="resultsBrandDrop"[\s\S]*id="resultsBrandLogoInput"[^>]*accept="image\/png"[\s\S]*id="resultsBrandNameInput"/);
  assert.match(script, /brandDrop\.addEventListener\("drop"/);
  assert.doesNotMatch(page + script, /resultsBrandCopy|This development view is read-only, so/);
  assert.match(script, /menuItem\("Edit roster", \(\) => openRosterDialog\(team\)\)/);
  assert.match(page, /id="resultsRosterTitle">Edit roster</);
  assert.match(page, /id="resultsBrandDialog"[\s\S]*id="resultsBrandLogoInput"[^>]*accept="image\/png"/);
  assert.match(page, /id="resultsRosterDialog"/);
  // Each colour is chosen with its swatch, which opens the system colour picker: no second, inline picker.
  assert.doesNotMatch(page + script, /hex-color-picker|vanilla-colorful|resultsBrand(Bg|Fg)Picker/);
  // Players on a team can be made or removed as its captain, who wears the captain badge.
  assert.match(script, /menuItem\("Remove captain", \(\) => setCaptain\(player, false\)\)/);
  assert.match(script, /menuItem\("Make captain", \(\) => setCaptain\(player, true\)\)/);
  // Edit roster: a check marks the captain, an x removes the player, and a search adds one.
  assert.match(script, /rosterIconButton\("check", "results-db-roster-captain"/);
  assert.match(script, /rosterIconButton\("x", "results-db-roster-remove"/);
  assert.match(page, /id="resultsRosterSearch"[^>]*type="search"/);
  assert.match(script, /player\.teamId && player\.isCaptain/);
  // The development views of production render exactly as production does: the editor has no
  // read-only mode of its own, and the views' relay refuses each write with its own error.
  const styles = await readFile(new URL("./results-database.css", import.meta.url), "utf8");
  assert.doesNotMatch(page + script + styles, /READ_ONLY_VIEW|NSSGOLF_SUPABASE_CONFIG|is-read-only|This development view|view of production is read-only/);
  assert.equal(actionLabel({ action_type:"team_details" }), "Team branding");
  assert.equal(actionLabel({ action_type:"entry_captain" }), "Captain");
  // Nothing here reaches the Worker's sheet routes or Google.
  assert.doesNotMatch(script + core, /workers\.dev|tournament-results"|googleapis|docs\.google/);
});

// Invented editions and stages for the past-season, finished-event and past-stage rule.
function settledPayload({ key = "7", label = "Season 7", ordinal = 7, settings = {}, bracket = [], strokeRounds = [], stages } = {}){
  return {
    edition:{ id:1, edition_key:key, label, ordinal, status:"published", settings },
    stages:stages ?? [
      { id:10, stage_key:"qualifier", label:"Qualifier", format:"bracket", sort_order:1 },
      { id:11, stage_key:"divisions", label:"Divisions", format:"field", sort_order:2 },
      { id:12, stage_key:"regular", label:"Regular season", format:"round_robin", sort_order:3 },
      { id:13, stage_key:"playoffs", label:"Playoffs", format:"bracket", sort_order:4 },
    ],
    stage_rounds:[], stage_entries:[], stroke_rounds:strokeRounds, bracket_state:bracket,
  };
}

test("groups edition keys into series so All-Stars and seasons compare separately", () => {
  assert.equal(editionSeries("7"), "");
  assert.equal(editionSeries("2026"), "");
  assert.equal(editionSeries("all-stars-2026"), "all-stars");
});

test("asks before editing a past season, but not the current one", () => {
  const editions = [
    { edition_key:"all-stars-2026", label:"2026 All-Stars", ordinal:2026 },
    { edition_key:"8", label:"Season 8", ordinal:8 },
    { edition_key:"7", label:"Season 7", ordinal:7 },
  ];
  const past = settledEditionNotice({ editions, payload:settledPayload(), stageId:12 });
  assert.equal(past.kind, "past");
  assert.match(past.message, /Season 7 is a past season; Season 8 is the current one/);
  assert.equal(settledEditionNotice({ editions, payload:settledPayload({ key:"8", label:"Season 8", ordinal:8 }), stageId:12 }), null);
  // All-Stars is its own series: a 2026 ordinal does not make Season 8 past, nor the reverse.
  assert.equal(settledEditionNotice({ editions, payload:settledPayload({ key:"all-stars-2026", label:"2026 All-Stars", ordinal:2026 }), stageId:12 }), null);
  assert.match(settledConfirmPrompt(past), /Save these changes anyway\?$/);
  assert.equal(settledConfirmPrompt(null), "");
});

test("asks before editing an event whose last stage holds every result", () => {
  const editions = [{ edition_key:"2026", label:"2026", ordinal:2026 }];
  const stages = [
    { id:20, stage_key:"groups", label:"Groups", format:"round_robin", sort_order:1 },
    { id:21, stage_key:"finals", label:"Finals", format:"bracket", sort_order:2 },
  ];
  const groups = [{ stage_id:20, status:"played" }, { stage_id:20, status:"void" }];
  const running = settledPayload({ key:"2026", label:"2026", ordinal:2026, stages,
    bracket:[...groups, { stage_id:21, status:"played" }, { stage_id:21, status:"pending" }] });
  assert.equal(settledEditionNotice({ editions, payload:running, stageId:21 }), null);
  const finished = settledPayload({ key:"2026", label:"2026", ordinal:2026, stages,
    bracket:[...groups, { stage_id:21, status:"played" }, { stage_id:21, status:"bye" }, { stage_id:21, status:"forfeit" }] });
  const notice = settledEditionNotice({ editions, payload:finished, stageId:21 });
  assert.equal(notice.kind, "finished");
  assert.match(notice.message, /2026 is finished/);
  // A recorded champion finishes a season too.
  assert.equal(settledEditionNotice({ editions:[], payload:settledPayload({ settings:{ championship:{ champion:"Blue Team" } } }), stageId:12 }).kind, "finished");
});

test("a stroke event is finished only when every active player has every round", () => {
  const stages = [{ id:30, stage_key:"rounds", label:"Rounds", format:"stroke", sort_order:1 }];
  const payload = settledPayload({ key:"2026", label:"2026", ordinal:2026, stages, strokeRounds:[
    { stage_id:30, entrant_id:1, round_key:"r1" }, { stage_id:30, entrant_id:1, round_key:"r2" },
    { stage_id:30, entrant_id:2, round_key:"r1" },
  ] });
  payload.stage_rounds = [{ stage_id:30, round_key:"r1" }, { stage_id:30, round_key:"r2" }];
  payload.stage_entries = [
    { stage_id:30, entrant_id:1, withdrawn:false },
    { stage_id:30, entrant_id:2, withdrawn:false },
    { stage_id:30, entrant_id:3, withdrawn:true },
  ];
  assert.equal(settledEditionNotice({ editions:[], payload, stageId:30 }), null);
  payload.stroke_rounds.push({ stage_id:30, entrant_id:2, round_key:"r2" });
  assert.equal(settledEditionNotice({ editions:[], payload, stageId:30 }).kind, "finished");
});

test("asks before editing a stage once a later stage has results", () => {
  const editions = [{ edition_key:"7", label:"Season 7", ordinal:7 }];
  const payload = settledPayload({ bracket:[
    { stage_id:10, status:"played" },
    { stage_id:12, status:"played" }, { stage_id:12, status:"pending" },
    { stage_id:13, status:"pending" },
  ] });
  const qualifier = settledEditionNotice({ editions, payload, stageId:10 });
  assert.equal(qualifier.kind, "past-stage");
  assert.match(qualifier.message, /Qualifier is a past stage of Season 7; Regular season already has results/);
  assert.equal(settledEditionNotice({ editions, payload, stageId:12 }), null, "a pending playoff does not make the regular season past");
  payload.bracket_state.push({ stage_id:13, status:"forfeit" });
  assert.equal(settledEditionNotice({ editions, payload, stageId:12 }).kind, "past-stage");
  assert.equal(settledEditionNotice({ editions, payload, stageId:13 }), null);
});

test("the editor page no longer offers to lock an edition", async () => {
  const html = await readFile(new URL("./results-database.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /value="locked"/);
});

test("a completed stroke event asks before edits", () => {
  const payload = settledPayload({ key:"2026", label:"2026", ordinal:2026,
    stages:[{ id:30, stage_key:"rounds", label:"Rounds", format:"stroke", sort_order:1 }] });
  payload.edition.completed_at = "2026-11-30T20:00:00Z";
  payload.edition.completion = { eligible:true, ready:true, reason:null };
  const notice = settledEditionNotice({ editions:[], payload, stageId:30 });
  assert.equal(notice.kind, "finished");
  assert.match(notice.message, /^2026 was marked complete on .+2026\.$/);
});

test("uses the published winner in a games-scored bracket", () => {
  const payload = superLeaguePayload();
  const stage = payload.stages.find(row => row.id === 13);
  stage.rules = { ...stage.rules, match_scoring:"games" };
  const state = payload.bracket_state.find(row => row.match_id === 201);
  state.status = "played";
  state.winner_side = "b";
  payload.match_game_results.push({ match_id:201, result_a:"W", result_b:"L", games_won_a:2, games_won_b:1 });
  const row = matchRows(matchStageModel(payload, 13)).find(row => row.id === 201);
  assert.equal(row.winnerSide, "b");
});

test("offers the first format-specific score even when the bracket has no stored games", () => {
  const payload = superLeaguePayload();
  const stage = payload.stages.find(row => row.id === 13);
  stage.stage_key = "bracket";
  payload.match_games = [];
  payload.edition.competition_key = "masters";
  assert.ok(matchStageModel(payload, 13).columns.some(column => column.kind === "sudden_death"));
  payload.edition.competition_key = "lightningcup";
  assert.deepEqual(matchStageModel(payload, 13, { extraGames:1 }).columns.map(column => column.kind), ["set", "set"]);
});

test("retains the acknowledged match version when the game save has to be retried", async () => {
  const draft = { version:50 };
  const match = { fn:"results_admin_set_match_result", args:{ p_expected_version:50 } };
  const games = { fn:"results_admin_set_match_games", args:{ p_expected_version:"previous" } };
  const requests = [];
  await assert.rejects(saveResultCalls([match, games], draft, async (fn, args) => {
    requests.push([fn, args.p_expected_version]);
    if(fn === games.fn) throw new Error("temporarily unavailable");
    return { row_version:51 };
  }), /temporarily unavailable/);
  assert.equal(draft.version, 51);
  await saveResultCalls([{ ...games, args:{ p_expected_version:draft.version } }], draft, async (fn, args) => {
    requests.push([fn, args.p_expected_version]);
    return { row_version:52 };
  });
  assert.deepEqual(requests, [[match.fn, 50], [games.fn, 51], [games.fn, 51]]);
  assert.equal(draft.version, 52);
});

test("saving the semifinal and final together keeps the final draft in either input order", async () => {
  for(const inputOrder of [[203, 201], [201, 203]]){
    const payload = superLeaguePayload();
    const model = matchStageModel(payload, 13);
    const row = (id) => matchRows(model).find((match) => match.id === id);
    const drafts = new Map(inputOrder.map((id) => [id, {
      version:row(id).version, baseline:row(id).baseline, text:{ score:{ a:"4", b:"1" } },
    }]));
    const requests = [];
    const rpc = async (fn, args) => {
      assert.equal(fn, "results_admin_set_match_result");
      const match = payload.matches.find((m) => m.id === args.p_match_id);
      requests.push([match.id, args.p_expected_version]);
      if(args.p_expected_version !== match.row_version) throw { code:"PT409" };
      match.score_a = args.p_score_a;
      match.score_b = args.p_score_b;
      if(match.id === 201) payload.matches.find((m) => m.id === 203).row_version++;
      return { row_version:++match.row_version };
    };
    for(const [id, draft] of orderedMatchDrafts(payload.matches, drafts)){
      await saveMatchDraft(row(id), model, draft, rpc, async () => matchStageModel(payload, 13));
    }
    assert.deepEqual(requests, [[201, 601], [203, 603], [203, 604]]);
    assert.equal(payload.matches.find((m) => m.id === 203).score_a, 4);
  }
});

test("a stale final draft keeps its values and never overwrites new opponents, scores or games", async () => {
  for(const change of ["swapped sides", "unresolved side", "saved score", "saved game"]){
    const payload = superLeaguePayload();
    const model = matchStageModel(payload, 13);
    const row = matchRows(model).find((m) => m.id === 203);
    const draft = { version:row.version, baseline:row.baseline, text:{ score:{ a:"4", b:"1" } } };
    const original = structuredClone(draft);
    const final = payload.matches.find((m) => m.id === 203);
    const pairing = payload.bracket_state.find((m) => m.match_id === final.id);
    final.row_version++;
    if(change === "swapped sides") [pairing.a_entrant_id, pairing.b_entrant_id] = [pairing.b_entrant_id, pairing.a_entrant_id];
    if(change === "unresolved side") pairing.a_entrant_id = null;
    if(change === "saved score") final.score_b = 3;
    if(change === "saved game") payload.match_games.push({ match_id:final.id, kind:"round", game_number:1, score_a:-2, score_b:-3 });
    let attempts = 0;
    const rpc = async () => { attempts++; throw { code:"PT409" }; };
    const reload = async () => matchStageModel(payload, 13);
    await assert.rejects(saveMatchDraft(row, model, draft, rpc, reload), /Your draft is still here/, change);
    const refreshed = await reload();
    await assert.rejects(saveMatchDraft(matchRows(refreshed).find((m) => m.id === 203), refreshed, draft, rpc, reload), /Your draft is still here/, change);
    assert.deepEqual(draft, original);
    assert.equal(attempts, 1);
  }
});

test("Add player lists the closest server members first, and names several players in a sentence", () => {
  const members = [
    { display_name:"Zed Avery", username:"zed" },
    { display_name:"Avery Admin", username:"local-admin" },
    { display_name:"Bravery", username:"brave" },
    { display_name:"Ava", username:"avery_alt" },
    { display_name:"Avery", username:"av" },
  ];
  assert.deepEqual(rankMemberMatches(members, "Avery").map((member) => member.display_name),
    ["Avery", "Avery Admin", "Ava", "Zed Avery", "Bravery"]);
  assert.deepEqual(rankMemberMatches([], "x"), []);
  assert.equal(joinNames([]), "");
  assert.equal(joinNames(["Ava"]), "Ava");
  assert.equal(joinNames(["Ava", "Bo"]), "Ava and Bo");
  assert.equal(joinNames(["Ava", "Bo", "Cy"]), "Ava, Bo and Cy");
});

test("Delete deletes the stage on screen while the season has another, else the season", () => {
  const stage = (id, key, label, sort) => ({ id, stage_key:key, label, sort_order:sort });
  const payload = (stages, edition = { id:1, edition_key:"9", label:"Season 9" }) => ({ edition, stages });
  const one = stage(1, "stage-1", "Stage 1", 1);
  const two = stage(2, "stage-2", "Stage 2", 2);
  const three = stage(3, "stage-3", "Stage 3", 3);
  const championship = stage(4, "championship", "Championship", 9);

  assert.deepEqual(deleteTarget(payload([one]), one), { kind:"season", name:"Season 9", button:"Delete season", moves:[] });
  assert.deepEqual(deleteTarget(payload([two, one, three, championship]), two), {
    kind:"stage", name:"Season 9, Stage 2", button:"Delete stage", openStageKey:"stage-1", moves:["Stage 3 becomes Stage 2"],
  });
  // Deleting the first stage shows the stage that takes its number.
  assert.equal(deleteTarget(payload([one, two, three]), one).openStageKey, "stage-1");
  assert.deepEqual(deleteTarget(payload([one, two, three]), one).moves, ["Stage 2 becomes Stage 1", "Stage 3 becomes Stage 2"]);
  // A championship moves no stage.
  assert.deepEqual(deleteTarget(payload([one, championship]), championship).moves, []);
  assert.equal(deleteTarget(payload([one, championship]), championship).openStageKey, "stage-1");
  // Only numbered Pro League seasons are deleted here.
  assert.equal(deleteTarget(payload([one], { id:2, edition_key:"all-stars-2026", label:"2026 All-Stars" }), one), null);
  assert.equal(deleteTarget(payload([one]), null), null);
  assert.equal(deleteTarget(null, one), null);
});

test("the Delete dialog asks for the word DELETE before it deletes", async () => {
  const page = await readFile(new URL("./results-database.html", import.meta.url), "utf8");
  const script = await readFile(new URL("./results-database.js", import.meta.url), "utf8");
  assert.match(page, /id="resultsDeleteDialog"[\s\S]*Type DELETE to confirm[\s\S]*id="resultsDeleteConfirm" disabled/);
  assert.match(script, /deleteConfirm\.disabled = deleteInput\.value\.trim\(\) !== DELETE_WORD/);
  assert.match(script, /p_confirmation:DELETE_WORD/);
  // Delete comes before Add season in the toolbar.
  assert.ok(script.indexOf('toolbarButton("trash-2", deleting.button, "deletePeriod"') < script.indexOf('toolbarButton("calendar-plus", "Add season"'));
  assert.equal(actionLabel({ action_type:"stage_deleted" }), "Stage deleted");
  assert.equal(actionLabel({ action_type:"edition_deleted" }), "Season deleted");
});

test("a server member chosen in the filter has a row of their own until changes are saved", () => {
  const rounds = [{ round_key:"1-1", label:"1-1" }, { round_key:"1-2", label:"1-2" }];
  const model = { rounds, stageTeams:[{ id:7, name:"Red" }], teams:new Map([[7, { id:7, name:"Red" }]]) };
  const scored = { discord_user_id:"11111", display_name:"Sam Scored", username:"sam", teamId:null };
  const teamed = { discord_user_id:"22222", display_name:"Tia Team", username:"tia", teamId:7 };
  const empty = { discord_user_id:"33333", display_name:"Eli Empty", username:"eli", teamId:null };
  const gone = { discord_user_id:"44444", display_name:"Gus Gone", username:"gus", teamId:99 };

  const [row, teamRow, , goneRow] = newPlayerRows(model, [scored, teamed, empty, gone]);
  assert.equal(row.entrantId, "new-11111");
  assert.equal(row.isNew, true);
  assert.equal(row.entryId, null);
  assert.deepEqual(row.cells, { "1-1":{ score:null, version:null }, "1-2":{ score:null, version:null } });
  assert.deepEqual([teamRow.teamId, teamRow.teamName], [7, "Red"]);
  // A team that is not in the stage is not kept.
  assert.equal(goneRow.teamId, null);

  const edits = new Map([
    ["new-11111:1-1", { text:"-4", version:null }],
    ["new-11111:1-2", { text:"", version:null }],
    ["new-33333:1-1", { text:"", version:null }],
    ["5:1-1", { text:"-2", version:3 }],
  ]);
  const saves = newPlayerSaves(model, [scored, teamed, empty, gone], edits);
  assert.deepEqual(saves.errors, []);
  assert.deepEqual(saves.plans.map((plan) => [plan.member.display_name, plan.teamId, plan.scores]), [
    ["Sam Scored", null, [{ round_key:"1-1", score:-4 }]],
    ["Tia Team", 7, []],
  ]);
  // A chip with no score or team adds no one.
  assert.deepEqual(saves.dropped.map((member) => member.display_name), ["Eli Empty", "Gus Gone"]);
  assert.match(newPlayerSaves(model, [scored], new Map([["new-11111:1-1", { text:"abc" }]])).errors[0], /^Sam Scored, 1-1: /);

  // A new player's scores are saved with the player, not as a change to an existing player's rounds.
  assert.equal(isNewPlayerEdit("new-11111:1-1"), true);
  assert.equal(isNewPlayerEdit("5:1-1"), false);
  const existing = { rounds, players:[{ entrantId:5, name:"Five", cells:{ "1-1":{ score:null, version:3 } } }] };
  assert.deepEqual(strokeChanges(existing, edits), {
    changes:[{ entrant_id:5, round_key:"1-1", expected_version:3, score:-2 }],
    errors:[],
  });
});

test("the player filter adds server members, and new rows are saved with the other changes", async () => {
  const script = await readFile(new URL("./results-database.js", import.meta.url), "utf8");
  const css = await readFile(new URL("./results-database.css", import.meta.url), "utf8");
  // The filter lists server members after the stage's players, in a regular-season Pro League stage only.
  assert.match(script, /choice\.dataset\.filterMember = member\.discord_user_id/);
  assert.match(script, /state\.route\.competition === "proleague" && canEdit\(\) && state\.screen === "rounds"\s*&& teamStageKind\(state\.model\?\.stage\) === "regular"/);
  // A new row: a Lucide + before the avatar, a green wash, and the standard menu.
  assert.match(script, /plus:\[\["path", \{ d:"M5 12h14" \}\], \["path", \{ d:"M12 5v14" \}\]\]/);
  assert.match(script, /player\.isNew \? "results-db-new-row" : ""/);
  assert.match(script, /menu\.dataset\.playerMenu = player\.isNew \? player\.entrantId : String\(player\.entryId\)/);
  assert.match(css, /tr\.results-db-new-row td:not\(\.is-dirty\):not\(\.has-team-style\)\{ background:color-mix\(in srgb,var\(--good\) 8%/);
  // Save adds a teamed player to the team and the rest as solo players, then saves every score.
  const save = script.slice(script.indexOf("async function saveRounds(){"), script.indexOf("async function save(){"));
  assert.ok(save.indexOf('rpc("results_admin_add_team_member"') < save.indexOf('rpc("results_admin_add_stage_members"'));
  assert.ok(save.indexOf('rpc("results_admin_add_stage_members"') < save.indexOf('rpc("results_admin_set_stroke_rounds"'));
  // The old Add player field for server members is gone.
  assert.doesNotMatch(script, /resultsAddPlayerField|addMemberField|data-add-member/);
});

test("the Rosters tab shows each World Cup team with its flag and its players' Discord names", () => {
  const rosters = [
    { id:1, name:"USA 1", flag:"us", players:[
      { entrant_id:11, display_name:"user-one", discord_user_id:"990000000000000011" },
      { entrant_id:12, display_name:"user-two", discord_user_id:"990000000000000012" },
    ] },
    // A year imported before flags were stored takes its flag from the name.
    { id:2, name:"England A", flag:null, players:[] },
  ];
  const identities = new Map([[11, { member_display_name:"Ace Archer", member_username:"user-one", avatar_url:"https://cdn.example/a.png" }]]);
  const teams = worldCupRosterTeams(rosters, { identities, flagFor:(name) => name.startsWith("England") ? "gb-eng" : "xx" });
  assert.deepEqual(teams[0], {
    id:1, name:"USA 1", flag:"us",
    players:[
      { entrantId:11, discordUserId:"990000000000000011", name:"Ace Archer", username:"user-one", avatar:"https://cdn.example/a.png", known:true },
      { entrantId:12, discordUserId:"990000000000000012", name:"user-two", username:"", avatar:"", known:false },
    ],
  });
  assert.equal(teams[1].flag, "gb-eng");
  assert.deepEqual([...worldCupRosterPlaces(teams)], [["990000000000000011", "USA 1"], ["990000000000000012", "USA 1"]]);
  assert.deepEqual(worldCupRosterTeams(null), []);
});

test("a new World Cup team takes its country's next number, and needs two free players", () => {
  const rosters = [{ name:"USA 1" }, { name:"USA 3" }, { name:"usa 10x" }, { name:"South Korea 1" }];
  assert.equal(nextWorldCupTeamName(rosters, "USA"), "USA 4");
  assert.equal(nextWorldCupTeamName(rosters, "South Korea"), "South Korea 2");
  assert.equal(nextWorldCupTeamName(rosters, "Japan"), "Japan 1");
  assert.equal(nextWorldCupTeamName(rosters, ""), "");

  const ace = { discord_user_id:"990000000000000011", display_name:"Ace Archer" };
  const birdie = { discord_user_id:"990000000000000012", display_name:"Birdie Brook" };
  const draft = (players, country = "Japan", flag = "jp") => ({ country, flag, players });
  assert.deepEqual(worldCupTeamDraftErrors(draft([ace, birdie])), []);
  assert.deepEqual(worldCupTeamDraftErrors(draft([ace, birdie], "", "")), ["Choose the team's country."]);
  assert.deepEqual(worldCupTeamDraftErrors(draft([ace, null])), ["Choose both players."]);
  assert.deepEqual(worldCupTeamDraftErrors(draft([ace, ace])), ["Choose two different players."]);
  const teams = [{ name:"USA 1", players:[{ discordUserId:"990000000000000012" }] }];
  assert.deepEqual(worldCupTeamDraftErrors(draft([ace, birdie]), teams), ["Birdie Brook is already on USA 1."]);
});

test("the next World Cup year follows the latest, and countries are listed by name", () => {
  assert.equal(nextWorldCupYear([{ edition_key:"2024" }, { edition_key:"2026" }, { edition_key:"2025" }]), 2027);
  assert.equal(nextWorldCupYear([]), null);
  assert.deepEqual(sortWorldCupCountries([{ name:"USA" }, { name:"Belgium" }, { name:"australia" }]).map((country) => country.name), ["australia", "Belgium", "USA"]);
});

test("the World Cup Rosters tab reads and creates through admin functions, with no player swap", async () => {
  const script = await readFile(new URL("./results-database.js", import.meta.url), "utf8");
  const page = await readFile(new URL("./results-database.html", import.meta.url), "utf8");
  for(const name of ["results_admin_world_cup_rosters", "results_admin_add_world_cup_team"]){
    assert.match(script, new RegExp(`rpc\\("${name}"`), name);
  }
  assert.match(script, /rpc\("results_admin_add_world_cup_year"\)/);
  // Rosters save through the admin functions only, never a table write.
  assert.doesNotMatch(script, /from\("results_(teams|entrants)"\)/);
  assert.doesNotMatch(script, /from\("[a-z_]+"\)\s*\.(insert|update|upsert|delete)\(/);
  for(const id of ["resultsViewTabs", "resultsViewRosters", "resultsWcTeamDialog", "resultsWcTeamCountry", "resultsWcTeamSave"]){
    assert.match(page, new RegExp(`id="${id}"`), id);
  }
  // A team is created whole; nothing moves a player between World Cup teams.
  assert.doesNotMatch(script, /Swap|swap player|results_admin_set_world_cup/);
});

test("mapped entrants show their member's name in standings and on both sides of a match", () => {
  const model = { groups:[{
    players:[{ entrantId:1, name:"Duke" }, { entrantId:2, name:"Torchic" }],
    sections:[{ matches:[
      { aName:"Duke", bName:"Torchic", aPlayerEntrantId:1, bPlayerEntrantId:2 },
      // A bracket side not yet filled keeps its label.
      { aName:"Winner of match 3", bName:"Duke", aPlayerEntrantId:null, bPlayerEntrantId:1 },
    ] }],
  }] };
  const names = new Map([[1, "Duke07"]]);
  applyIdentityNames(model, (id) => names.get(id) ?? "");
  assert.deepEqual(model.groups[0].players.map((player) => player.name), ["Duke07", "Torchic"]);
  assert.deepEqual(model.groups[0].sections[0].matches.map((row) => [row.aName, row.bName]), [["Duke07", "Torchic"], ["Winner of match 3", "Duke07"]]);
  assert.equal(applyIdentityNames(null, () => ""), null);
});

test("public entrant identities give a mapped entrant its member's name and avatar", () => {
  const identities = entrantIdentities(
    [{ id:1, display_name:"Duke" }, { id:2, display_name:"Torchic" }],
    new Map([[1, "900000000000000001"]]),
    [{ discord_user_id:"900000000000000001", display_name:"Duke07", username:"duke", server_avatar_url:"", avatar_url:"https://cdn.example/a.png", is_current_member:true }],
  );
  assert.deepEqual(identities.get(1), {
    entrant_id:1, row_version:null, discord_user_id:"900000000000000001", resolved_discord_user_id:"900000000000000001",
    mapped_by:"entrant", member_display_name:"Duke07", member_username:"duke", avatar_url:"https://cdn.example/a.png",
  });
  assert.equal(identities.get(2).mapped_by, null);
  assert.equal(identities.get(2).member_display_name, null);
});

test("a match's outcome and winner override are chosen from its row's 3-dot menu", async () => {
  const [script, css] = await Promise.all([
    readFile(new URL("./results-database.js", import.meta.url), "utf8"),
    readFile(new URL("./results-database.css", import.meta.url), "utf8"),
  ]);
  // No Outcome or Winner override columns: one options column after Result.
  assert.doesNotMatch(script, /element\("th", \{ text:"Outcome" \}\)|element\("th", \{ text:"Winner override" \}\)/);
  assert.doesNotMatch(script, /select\[data-field|dataset\.field = "(?:outcome|override)"/);
  assert.match(script, /tr\.append\(matchOptionsCell\(row, edit, showOverride\)\);\n  return tr;/);
  assert.match(script, /button\.dataset\.matchMenu = String\(row\.id\);/);
  assert.match(script, /button\.disabled = !row\.editable;/);
  // The menu lists both choices, the override only where the stage had that column.
  assert.match(script, /element\("p", \{ className:"results-db-menu-heading", text:"Outcome" \}\)/);
  assert.match(script, /if\("override" in button\.dataset\)\{/);
  assert.match(script, /role:"menuitemradio", "aria-checked":checked \? "true" : "false"/);
  // A choice becomes the row's draft through the same input path as a typed score.
  assert.match(script, /const options = tr\.querySelector\("button\[data-match-menu\]"\)\?\.dataset \?\? \{\};/);
  assert.match(script, /button\.dispatchEvent\(new Event\("input", \{ bubbles:true \}\)\);/);
  assert.match(css, /\.results-db-matches \.results-db-options-cell\{ width:38px;/);
});

test("the team picker shows only its title, the teams and Cancel", async () => {
  const [page, script] = await Promise.all([
    readFile(new URL("./results-database.html", import.meta.url), "utf8"),
    readFile(new URL("./results-database.js", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(page, /resultsTeamCopy/);
  assert.doesNotMatch(script, /teamCopy|Only this stage's roster changes/);
  assert.match(page, /<h2 id="resultsTeamTitle">Add to team<\/h2>\s*<div class="results-db-team-options" id="resultsTeamOptions"><\/div>/);
});

test("reloading temporarily makes the results table inert and preserves each control's edit conditions", async () => {
  const script = await readFile(new URL("./results-database.js", import.meta.url), "utf8");
  assert.match(script, /tables\.inert = state\.busy;/);
  assert.match(script, /select\.disabled = teamSlotLocked\(row\) \|\| !canEdit\(\);/);
  assert.match(script, /createButton\.disabled = !canEdit\(\) \|\| !state\.rosters;/);
  assert.match(script, /yearButton\.disabled = !canEdit\(\) \|\| !nextYear;/);
});
