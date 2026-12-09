import { buildAuthRedirectTo, createBrowserSupabaseClient } from "/auth/supabase-auth.js?v=20260817-singleton";
import {
  actionLogTimestamp,
  addUndoChangeContext,
  adminActionErrorMessage,
  adminActionListArguments,
  adminActionNeedsSignIn,
  adminActionPage,
  adminActionStatus,
  adminActionUndo,
  describeAdminAction,
} from "/admin/action-logs-core.mjs?v=22c426d7e7e3";
import { forgetSavedSeasonConfiguration } from "/season-configuration-loader.mjs";
import { RESULT_EVENTS } from "/admin/dashboard-core.mjs?v=20261209-homepage";

// Every admin action is read from, and undone in, Supabase: the Results
// Editor's log, visibility changes and season configuration.
const supabase = createBrowserSupabaseClient();

const accessPanel = document.getElementById("logsAccessPanel");
const accessSpinner = document.getElementById("logsAccessSpinner");
const accessStatus = document.getElementById("logsAccessStatus");
const loginButton = document.getElementById("logsLoginBtn");
const logsPanel = document.getElementById("logsPanel");
const logsStatus = document.getElementById("logsStatus");
const logsList = document.getElementById("actionLogList");
const pagination = document.getElementById("actionLogPagination");
const previousPageButton = document.getElementById("actionLogPrevious");
const pageLabel = document.getElementById("actionLogPage");
const nextPageButton = document.getElementById("actionLogNext");

let busy = false;
let loadingLogs = false;
let pageIndex = 0;
let pageCursors = [null];
let nextCursor = null;
let currentLogCount = 0;
let currentLogs = new Map();
let actorProfiles = new Map();
// Event colours follow the site sidebar (site-theme.css tokens), with the dashboard colour as a fallback.
const EVENT_THEME_TOKENS = {
  proleague:"--c-pro",
  superleague:"--c-super",
  worldopen:"--c-worldopen",
  lightningcup:"--c-lightning",
  noptational:"--c-noptational",
  championship:"--c-championship",
  masters:"--c-masters",
  worldcup:"--c-worldcup",
};
const eventColors = new Map([
  ...RESULT_EVENTS.map((event) => [event.key, EVENT_THEME_TOKENS[event.key] ? `var(${EVENT_THEME_TOKENS[event.key]},${event.color})` : event.color]),
  ["championship-qualifiers", "var(--c-championship,#bef264)"],
  ["gpi", "var(--c-gpi,#7dd3fc)"],
  ["global-ranks", "var(--c-ranked,#c4b5fd)"],
  ["season-configuration", "var(--text-2,#7dd3fc)"],
  ["homepage-configuration", "var(--text-2,#7dd3fc)"],
]);

function setStatus(element, message, tone = ""){
  element.textContent = message || "";
  element.className = `editor-status ${tone}`.trim();
}

function actionButtonContent(iconPaths, label){
  return `<svg class="editor-button-icon" viewBox="0 0 24 24" aria-hidden="true">${iconPaths}</svg><span class="editor-button-label">${label}</span>`;
}

function renderPagination(){
  pagination.hidden = currentLogCount === 0 || (pageIndex === 0 && !nextCursor);
  pageLabel.textContent = `Page ${pageIndex + 1}`;
  previousPageButton.disabled = loadingLogs || pageIndex === 0;
  nextPageButton.disabled = loadingLogs || !nextCursor;
}

function showAccess(message = "", tone = "", canSignIn = false, loading = false){
  logsPanel.hidden = true;
  accessPanel.hidden = false;
  accessPanel.classList.toggle("is-loading", loading);
  accessSpinner.hidden = !loading;
  accessStatus.hidden = loading;
  loginButton.hidden = loading || !canSignIn;
  if(!loading) setStatus(accessStatus, message, tone);
}

async function requireSession(){
  const { data, error } = await supabase.auth.getSession();
  if(error || !data?.session?.access_token) throw new Error("Your session has expired. Sign in again.");
}

function actionChange(change){
  const row = document.createElement("div");
  row.className = "action-change";
  const player = document.createElement("span");
  player.className = "action-change-player";
  player.textContent = change.playerName;
  const header = document.createElement("span");
  header.className = "action-change-header";
  header.textContent = change.header;
  const values = document.createElement("span");
  values.className = "action-change-values";
  const before = document.createElement("span");
  before.className = `action-change-value before${change.beforeBlank ? " is-blank" : ""}`;
  before.textContent = change.before;
  const arrow = document.createElement("span");
  arrow.className = "action-change-arrow";
  arrow.textContent = "→";
  const after = document.createElement("span");
  after.className = `action-change-value after${change.afterBlank ? " is-blank" : ""}`;
  after.textContent = change.after;
  values.append(before, arrow, after);
  row.append(player, header, values);
  return row;
}

