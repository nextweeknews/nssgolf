function text(value){
  return String(value ?? "").trim();
}

function flatValues(values){
  return Array.isArray(values) ? values.flatMap((row) => Array.isArray(row) ? row : []) : [];
}

function columnNumber(letters){
  return [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
}

function columnLetters(number){
  let value = number;
  let letters = "";
  while(value > 0){
    value -= 1;
    letters = String.fromCharCode(65 + (value % 26)) + letters;
    value = Math.floor(value / 26);
  }
  return letters;
}

function startColumn(range){
  const letters = text(range).match(/!([A-Za-z]+)\d+/)?.[1];
  return letters ? columnNumber(letters) : 0;
}

export function actionLogTimestamp(value, locales){
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown time"
    : date.toLocaleString(locales, { dateStyle:"long", timeStyle:"short" });
}

export function actionLogCellCount(log){
  return (Array.isArray(log?.changes) ? log.changes : []).reduce((total, change) => (
    total + flatValues(change?.after).length
  ), 0);
}

export function actionLogChangeRows(change){
  const before = flatValues(change?.before);
  const after = flatValues(change?.after);
  const headers = Array.isArray(change?.headers) ? change.headers.map(text) : [];
  const count = Math.max(before.length, after.length, headers.length, 1);
  const firstColumn = startColumn(change?.range);
  const playerName = text(change?.playerName) || "Player unavailable";
  return Array.from({ length:count }, (_, index) => {
    const beforeBlank = before[index] === "" || before[index] === null || before[index] === undefined;
    const afterBlank = after[index] === "" || after[index] === null || after[index] === undefined;
    return {
      playerName,
      header:headers[index] || (firstColumn ? `Cell ${columnLetters(firstColumn + index)}` : "Changed value"),
      before:beforeBlank ? "blank" : String(before[index]),
      after:afterBlank ? "blank" : String(after[index]),
      beforeBlank,
      afterBlank,
    };
  });
}

export function addUndoChangeContext(logs){
  const list = Array.isArray(logs) ? logs : [];
  const byId = new Map(list.map((log) => [log.action_id, log]));
  return list.map((log) => {
    // Results Editor undo rows already carry the whole row before and after.
    if(log.action_type !== "undo" || log.source === "results") return log;
    const target = byId.get(log.target_action_id);
    if(!target) return log;
    const targetChanges = new Map((target.changes || []).map((change) => [change.range, change]));
    return {
      ...log,
      changes:(log.changes || []).map((change) => ({ ...targetChanges.get(change.range), ...change })),
    };
  });
}

// ---------------------------------------------------------------------------
// The site-wide list: public.list_admin_actions
// ---------------------------------------------------------------------------

export const ACTION_LOG_PAGE_SIZE = 50;

const RESULTS_ACTION_LABELS = Object.freeze({
  match_result:"Match result",
  match_games:"Games",
  stroke_rounds:"Round scores",
  entry_withdrawal:"Withdrawal",
  entry_standings:"Standings",
  match_team:"Bracket team",
  match_player:"Playoff player",
  stage_entry_added:"Player added",
  edition_status:"Status",
  edition_completion:"Completion",
  entry_team:"Team",
  player_alias:"Player mapping",
  team_details:"Team branding",
  entry_captain:"Captain",
  edition_added:"Season added",
  stage_added:"Stage added",
  stage_deleted:"Stage deleted",
  edition_deleted:"Season deleted",
  team_added:"Team added",
  team_removed:"Team removed",
  teams_imported:"Teams imported",
  championship_winner:"Winner",
  undo:"Undo",
});

const RESULTS_ROW_LABELS = Object.freeze({
  results_matches:"Match",
  results_match_games:"Game",
  results_stroke_rounds:"Round score",
  results_stage_entries:"Stage entry",
  results_entrants:"Player",
  results_editions:"Edition",
});

// Columns that say which row it is, not what changed in it.
const RESULTS_BOOKKEEPING_FIELDS = new Set(["id", "row_version", "created_at", "updated_at"]);

function isRow(value){
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBlank(value){
  return value === "" || value === null || value === undefined;
}

function valueText(value){
  if(isBlank(value)) return "blank";
  if(typeof value === "boolean") return value ? "yes" : "no";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function fieldLabel(field){
  const words = text(field).replaceAll("_", " ");
  return words ? words[0].toUpperCase() + words.slice(1) : "Value";
}

function resultsRowLabel(change, row){
  const label = RESULTS_ROW_LABELS[change?.table] ?? "Row";
  const detail = row?.display_name ?? row?.match_key ?? row?.game_number ?? row?.round_key ?? row?.label;
  return isBlank(detail) ? label : `${label} ${detail}`;
}

export function resultsActionLabel(actionType){
  return RESULTS_ACTION_LABELS[actionType] ?? "Change";
}

// One line per changed field of a Results Editor row: the fields that differ
// for an edited row, the filled fields for a row that was added or removed.
export function resultsChangeRows(change){
  const before = isRow(change?.before) ? change.before : null;
  const after = isRow(change?.after) ? change.after : null;
  if(!before && !after) return [];
  const playerName = resultsRowLabel(change, after ?? before);
  const fields = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .filter((field) => !RESULTS_BOOKKEEPING_FIELDS.has(field))
    .filter((field) => (before && after
      ? JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null)
      : !field.endsWith("_id") && !isBlank((after ?? before)[field])));
  const line = (header, beforeValue, afterValue) => ({
    playerName,
    header,
    before:valueText(beforeValue),
    after:valueText(afterValue),
    beforeBlank:isBlank(beforeValue),
    afterBlank:isBlank(afterValue),
  });
  if(!fields.length) return [line(before && after ? "No value changed" : after ? "Added" : "Removed")];
  return fields.flatMap((field) => (change.table === "results_editions" && field === "settings"
    ? championshipSettingLines(before?.settings, after?.settings, line)
    : [line(fieldLabel(field), before?.[field], after?.[field])]));
}

// A season's settings change as the championship's finalists and champion
// (the Winner boxes), by team name; any other setting as it is stored.
function championshipSettingLines(before, after, line){
  const championship = (settings) => (isRow(settings?.championship) ? settings.championship : {});
  const names = (value) => (Array.isArray(value) ? value.join(", ") : value);
  const lines = ["finalists", "champion"]
    .filter((key) => JSON.stringify(championship(before)[key] ?? null) !== JSON.stringify(championship(after)[key] ?? null))
    .map((key) => line(fieldLabel(key), names(championship(before)[key]), names(championship(after)[key])));
  const rest = (settings) => JSON.stringify({ ...settings, championship:{ ...championship(settings), finalists:null, champion:null } });
  if(rest(before) !== rest(after)) lines.push(line("Settings", before, after));
  return lines.length ? lines : [line("Settings", before, after)];
}

// What one row of the list shows, whichever log it came from.
export function describeAdminAction(log){
  const changes = Array.isArray(log?.changes) ? log.changes : [];
  if(log?.source === "results"){
    const total = Number.isInteger(log.change_count) ? log.change_count : changes.length;
    return {
      eventLabel:[text(log.event_display_name) || text(log.event_key) || "Results", text(log.edition_label)].filter(Boolean).join(" · "),
      countLabel:`${resultsActionLabel(log.action_type)} · ${total} ${total === 1 ? "row" : "rows"}`,
      summary:text(log.summary),
      changeRows:changes.flatMap(resultsChangeRows),
      hiddenChanges:Math.max(0, total - changes.length),
    };
  }
  const count = actionLogCellCount(log);
  if(log?.source === "homepage"){
    return {
      eventLabel:text(log.event_display_name) || "Homepage",
      // The order alone is "Order changed"; the playoffs or the World Cup stage make it a layout change.
      countLabel:changes.some(change => change.range !== "homepage-configuration:sections") ? "Layout changed" : "Order changed",
      summary:"",
      changeRows:changes.flatMap(actionLogChangeRows),
      hiddenChanges:0,
    };
  }
  return {
    eventLabel:text(log?.event_display_name) || text(log?.event_key) || "Unknown event",
    countLabel:`${count} ${count === 1 ? "cell" : "cells"} updated`,
    summary:"",
    changeRows:changes.flatMap(actionLogChangeRows),
    hiddenChanges:0,
  };
}

// The badge shown in place of an Undo button, if any.
export function adminActionStatus(log){
  if(log?.undone_by_action_id || log?.undone_at){
    return { label:isResultsDeletion(log) ? "Restored" : "Undone", className:"undone" };
  }
  if(log?.status === "failed") return { label:"Failed", className:"failed" };
  if(log?.status === "pending") return { label:"Pending", className:"pending" };
  // A new season keeps its log rows, so it is never removed.
  if(log?.source === "results" && log.action_type === "edition_added"){
    return { label:"Permanent", className:"", title:"A new season cannot be undone." };
  }
  if(log?.source === "results" && log.action_type !== "undo" && !log.can_undo){
    return { label:"Locked", className:"", title:"This edition is locked, so the change cannot be undone." };
  }
  // A homepage order is changed back by saving another order on the Homepage section.
  if(log?.source === "homepage"){
    return { label:"Saved", className:"", title:"Arrange the homepage again to change it back." };
  }
  if(log?.source === "sheet"){
    return { label:"Sheet edit", className:"", title:"Saved in the retired Google Sheet editor. Kept as history; it cannot be undone." };
  }
  return null;
}

// A deleted stage or season is restored by undoing its deletion.
function isResultsDeletion(log){
  return log?.source === "results" && (log.action_type === "stage_deleted" || log.action_type === "edition_deleted");
}

// Lucide archive-restore, for the Restore button.
const RESTORE_ICON = '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h2"/><path d="M20 8v11a2 2 0 0 1-2 2h-2"/><path d="m9 15 3-3 3 3"/><path d="M12 12v9"/>';

// How an action is undone: the Supabase function and the words around it.
// A deletion's undo is labelled Restore.
// Sheet-editor history has no undo, because the results no longer live there.
export function adminActionUndo(log){
  if(!log?.can_undo || (log.source === "results" && log.action_type === "edition_added")) return null;
  if(isResultsDeletion(log)){
    const what = log.action_type === "edition_deleted" ? "season" : "stage";
    return {
      rpc:"results_admin_undo",
      label:"Restore",
      icon:RESTORE_ICON,
      confirm:`Restore this ${what}? It returns to the public site and the results editor with its data${what === "stage" ? ", and the stages after it take back their numbers" : ""}.`,
      pending:`Restoring ${what}…`,
      done:`${what === "season" ? "Season" : "Stage"} restored and logged.`,
    };
  }
  if(log.source === "results"){
    return {
      rpc:"results_admin_undo",
      confirm:"Undo this results change? The values from before it will be restored in the results database.",
      pending:"Undoing results change…",
      done:"Results change undone and logged.",
    };
  }
  if(log.source === "visibility"){
    return {
      rpc:"undo_admin_visibility_action",
      confirm:"Undo this visibility change?",
      pending:"Undoing visibility change…",
      done:"Visibility change undone and logged.",
    };
  }
  if(log.source === "configuration"){
    return {
      rpc:"undo_season_configuration_action",
      confirm:"Undo this season configuration change?",
      pending:"Undoing season configuration…",
      done:"Season configuration undone and logged.",
    };
  }
  return null;
}

// One page of the list and the cursor for the page after it. The caller asks
// for one row more than a page holds to learn whether another page exists.
export function adminActionPage(rows, pageSize = ACTION_LOG_PAGE_SIZE){
  const list = Array.isArray(rows) ? rows : [];
  const logs = list.slice(0, pageSize);
  const last = logs.at(-1);
  return {
    logs,
    nextCursor:list.length > pageSize && last ? { createdAt:last.created_at, actionId:last.action_id } : null,
  };
}

export function adminActionListArguments(cursor, pageSize = ACTION_LOG_PAGE_SIZE){
  return {
    p_limit:pageSize + 1,
    p_before_created_at:cursor?.createdAt ?? null,
    p_before_action_id:cursor?.actionId ?? null,
  };
}

export function adminActionErrorMessage(error, fallback){
  return text(error?.message) || fallback;
}

// Supabase refuses with 42501 both when the session is no longer live and
// when the signed-in member is not an admin; only the first is fixed by
// signing in again.
export function adminActionNeedsSignIn(error){
  return error?.code === "42501" && text(error?.message) !== "Admin access required.";
}
