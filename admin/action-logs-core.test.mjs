import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  ACTION_LOG_PAGE_SIZE,
  addUndoChangeContext,
  adminActionErrorMessage,
  adminActionListArguments,
  adminActionNeedsSignIn,
  adminActionPage,
  adminActionStatus,
  adminActionUndo,
  describeAdminAction,
  resultsActionLabel,
  resultsChangeRows,
} from "./action-logs-core.mjs";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

const resultsLog = (overrides = {}) => ({
  action_id:"a1",
  source:"results",
  action_type:"match_result",
  status:"succeeded",
  event_key:"superleague",
  event_display_name:"Super League",
  edition_label:"Season 7",
  summary:"Ava Alpha beat Blake Bravo 2-1",
  changes:[{
    table:"results_matches",
    id:11,
    before:{ id:11, row_version:4, match_key:"d1-ab", status:"pending", winner_side:null, updated_at:"2026-12-01" },
    after:{ id:11, row_version:5, match_key:"d1-ab", status:"played", winner_side:"a", updated_at:"2026-12-07" },
  }],
  change_count:1,
  can_undo:true,
  ...overrides,
});

test("a Results Editor action shows its event, edition, summary and changed fields", () => {
  assert.deepEqual(describeAdminAction(resultsLog()), {
    eventLabel:"Super League · Season 7",
    countLabel:"Match result · 1 row",
    summary:"Ava Alpha beat Blake Bravo 2-1",
    changeRows:[
      { playerName:"Match d1-ab", header:"Status", before:"pending", after:"played", beforeBlank:false, afterBlank:false },
      { playerName:"Match d1-ab", header:"Winner side", before:"blank", after:"a", beforeBlank:true, afterBlank:false },
    ],
    hiddenChanges:0,
  });
  assert.equal(resultsActionLabel("stroke_rounds"), "Round scores");
  assert.equal(resultsActionLabel("something_new"), "Change");
});

test("added, removed and unchanged Results Editor rows are described without bookkeeping columns", () => {
  assert.deepEqual(resultsChangeRows({
    table:"results_match_games",
    id:21,
    before:null,
    after:{ id:21, match_id:11, row_version:9, game_number:2, score_a:-3, score_b:0, note:null },
  }), [
    { playerName:"Game 2", header:"Game number", before:"blank", after:"2", beforeBlank:true, afterBlank:false },
    { playerName:"Game 2", header:"Score a", before:"blank", after:"-3", beforeBlank:true, afterBlank:false },
    { playerName:"Game 2", header:"Score b", before:"blank", after:"0", beforeBlank:true, afterBlank:false },
  ]);
  assert.deepEqual(resultsChangeRows({
    table:"results_stage_entries",
    id:5,
    before:{ id:5, entrant_id:3, withdrawn:true },
    after:null,
  }), [
    { playerName:"Stage entry", header:"Withdrawn", before:"yes", after:"blank", beforeBlank:false, afterBlank:true },
  ]);
  assert.deepEqual(resultsChangeRows({
    table:"results_matches",
    id:11,
    before:{ id:11, row_version:1, match_key:"q1" },
    after:{ id:11, row_version:2, match_key:"q1" },
  }), [
    { playerName:"Match q1", header:"No value changed", before:"blank", after:"blank", beforeBlank:true, afterBlank:true },
  ]);
  assert.deepEqual(resultsChangeRows({ table:"results_matches", id:1 }), []);
});

test("a long Results Editor save says how many rows are not listed", () => {
  const description = describeAdminAction(resultsLog({
    action_type:"stroke_rounds",
    change_count:30,
    changes:Array.from({ length:25 }, (_, index) => ({
      table:"results_stroke_rounds",
      id:index + 1,
      before:null,
      after:{ id:index + 1, round_key:`1-${index + 1}`, score:-1 },
    })),
  }));
  assert.equal(description.countLabel, "Round scores · 30 rows");
  assert.equal(description.changeRows.length, 50);
  assert.equal(description.hiddenChanges, 5);
});