async function loadActorProfiles(logs){
  const ids = [...new Set(logs.map((log) => String(log.actor_discord_user_id || "").trim()).filter(Boolean))];
  if(!ids.length) return new Map();
  const { data, error } = await supabase
    .from("discord_guild_members")
    .select("discord_user_id,display_name,avatar_url,server_avatar_url,is_current_member,updated_at")
    .in("discord_user_id", ids)
    .order("is_current_member", { ascending:false })
    .order("updated_at", { ascending:false });
  if(error){
    console.warn("Unable to load action-log admin profiles.", error);
    return new Map();
  }
  const profiles = new Map();
  (data || []).forEach((profile) => {
    const id = String(profile.discord_user_id || "");
    if(id && !profiles.has(id)) profiles.set(id, profile);
  });
  return profiles;
}

function actionCard(log){
  const card = document.createElement("article");
  card.className = "action-log-card";

  const row = document.createElement("div");
  row.className = "action-log-row";
  const timestamp = document.createElement("time");
  timestamp.className = "action-log-time";
  timestamp.dateTime = log.created_at || "";
  timestamp.textContent = actionLogTimestamp(log.created_at);

  const profile = actorProfiles.get(String(log.actor_discord_user_id || ""));
  const actor = document.createElement("div");
  actor.className = "action-log-actor";
  const avatarUrl = profile?.server_avatar_url || profile?.avatar_url || "";
  if(avatarUrl){
    const avatar = document.createElement("img");
    avatar.className = "action-log-avatar";
    avatar.src = avatarUrl;
    avatar.alt = "";
    avatar.loading = "lazy";
    actor.appendChild(avatar);
  }else{
    const fallback = document.createElement("span");
    fallback.className = "action-log-avatar-fallback";
    fallback.textContent = (profile?.display_name || log.actor_username || "?").trim().slice(0, 1).toUpperCase();
    actor.appendChild(fallback);
  }
  const actorName = document.createElement("span");
  actorName.textContent = profile?.display_name || log.actor_username || "Unknown admin";
  actor.appendChild(actorName);

  const description = describeAdminAction(log);
  const eventName = document.createElement("span");
  eventName.className = "action-log-event";
  eventName.style.setProperty("--action-event-color", eventColors.get(log.event_key) || "var(--text,#e8edf5)");
  eventName.textContent = description.eventLabel;

  const cellCount = document.createElement("span");
  cellCount.className = "action-log-cell-count";
  cellCount.textContent = description.countLabel;

  const actions = document.createElement("div");
  actions.className = "action-log-actions";
  const status = adminActionStatus(log);

  const changesId = `action-log-changes-${log.action_id}`;
  const viewChanges = document.createElement("button");
  viewChanges.className = "editor-button action-log-toggle";
  viewChanges.type = "button";
  viewChanges.innerHTML = actionButtonContent('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>', "View");
  viewChanges.title = "View changes";
  viewChanges.setAttribute("aria-label", "View changes");
  viewChanges.dataset.toggleChanges = "";
  viewChanges.setAttribute("aria-expanded", "false");
  viewChanges.setAttribute("aria-controls", changesId);
  actions.appendChild(viewChanges);
  if(status){
    const badge = document.createElement("span");
    badge.className = `action-log-status ${status.className}`.trim();
    badge.textContent = status.label;
    if(status.title) badge.title = status.title;
    actions.appendChild(badge);
  }else if(adminActionUndo(log)){
    const { label = "Undo", icon = '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>' } = adminActionUndo(log);
    const undo = document.createElement("button");
    undo.className = "editor-button action-log-undo";
    undo.type = "button";
    undo.innerHTML = actionButtonContent(icon, label);
    undo.title = label;
    undo.setAttribute("aria-label", label);
    undo.dataset.undoActionId = log.action_id;
    undo.disabled = busy;
    actions.appendChild(undo);
  }
  row.append(timestamp, actor, eventName, cellCount, actions);
  card.appendChild(row);

  if(description.summary){
    const summary = document.createElement("p");
    summary.className = "action-log-summary";
    summary.textContent = description.summary;
    card.appendChild(summary);
  }

  const details = document.createElement("div");
  details.className = "action-log-changes";
  details.id = changesId;
  details.hidden = true;
  const changeList = document.createElement("div");
  changeList.className = "action-change-list";
  changeList.replaceChildren(...description.changeRows.map(actionChange));
  details.appendChild(changeList);
  if(description.hiddenChanges){
    const more = document.createElement("p");
    more.className = "action-log-summary";
    more.textContent = `And ${description.hiddenChanges} more ${description.hiddenChanges === 1 ? "row" : "rows"} in this save.`;
    details.appendChild(more);
  }
  card.appendChild(details);

  if(log.error_message){
    const error = document.createElement("p");
    error.className = "action-log-error";
    error.textContent = log.error_message;
    card.appendChild(error);
  }
  return card;
}

