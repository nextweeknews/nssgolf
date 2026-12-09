import { buildAuthRedirectTo, createBrowserSupabaseClient } from "/auth/supabase-auth.js?v=20260817-singleton";
import { getTournamentAdminFlag } from "/admin/tournament-results-core.mjs?v=20260818-mobile-sticky-headers";
import {
  homepageSection,
  inactiveHomepageSections,
  moveHomepageSection,
  normalizeHomepageSections,
  sameHomepageSections,
} from "/homepage-sections.mjs";
import { forgetSavedHomepageSections, worldCupStage } from "/homepage-configuration.mjs?v=5a5dad953a1b";
import { escapeHtml } from "/ranked/table.mjs?v=33558aa9a016";

// The homepage layout on the admin dashboard: the homepage's sections as compact bars in one column,
// the sections shown (top to bottom) above a rule and those not shown, greyed out, below it. Dragging a
// bar across the rule shows or hides it. The shown Super League bar also switches its playoff matches
// on or off beneath the homepage standings, and the shown World Cup bar chooses whether the homepage shows
// the World Cup's group tables or its bracket. Each change saves at once through update_homepage_configuration, which
// checks the admin and logs the change.
const supabase = createBrowserSupabaseClient();
const embedded = new URL(globalThis.location.href).searchParams.get("embed") === "1";
const accessPanel = document.getElementById("homepageAccessPanel");
const accessSpinner = document.getElementById("homepageAccessSpinner");
const accessStatus = document.getElementById("homepageAccessStatus");
const loginButton = document.getElementById("homepageLoginBtn");
const editor = document.getElementById("homepageEditor");
const status = document.getElementById("homepageStatus");
const activeList = document.getElementById("activeSections");
const inactiveList = document.getElementById("inactiveSections");

let saved = [];
let shown = [];
// Whether the homepage's Super League section shows its playoffs, as saved and as shown here.
let savedPlayoffs = true;
let shownPlayoffs = true;
// Which World Cup stage the homepage's World Cup section shows ("groups" or "bracket"), as saved and as shown here.
let savedStage = "groups";
let shownStage = "groups";
let saving = false;
let draggingKey = "";
let messageTimer = 0;

function setStatus(message, tone = ""){
  globalThis.clearTimeout(messageTimer);
  status.textContent = message;
  status.className = `editor-dirty-count ${tone}`.trim();
  if(tone === "success") messageTimer = globalThis.setTimeout(() => setStatus(""), 3000);
}

function showAccess(message = "", tone = "", canSignIn = false, loading = false){
  editor.hidden = true;
  accessPanel.hidden = false;
  accessPanel.classList.toggle("is-loading", loading);
  accessSpinner.hidden = !loading;
  accessStatus.hidden = loading;
  loginButton.hidden = loading || !canSignIn;
  if(!loading){
    accessStatus.textContent = message;
    accessStatus.className = `editor-status ${tone}`.trim();
  }
}