test("sheet, visibility and configuration rows keep their cell description", () => {
  const description = describeAdminAction({
    source:"sheet",
    event_key:"worldopen",
    event_display_name:"World Open",
    changes:[{ range:"Results!C4:D4", before:[["1", "2"]], after:[["3", "2"]], playerName:"Ava Alpha", headers:["R1", "R2"] }],
  });
  assert.equal(description.eventLabel, "World Open");
  assert.equal(description.countLabel, "2 cells updated");
  assert.equal(description.summary, "");
  assert.equal(description.hiddenChanges, 0);
  assert.ok(description.changeRows.length >= 1);
  assert.equal(description.changeRows[0].playerName, "Ava Alpha");
  assert.equal(describeAdminAction({ source:"configuration", changes:[] }).eventLabel, "Unknown event");
});

test("a homepage section order is described as one change and cannot be undone", () => {
  const log = {
    source:"homepage",
    event_key:"homepage-configuration",
    event_display_name:"Homepage",
    can_undo:false,
    changes:[{ range:"homepage-configuration:sections", before:[["Ranked League, Shotgun Pro League"]], after:[["Ranked League, World Cup, Shotgun Pro League"]], playerName:"Homepage", headers:["Sections"] }],
  };
  const description = describeAdminAction(log);
  assert.equal(description.eventLabel, "Homepage");
  assert.equal(description.countLabel, "Order changed");
  assert.equal(description.changeRows[0].playerName, "Homepage");
  assert.equal(adminActionStatus(log).label, "Saved");

  const stage = { range:"homepage-configuration:world-cup-stage", before:[["Groups"]], after:[["Bracket"]], playerName:"Homepage", headers:["World Cup stage"] };
  assert.equal(describeAdminAction({ ...log, changes:[stage] }).countLabel, "Layout changed");
  assert.equal(describeAdminAction({ ...log, changes:[...log.changes, stage] }).changeRows.length, 2);
});

test("a deleted stage or season is restored from its log", () => {
  for(const action_type of ["stage_deleted", "edition_deleted"]){
    const undo = adminActionUndo(resultsLog({ action_type }));
    assert.equal(undo.rpc, "results_admin_undo");
    assert.equal(undo.label, "Restore");
    assert.match(undo.icon, /<rect/);
    assert.match(undo.confirm, /^Restore this (stage|season)\?/);
    assert.equal(adminActionStatus(resultsLog({ action_type, undone_by_action_id:"x" })).label, "Restored");
  }
  assert.equal(adminActionUndo(resultsLog()).label, undefined);
  assert.equal(adminActionStatus(resultsLog({ undone_by_action_id:"x" })).label, "Undone");
});

test("each log is undone by its own Supabase function, and sheet history by none", () => {
  assert.equal(adminActionUndo(resultsLog()).rpc, "results_admin_undo");
  assert.equal(adminActionUndo({ source:"visibility", can_undo:true }).rpc, "undo_admin_visibility_action");
  assert.equal(adminActionUndo({ source:"configuration", can_undo:true }).rpc, "undo_season_configuration_action");
  assert.equal(adminActionUndo({ source:"sheet", can_undo:true }), null);
  assert.equal(adminActionUndo(resultsLog({ can_undo:false })), null);
  assert.equal(adminActionUndo(null), null);
  for(const source of ["results", "visibility", "configuration"]){
    const undo = adminActionUndo({ source, can_undo:true });
    assert.doesNotMatch(`${undo.confirm} ${undo.pending} ${undo.done}`, /sheet/i);
  }
});

