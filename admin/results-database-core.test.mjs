import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  COMPETITIONS,
  actionLabel,
  chunk,
  completionControl,
  defaultEditionKey,
  defaultStage,
  editableStages,
  editorSearch,
  gamesPayload,
  isConflictError,
  matchEditFromInputs,
  matchIsDirty,
  matchResultLabel,
  matchRows,
  matchStageModel,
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
  rpcErrorMessage,
  settledConfirmPrompt,
  settledEditionNotice,
  editionSeries,
  stageScreen,
  standingEdit,
  standingPlayers,
  strokeChanges,
  strokeStageModel,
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
    teams:[{ id:7, name:"Team Kestrel" }],
    entrants:[
      { id:1, display_name:"Ava Alpha", team_id:7 },
      { id:2, display_name:"Blake Bravo", team_id:null },
    ],
    stage_entries:[
      { id:41, stage_id:31, entrant_id:2, slot:66 },
      { id:42, stage_id:31, entrant_id:1, team_id:7, slot:5 },
      { id:43, stage_id:31, team_id:7, slot:4 },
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
  assert.deepEqual(parseEditorRoute("?competition=proleague&edition=8&stage=stage-2"), { competition:"proleague", edition:"8", stage:"stage-2" });
  assert.deepEqual(parseEditorRoute("?competition=masters&edition=../x&stage=<b>"), { competition:"masters", edition:"", stage:"" });
  assert.deepEqual(parseEditorRoute("?competition=constructor&edition=all-stars-2026"), { competition:"proleague", edition:"all-stars-2026", stage:"" });
  assert.equal(editorSearch({ competition:"superleague", edition:"7", stage:"" }), "?competition=superleague&edition=7");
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

test("the editor writes results only through the admin functions", async () => {
  const script = await readFile(new URL("./results-database.js", import.meta.url), "utf8");
  assert.doesNotMatch(script, /supabase\s*\.\s*from\(/);
  assert.doesNotMatch(script, /fetch\(/);
  assert.doesNotMatch(script, /innerHTML/);
  for(const name of [
    "results_admin_editions",
    "results_admin_edition",
    "results_admin_actions",
    "results_admin_set_stroke_rounds",
    "results_admin_add_stroke_player",
    "results_admin_set_entry_withdrawn",
    "results_admin_set_edition_status",
    "results_admin_set_edition_complete",
    "results_admin_undo",
  ]){
    assert.match(script, new RegExp(`rpc\\("${name}"`), name);
  }
  const core = await readFile(new URL("./results-database-core.mjs", import.meta.url), "utf8");
  for(const name of ["results_admin_set_match_result", "results_admin_set_match_games"]){
    assert.match(core, new RegExp(`fn:"${name}"`), name);
  }
  assert.match(script, /fn:"results_admin_set_entry_standings"/);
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

test("a completed stroke event asks before edits and offers Reopen", () => {
  const payload = settledPayload({ key:"2026", label:"2026", ordinal:2026,
    stages:[{ id:30, stage_key:"rounds", label:"Rounds", format:"stroke", sort_order:1 }] });
  payload.edition.completed_at = "2026-11-30T20:00:00Z";
  payload.edition.completion = { eligible:true, ready:true, reason:null };
  const notice = settledEditionNotice({ editions:[], payload, stageId:30 });
  assert.equal(notice.kind, "finished");
  assert.match(notice.message, /^2026 was marked complete on .+2026\.$/);
  assert.deepEqual(completionControl(payload.edition), {
    action:"reopen", label:"Reopen", enabled:true, hint:"Marked complete. Reopen it if it is still being played.",
  });
});

test("Mark complete follows the database's readiness and is hidden for match events", () => {
  assert.equal(completionControl({ completion:{ eligible:false, ready:false, reason:"Only stroke-play events are marked complete." } }), null);
  assert.equal(completionControl(null), null);
  assert.deepEqual(completionControl({ completed_at:null, completion:{ eligible:true, ready:false, reason:"Final has no scores yet." } }), {
    action:"complete", label:"Mark complete", enabled:false, hint:"Final has no scores yet.",
  });
  assert.equal(completionControl({ completed_at:null, completion:{ eligible:true, ready:true, reason:null } }).enabled, true);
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