const ICONS = {
  grip:'<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  up:'<path d="m18 15-6-6-6 6"/>',
  down:'<path d="m6 9 6 6 6-6"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

function barHtml(key, index, active){
  const section = homepageSection(key);
  const label = escapeHtml(section.label);
  const visibilityAction = active ? "Hide" : "Show";
  const playoffs = active && key === "superleague" ? `
      <label class="homepage-switch">
        <span class="homepage-switch-label">Playoffs</span>
        <input class="homepage-switch-input" type="checkbox" role="switch" data-setting="superLeaguePlayoffs" aria-label="Show the Super League playoffs on the homepage"${shownPlayoffs ? " checked" : ""}${saving ? " disabled" : ""} />
        <span class="homepage-switch-track" aria-hidden="true"></span>
      </label>` : "";
  const stageOption = (value, text) => `
          <label class="homepage-segment-option">
            <input class="homepage-segment-input" type="radio" name="worldCupStage" value="${value}" data-setting="worldCupStage"${shownStage === value ? " checked" : ""}${saving ? " disabled" : ""} />
            <span>${text}</span>
          </label>`;
  const stage = active && key === "worldcup" ? `
      <span class="homepage-segment" role="radiogroup" aria-label="World Cup stage on the homepage">${stageOption("groups", "Groups")}${stageOption("bracket", "Bracket")}
      </span>` : "";
  const buttons = active ? `
      <button class="homepage-bar-button" type="button" data-action="up" aria-label="Move ${label} up"${index === 0 ? " disabled" : ""}>${icon("up")}</button>
      <button class="homepage-bar-button" type="button" data-action="down" aria-label="Move ${label} down"${index === shown.length - 1 ? " disabled" : ""}>${icon("down")}</button>` : "";
  return `<li class="homepage-bar${section.required ? " is-required" : ""}" draggable="true" data-key="${key}" style="--section-color:${section.color}">
      <span class="homepage-bar-grip">${icon("grip")}</span>
      ${active ? `<span class="homepage-bar-position">${index + 1}</span>` : ""}
      <span class="homepage-bar-label">${label}</span>
      ${section.required ? "" : `<button class="homepage-visibility-action" type="button" data-action="visibility" aria-label="${visibilityAction} ${label} on homepage"${saving ? " disabled" : ""}>${visibilityAction}</button>`}
      ${playoffs}
      ${stage}
      ${buttons ? `<span class="homepage-bar-actions">${buttons}</span>` : ""}
    </li>`;
}

function render(){
  activeList.innerHTML = shown.map((key, index) => barHtml(key, index, true)).join("");
  const hidden = inactiveHomepageSections(shown);
  inactiveList.innerHTML = hidden.map((key, index) => barHtml(key, index, false)).join("");
  editor.classList.toggle("is-saving", saving);
}

// Shows the new order or setting at once, then saves it; a refused save puts back what was saved.
async function apply(next, nextPlayoffs = shownPlayoffs, nextStage = shownStage){
  if(saving || (sameHomepageSections(next, shown) && nextPlayoffs === shownPlayoffs && nextStage === shownStage)) return;
  shown = next;
  shownPlayoffs = nextPlayoffs;
  shownStage = nextStage;
  saving = true;
  render();
  setStatus("Saving…");
  try{
    const { data, error } = await supabase.rpc("update_homepage_configuration", {
      p_sections:next,
      p_super_league_playoffs_visible:nextPlayoffs,
      p_world_cup_stage:nextStage,
      p_expected_sections:saved,
      p_expected_super_league_playoffs_visible:savedPlayoffs,
      p_expected_world_cup_stage:savedStage,
    });
    if(error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    saved = normalizeHomepageSections(row?.sections ?? next);
    savedPlayoffs = row?.super_league_playoffs_visible ?? nextPlayoffs;
    savedStage = worldCupStage(row?.world_cup_stage ?? nextStage);
    shown = saved;
    shownPlayoffs = savedPlayoffs;
    shownStage = savedStage;
    forgetSavedHomepageSections();
    setStatus("Saved.", "success");
  }catch(error){
    shown = saved;
    shownPlayoffs = savedPlayoffs;
    shownStage = savedStage;
    setStatus(error?.message || "Unable to save the homepage sections.", "error");
  }finally{
    saving = false;
    render();
  }
}

// ----- Keyboard and button moves -----
editor.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  const key = button?.closest(".homepage-bar")?.dataset.key;
  if(!key) return;
  const index = shown.indexOf(key);
  const action = button.dataset.action;
  if(action === "visibility"){
    await apply(moveHomepageSection(shown, key, index < 0 ? shown.length : null));
    if(document.activeElement === document.body){
      editor.querySelector(`[data-key="${key}"] [data-action="visibility"]`)?.focus();
    }
    return;
  }
  if(action === "up") void apply(moveHomepageSection(shown, key, index - 1));
  if(action === "down") void apply(moveHomepageSection(shown, key, index + 2));
});

editor.addEventListener("change", (event) => {
  if(event.target.matches?.('input[data-setting="superLeaguePlayoffs"]')) void apply(shown, event.target.checked);
  if(event.target.matches?.('input[data-setting="worldCupStage"]:checked')) void apply(shown, shownPlayoffs, worldCupStage(event.target.value));
});