test("the badge names why a row has no undo", () => {
  assert.equal(adminActionStatus(resultsLog()), null);
  assert.equal(adminActionStatus(resultsLog({ can_undo:false, undone_by_action_id:"a2" })).label, "Undone");
  assert.equal(adminActionStatus(resultsLog({ can_undo:false })).label, "Locked");
  // A new season can never be undone, whatever the list says.
  assert.equal(adminActionStatus(resultsLog({ action_type:"edition_added", can_undo:true })).label, "Permanent");
  assert.equal(adminActionUndo(resultsLog({ action_type:"edition_added", can_undo:true })), null);
  assert.equal(adminActionStatus(resultsLog({ action_type:"undo", can_undo:false })), null);
  assert.equal(adminActionStatus({ source:"sheet", status:"succeeded", can_undo:false }).label, "Sheet edit");
  assert.equal(adminActionStatus({ source:"sheet", status:"failed", can_undo:false }).label, "Failed");
  assert.equal(adminActionStatus({ source:"sheet", status:"pending", can_undo:false }).label, "Pending");
  assert.equal(adminActionStatus({ source:"visibility", status:"succeeded", can_undo:true }), null);
});

test("a page asks for one row more than it shows and continues from its last row", () => {
  assert.deepEqual(adminActionListArguments(null), {
    p_limit:ACTION_LOG_PAGE_SIZE + 1,
    p_before_created_at:null,
    p_before_action_id:null,
  });
  assert.deepEqual(adminActionListArguments({ createdAt:"2026-12-07T10:00:00+00:00", actionId:"a9" }, 2), {
    p_limit:3,
    p_before_created_at:"2026-12-07T10:00:00+00:00",
    p_before_action_id:"a9",
  });
  const rows = [1, 2, 3].map((n) => ({ action_id:`a${n}`, created_at:`2026-12-0${n}T00:00:00+00:00` }));
  assert.deepEqual(adminActionPage(rows, 2), {
    logs:rows.slice(0, 2),
    nextCursor:{ createdAt:"2026-12-02T00:00:00+00:00", actionId:"a2" },
  });
  assert.deepEqual(adminActionPage(rows.slice(0, 2), 2), { logs:rows.slice(0, 2), nextCursor:null });
  assert.deepEqual(adminActionPage(null), { logs:[], nextCursor:null });
});

test("only a lost session offers sign-in again", () => {
  assert.equal(adminActionNeedsSignIn({ code:"42501", message:"A live Discord session is required." }), true);
  assert.equal(adminActionNeedsSignIn({ code:"42501", message:"Admin access required." }), false);
  assert.equal(adminActionNeedsSignIn({ code:"22023", message:"Log cursor is incomplete." }), false);
  assert.equal(adminActionErrorMessage({ message:"Admin access required." }, "fallback"), "Admin access required.");
  assert.equal(adminActionErrorMessage({}, "fallback"), "fallback");
});

test("a Results Editor undo keeps its own rows when its target is on the page", () => {
  const target = resultsLog({ action_id:"a1" });
  const undo = resultsLog({ action_id:"a2", action_type:"undo", target_action_id:"a1", changes:[{ table:"results_matches", id:11, before:{ status:"played" }, after:{ status:"pending" } }] });
  assert.deepEqual(addUndoChangeContext([undo, target])[0], undo);
});

test("shows a championship winner as its finalists and champion, by team name", () => {
  const rows = resultsChangeRows({
    table:"results_editions", id:2,
    before:{ id:2, settings:{ championship:{ qualified:[], finalists:["Blue"], champion:null } } },
    after:{ id:2, settings:{ championship:{ qualified:[], finalists:["Blue", "Red"], champion:"Red" } } },
  });
  assert.deepEqual(rows.map((row) => [row.header, row.before, row.after]), [
    ["Finalists", "Blue", "Blue, Red"],
    ["Champion", "blank", "Red"],
  ]);
});

test("the Action Logs page reads and undoes in Supabase only", async () => {
  const [script, page] = await Promise.all([read("./action-logs.js"), read("./action-logs.html")]);
  assert.match(script, /supabase\.rpc\("list_admin_actions"/);
  assert.match(script, /supabase\.rpc\(undo\.rpc, \{ p_action_id:/);
  assert.doesNotMatch(script, /workers\.dev|tournament-action-logs|Google Sheets|fetch\(/);

  // The page loads the script by a tag that changes with the script.
  const hash = createHash("sha256").update(script).digest("hex").slice(0, 12);
  assert.ok(page.includes(`/admin/action-logs.js?v=${hash}`), `action-logs.html should load action-logs.js?v=${hash}`);
});