async function loadLogs(cursor = pageCursors[pageIndex] ?? null, targetPage = pageIndex){
  const initialLoad = logsPanel.hidden;
  loadingLogs = true;
  if(initialLoad) showAccess("", "", false, true);
  else setStatus(logsStatus, "Loading action logs…");
  renderPagination();
  try{
    await requireSession();
    const { data, error } = await supabase.rpc("list_admin_actions", adminActionListArguments(cursor));
    if(error){
      const message = adminActionErrorMessage(error, "Unable to load admin action logs.");
      if(initialLoad) showAccess(message, "error", adminActionNeedsSignIn(error));
      else setStatus(logsStatus, message, "error");
      return false;
    }

    const page = adminActionPage(data);
    const logs = addUndoChangeContext(page.logs);
    actorProfiles = await loadActorProfiles(logs);
    pageIndex = targetPage;
    pageCursors[pageIndex] = cursor;
    nextCursor = page.nextCursor;
    pageCursors.length = pageIndex + 1;
    if(nextCursor) pageCursors.push(nextCursor);
    currentLogCount = logs.length;
    currentLogs = new Map(logs.map((log) => [log.action_id, log]));
    accessPanel.hidden = true;
    logsPanel.hidden = false;
    logsList.replaceChildren(...logs.map(actionCard));
    if(!logs.length){
      const empty = document.createElement("p");
      empty.className = "action-log-empty";
      empty.textContent = "No admin actions have been logged yet.";
      logsList.appendChild(empty);
    }
    setStatus(logsStatus, "");
    return true;
  }catch(error){
    const message = error?.message || "Unable to load admin action logs.";
    if(initialLoad) showAccess(message, "error", true);
    else setStatus(logsStatus, message, "error");
    return false;
  }finally{
    loadingLogs = false;
    renderPagination();
  }
}

previousPageButton.addEventListener("click", () => {
  if(loadingLogs || pageIndex === 0) return;
  void loadLogs(pageCursors[pageIndex - 1], pageIndex - 1);
});

nextPageButton.addEventListener("click", () => {
  if(loadingLogs || !nextCursor) return;
  void loadLogs(nextCursor, pageIndex + 1);
});

logsList.addEventListener("click", async (event) => {
  const toggle = event.target.closest("button[data-toggle-changes]");
  if(toggle){
    const details = document.getElementById(toggle.getAttribute("aria-controls"));
    if(!details) return;
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!expanded));
    const label = expanded ? "View" : "Hide";
    toggle.querySelector(".editor-button-label").textContent = label;
    toggle.title = `${label} changes`;
    toggle.setAttribute("aria-label", `${label} changes`);
    details.hidden = expanded;
    return;
  }
  const button = event.target.closest("button[data-undo-action-id]");
  if(!button || busy) return;
  const undo = adminActionUndo(currentLogs.get(button.dataset.undoActionId));
  if(!undo || !globalThis.confirm(undo.confirm)) return;

  busy = true;
  logsList.querySelectorAll("button[data-undo-action-id]").forEach((item) => { item.disabled = true; });
  setStatus(logsStatus, undo.pending);
  try{
    await requireSession();
    const { error } = await supabase.rpc(undo.rpc, { p_action_id:button.dataset.undoActionId });
    if(error) throw new Error(adminActionErrorMessage(error, "Unable to undo this admin action."));
    if(undo.rpc === "undo_season_configuration_action") forgetSavedSeasonConfiguration();
    await loadLogs(pageCursors[pageIndex], pageIndex);
    setStatus(logsStatus, undo.done, "success");
  }catch(error){
    setStatus(logsStatus, error?.message || "Unable to undo this admin action.", "error");
  }finally{
    busy = false;
    logsList.querySelectorAll("button[data-undo-action-id]").forEach((item) => { item.disabled = false; });
  }
});

loginButton.addEventListener("click", async () => {
  loginButton.disabled = true;
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "discord",
    options: { redirectTo: buildAuthRedirectTo(globalThis.location.href) },
  });
  if(error){
    loginButton.disabled = false;
    setStatus(accessStatus, error.message || "Unable to start Discord sign-in.", "error");
  }
});

void loadLogs();