// ----- Drag and drop -----
const marker = document.createElement("li");
marker.className = "homepage-drop-marker";
marker.setAttribute("aria-hidden", "true");

// Where a drop at this height lands in the shown list: the number of bars whose middle is above it.
function dropIndex(clientY){
  const bars = [...activeList.querySelectorAll(".homepage-bar")];
  return bars.filter((bar) => {
    const rect = bar.getBoundingClientRect();
    return rect.top + rect.height / 2 < clientY;
  }).length;
}

function clearDropState(){
  marker.remove();
  activeList.classList.remove("is-drop-target");
  inactiveList.classList.remove("is-drop-target");
}

editor.addEventListener("dragstart", (event) => {
  const bar = event.target.closest?.(".homepage-bar");
  if(!bar || saving){
    event.preventDefault();
    return;
  }
  draggingKey = bar.dataset.key;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", draggingKey);
  requestAnimationFrame(() => bar.classList.add("is-dragging"));
});

editor.addEventListener("dragend", () => {
  draggingKey = "";
  editor.querySelector(".homepage-bar.is-dragging")?.classList.remove("is-dragging");
  clearDropState();
});

activeList.addEventListener("dragover", (event) => {
  if(!draggingKey) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  inactiveList.classList.remove("is-drop-target");
  activeList.classList.add("is-drop-target");
  const bars = [...activeList.querySelectorAll(".homepage-bar")];
  const index = dropIndex(event.clientY);
  activeList.insertBefore(marker, bars[index] || null);
});

inactiveList.addEventListener("dragover", (event) => {
  // The Ranked League and Shotgun Pro League are always shown.
  if(!draggingKey || homepageSection(draggingKey)?.required) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  marker.remove();
  activeList.classList.remove("is-drop-target");
  inactiveList.classList.add("is-drop-target");
});

for(const list of [activeList, inactiveList]){
  list.addEventListener("dragleave", (event) => {
    if(!list.contains(event.relatedTarget)) {
      list.classList.remove("is-drop-target");
      if(list === activeList) marker.remove();
    }
  });
}

activeList.addEventListener("drop", (event) => {
  if(!draggingKey) return;
  event.preventDefault();
  const index = dropIndex(event.clientY);
  const key = draggingKey;
  clearDropState();
  void apply(moveHomepageSection(shown, key, index));
});

inactiveList.addEventListener("drop", (event) => {
  if(!draggingKey || homepageSection(draggingKey)?.required) return;
  event.preventDefault();
  const key = draggingKey;
  clearDropState();
  void apply(moveHomepageSection(shown, key, null));
});

// ----- Loading -----
async function loadSections(){
  showAccess("", "", false, true);
  if(!embedded){
    const { data:sessionData, error:sessionError } = await supabase.auth.getSession();
    if(sessionError) throw sessionError;
    if(!sessionData?.session?.user){
      showAccess("Sign in with Discord to arrange the homepage.", "", true);
      return;
    }
    const { error:userError } = await supabase.auth.getUser();
    if(userError) throw userError;
    if(!await getTournamentAdminFlag(supabase)){
      showAccess("Admin access is required.", "error");
      return;
    }
  }

  const { data, error } = await supabase.from("homepage_configuration")
    .select("sections,super_league_playoffs_visible,world_cup_stage").eq("id", "current").single();
  if(error) throw error;
  saved = normalizeHomepageSections(data?.sections);
  shown = saved;
  savedPlayoffs = data?.super_league_playoffs_visible !== false;
  shownPlayoffs = savedPlayoffs;
  savedStage = worldCupStage(data?.world_cup_stage);
  shownStage = savedStage;
  accessPanel.hidden = true;
  editor.hidden = false;
  render();
}

loginButton.addEventListener("click", async () => {
  loginButton.disabled = true;
  const { error } = await supabase.auth.signInWithOAuth({
    provider:"discord",
    options:{ redirectTo:buildAuthRedirectTo(globalThis.location.href) },
  });
  if(error){
    loginButton.disabled = false;
    showAccess(error.message || "Unable to start Discord sign-in.", "error", true);
  }
});

loadSections().catch((error) => {
  showAccess(error?.message || "Unable to load the homepage sections.", "error", true);
});
