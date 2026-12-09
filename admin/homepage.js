import { buildAuthRedirectTo, createBrowserSupabaseClient } from "/auth/supabase-auth.js?v=20260817-singleton";
import { getTournamentAdminFlag } from "/admin/tournament-results-core.mjs?v=20260818-mobile-sticky-headers";
import {
  homepageSection,
  inactiveHomepageSections,
  moveHomepageSection,
  normalizeHomepageSections,
  sameHomepageSections,
} from "/homepage-sections.mjs";
import { forgetSavedHomepageSections } from "/homepage-configuration.mjs";
import { readPublishedEditions } from "/tournament-results.mjs";
import { escapeHtml } from "/ranked/table.mjs?v=c8e3e06aee57";

// The homepage's sections, arranged by dragging bars between two lists: the sections shown, top to
// bottom, and those not shown. Each change saves at once through update_homepage_configuration,
// which checks the admin and logs the change.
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
let saving = false;
let draggingKey = "";
let latestEditions = new Map();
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
  hide:'<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/>',
  show:'<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

function detail(section){
  if(section.required) return "Always shown";
  if(section.kind === "league") return "League";
  if(!latestEditions.has(section.key)) return "Tournament";
  const edition = latestEditions.get(section.key);
  return edition ? `Tournament · ${edition}` : "Tournament · nothing published yet";
}

function barHtml(key, index, active){
  const section = homepageSection(key);
  const label = escapeHtml(section.label);
  const buttons = active ? `
      <button class="homepage-bar-button" type="button" data-action="up" aria-label="Move ${label} up"${index === 0 ? " disabled" : ""}>${icon("up")}</button>
      <button class="homepage-bar-button" type="button" data-action="down" aria-label="Move ${label} down"${index === shown.length - 1 ? " disabled" : ""}>${icon("down")}</button>
      ${section.required ? "" : `<button class="homepage-bar-button" type="button" data-action="hide" aria-label="Stop showing ${label}" title="Stop showing">${icon("hide")}</button>`}`
    : `<button class="homepage-bar-button" type="button" data-action="show" aria-label="Show ${label} at the bottom of the homepage" title="Show">${icon("show")}</button>`;
  return `<li class="homepage-bar${section.required ? " is-required" : ""}" draggable="true" data-key="${key}" style="--section-color:${section.color}">
      <span class="homepage-bar-grip">${icon("grip")}</span>
      ${active ? `<span class="homepage-bar-position">${index + 1}</span>` : ""}
      <span class="homepage-bar-text"><span class="homepage-bar-label">${label}</span><span class="homepage-bar-detail">${escapeHtml(detail(section))}</span></span>
      <span class="homepage-bar-actions">${buttons}</span>
    </li>`;
}

function render(){
  activeList.innerHTML = shown.map((key, index) => barHtml(key, index, true)).join("");
  const hidden = inactiveHomepageSections(shown);
  inactiveList.innerHTML = hidden.map((key, index) => barHtml(key, index, false)).join("")
    || '<li class="homepage-list-empty">Every section is shown.</li>';
  editor.classList.toggle("is-saving", saving);
}

// Shows the new order at once, then saves it; a refused save puts back the saved order.
async function apply(next){
  if(saving || sameHomepageSections(next, shown)) return;
  const previous = saved;
  shown = next;
  saving = true;
  render();
  setStatus("Saving…");
  try{
    const { data, error } = await supabase.rpc("update_homepage_configuration", {
      p_sections:next,
      p_expected_sections:previous,
    });
    if(error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    saved = normalizeHomepageSections(row?.sections ?? next);
    shown = saved;
    forgetSavedHomepageSections();
    setStatus("Saved. The homepage shows this order now.", "success");
  }catch(error){
    shown = saved;
    setStatus(error?.message || "Unable to save the homepage sections.", "error");
  }finally{
    saving = false;
    render();
  }
}

// ----- Keyboard and button moves -----
editor.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  const key = button?.closest(".homepage-bar")?.dataset.key;
  if(!key) return;
  const index = shown.indexOf(key);
  const action = button.dataset.action;
  if(action === "up") void apply(moveHomepageSection(shown, key, index - 1));
  if(action === "down") void apply(moveHomepageSection(shown, key, index + 2));
  if(action === "hide") void apply(moveHomepageSection(shown, key, null));
  if(action === "show") void apply(moveHomepageSection(shown, key, shown.length));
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

  const { data, error } = await supabase.from("homepage_configuration").select("sections").eq("id", "current").single();
  if(error) throw error;
  saved = normalizeHomepageSections(data?.sections);
  shown = saved;
  accessPanel.hidden = true;
  editor.hidden = false;
  render();

  // Each tournament's bar names the edition the homepage would show.
  const tournaments = ["worldopen", "lightningcup", "noptational", "championship", "masters", "worldcup"];
  const editions = await Promise.all(tournaments.map((key) => readPublishedEditions(key).then((keys) => keys.at(-1) || "", () => null)));
  latestEditions = new Map(tournaments.map((key, index) => [key, editions[index]]).filter(([, edition]) => edition !== null));
  if(!saving) render();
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
