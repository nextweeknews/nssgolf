import { buildAuthRedirectTo, createBrowserSupabaseClient } from "/auth/supabase-auth.js?v=20260817-singleton";
import { getTournamentAdminFlag, playerFilterBackspaceState } from "/admin/tournament-results-core.mjs?v=20260818-mobile-sticky-headers";
import { teamLogoUrl, teamStyleOf } from "/proleague/team-presentation.mjs?v=20261208-team-brands";
import { SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON, SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE, SUPER_LEAGUE_SEASON } from "/config.js?v=20261208-nssr-season";
import {
  COMPETITIONS,
  PLAYER_NAME_LIMIT,
  aliasIdentities,
  applyIdentityNames,
  entrantIdentities,
  chunk,
  defaultEditionKey,
  defaultStage,
  editableStages,
  editorSearch,
  formatScore,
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
  rowMatchesPlayerFilter,
  orderedMatchDrafts,
  saveMatchDraft,
  saveResultCalls,
  rpcErrorMessage,
  settledConfirmPrompt,
  settledEditionNotice,
  sortStrokePlayers,
  strokeDefaultSections,
  strokeStandings,
  stageScreen,
  standingEdit,
  standingPlayers,
  strokeChanges,
  strokeStageModel,
  isNumberedSeason,
  nextSeasonNumber,
  deleteTarget,
  stageAddOptions,
  teamImportSummary,
  teamStageKind,
  championshipBracket,
  championshipTeamChoices,
  isChampionshipStage,
  strokeGroupTotals,
  rankMemberMatches,
  newPlayerRows,
  newPlayerSaves,
  newPlayerId,
  joinNames,
  playerSlotOptions,
  teamSlotLocked,
  teamSlotOptions,
  worldCupRosterTeams,
  worldCupRosterPlaces,
  worldCupTeamDraftErrors,
  nextWorldCupTeamName,
  nextWorldCupYear,
  sortWorldCupCountries,
} from "/admin/results-database-core.mjs?v=bc351050a6d8";
import { WORLD_CUP_COUNTRIES, worldCupFlagCodeForTeam } from "/worldcup-data.js?v=20261209-worldcup-2026";

const supabase = createBrowserSupabaseClient();
const embedded = new URL(globalThis.location.href).searchParams.get("embed") === "1";
const $ = (id) => document.getElementById(id);
const accessPanel = $("resultsAccessPanel");
const accessSpinner = $("resultsAccessSpinner");
const accessStatus = $("resultsAccessStatus");
const loginButton = $("resultsLoginBtn");
const editorPanel = $("editorPanel");
const title = $("resultsTitle");
const dirtyCountLabel = $("resultsDirtyCount");
const cancelButton = $("resultsCancelBtn");
const saveButton = $("resultsSaveBtn");
const playerFilterField = $("resultsPlayerFilterField");
const playerFilterEntry = $("resultsPlayerFilterEntry");
const playerFilterChips = $("resultsPlayerFilterChips");
const playerFilterInput = $("resultsPlayerFilterInput");
const playerFilterOptions = $("resultsPlayerFilterOptions");
const playerFilterClear = $("resultsPlayerFilterClear");
const importDialog = $("resultsImportDialog");
const teamDialog = $("resultsTeamDialog");
const brandDialog = $("resultsBrandDialog");
const brandForm = $("resultsBrandForm");
const brandTitle = $("resultsBrandTitle");
const brandNotice = $("resultsBrandNotice");
const brandDrop = $("resultsBrandDrop");
const brandLogoEmptyText = $("resultsBrandLogoEmptyText");
const brandPreview = $("resultsBrandPreview");
const brandPreviewLogo = $("resultsBrandPreviewLogo");
const brandPreviewName = $("resultsBrandPreviewName");
const brandLogo = $("resultsBrandLogo");
const brandLogoEmpty = $("resultsBrandLogoEmpty");
const brandLogoInput = $("resultsBrandLogoInput");
const brandLogoRemove = $("resultsBrandLogoRemove");
const brandColorsOn = $("resultsBrandColorsOn");
const brandColors = $("resultsBrandColors");
const brandBgInput = $("resultsBrandBgInput");
const brandFgInput = $("resultsBrandFgInput");
const brandBgSwatch = $("resultsBrandBgSwatch");
const brandFgSwatch = $("resultsBrandFgSwatch");
const brandError = $("resultsBrandError");
const brandSave = $("resultsBrandSave");
const rosterDialog = $("resultsRosterDialog");
const rosterTitle = $("resultsRosterTitle");
const rosterList = $("resultsRosterList");
const rosterSearch = $("resultsRosterSearch");
const rosterResults = $("resultsRosterResults");
const rosterError = $("resultsRosterError");
const teamTitle = $("resultsTeamTitle");
const teamOptions = $("resultsTeamOptions");
const importCopy = $("resultsImportCopy");
const importList = $("resultsImportList");
const importSkipped = $("resultsImportSkipped");
const brandNameInput = $("resultsBrandNameInput");
const stageDialog = $("resultsStageDialog");
const stageRegular = $("resultsStageRegular");
const stageRegularOption = $("resultsStageRegularOption");
const stageRegularLabel = $("resultsStageRegularLabel");
const stageChampionship = $("resultsStageChampionship");
const stageChampionshipOption = $("resultsStageChampionshipOption");
const stageConfirm = $("resultsStageConfirm");
const deleteDialog = $("resultsDeleteDialog");
const deleteTitle = $("resultsDeleteTitle");
const deleteCopy = $("resultsDeleteCopy");
const deleteInput = $("resultsDeleteInput");
const deleteConfirm = $("resultsDeleteConfirm");
const editionLabel = $("resultsEditionLabel");
const editionSelect = $("resultsEditionSelect");
const stageSelect = $("resultsStageSelect");
const stageField = $("resultsStageField");
const messageLine = $("resultsMessage");
const tables = $("resultsTables");
const playerFilter = $("resultsPlayerFilter");
const viewTabs = $("resultsViewTabs");
const wcTeamDialog = $("resultsWcTeamDialog");
const wcTeamForm = $("resultsWcTeamForm");
const wcTeamCopy = $("resultsWcTeamCopy");
const wcTeamCountry = $("resultsWcTeamCountry");
const wcTeamFlag = $("resultsWcTeamFlag");
const wcTeamName = $("resultsWcTeamName");
const wcTeamError = $("resultsWcTeamError");
const wcTeamSave = $("resultsWcTeamSave");
const wcTeamPlayerSlots = [...wcTeamDialog.querySelectorAll("[data-wc-player]")];

// The season and stage being played, from Season Configuration, so a league
// opens on its current results.
const proLeagueStage = String(SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE ?? "").trim().toLowerCase();
const CURRENT_PERIODS = {
  proleague:{
    edition:String(SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON ?? "").trim(),
    stage:/^\d+$/.test(proLeagueStage) ? `stage-${proLeagueStage}` : proLeagueStage,
  },
  superleague:{ edition:String(SUPER_LEAGUE_SEASON ?? "").replace(/^Season\s+/i, "").trim(), stage:"regular" },
};

const state = {
  route:parseEditorRoute(globalThis.location.search),
  editions:[],
  payload:null,
  stageId:null,
  screen:"",
  model:null,
  matchEdits:new Map(),
  standingEdits:new Map(),
  strokeEdits:new Map(),
  rowErrors:new Map(),
  notice:null,
  busy:false,
  // Discord identities of this edition's entrants, by entrant id.
  identities:new Map(),
  sort:null,
  // Chip filter: lowercased name -> name as shown.
  selectedPlayers:new Map(),
  armedPlayerFilter:"",
  filterNames:new Map(),
  importPlan:null,
  // The Rosters tab of a World Cup year: its teams, or null until loaded.
  rosters:null,
  // New players: server members chosen in the player filter who are not in
  // the stage, by Discord user id. Each has a row until changes are saved.
  newMembers:new Map(),
};

const DEFAULT_AVATAR = "/logos/golf.png";

// ---------------------------------------------------------------------------
// Small DOM helpers (text only; nothing from the database is parsed as HTML)
// ---------------------------------------------------------------------------

function element(tag, { className = "", text = "", attrs = {} } = {}, children = []){
  const node = document.createElement(tag);
  if(className) node.className = className;
  if(text !== "") node.textContent = text;
  Object.entries(attrs).forEach(([key, value]) => {
    if(value === false || value === null || value === undefined) return;
    node.setAttribute(key, value === true ? "" : String(value));
  });
  children.forEach((child) => child && node.append(child));
  return node;
}

function option(value, label, selected = false){
  const node = element("option", { text:label, attrs:{ value } });
  node.selected = selected;
  return node;
}

function setMessage(text, tone = ""){
  messageLine.textContent = text;
  messageLine.className = `editor-status ${tone}`.trim();
  messageLine.hidden = !text;
  // The roster dialog covers the page, so it repeats a refusal of its own changes.
  if(rosterDialog.open){
    rosterError.textContent = tone === "error" ? text : "";
    rosterError.hidden = tone !== "error";
  }
}

function showAccess(message = "", tone = "", canSignIn = false, loading = false){
  editorPanel.hidden = true;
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

function dirtyCount(){
  return state.matchEdits.size + state.standingEdits.size + state.strokeEdits.size
    // A team chosen for a new player is saved with the other changes.
    + [...state.newMembers.values()].filter((member) => member.teamId).length;
}

function canEdit(){
  return state.payload?.edition?.can_edit === true;
}

// The development views of production (`dev:live`, `dev:owner`) render exactly as production
// does. Their relay refuses every write, so a change there fails with the relay's error.

let savedNotice = false;
let savedNoticeTimer = 0;

// Shows "Changes saved" beside Save for a moment after a save succeeds.
function showSavedNotice(){
  globalThis.clearTimeout(savedNoticeTimer);
  savedNotice = true;
  updateActions();
  savedNoticeTimer = globalThis.setTimeout(() => {
    savedNotice = false;
    updateActions();
  }, 3000);
}

function updateActions(){
  const count = dirtyCount();
  tables.inert = state.busy;
  saveButton.disabled = state.busy || count === 0 || !canEdit();
  cancelButton.disabled = state.busy || count === 0;
  editionSelect.disabled = state.busy;
  stageSelect.disabled = state.busy;
  viewTabs.querySelectorAll("[data-view]").forEach((tab) => { tab.disabled = state.busy; });
  // Tables are rebuilt during the reload that follows a save, while still busy.
  document.querySelectorAll("button[data-entry-id], button[data-add-player], button[data-add-game], button[data-import-teams], button[data-player-menu], button[data-team-menu]")
    .forEach((button) => { button.disabled = state.busy || !canEdit(); });
  // Blank unless there is something to say: the unsaved changes, or a save that just succeeded.
  if(count) savedNotice = false;
  dirtyCountLabel.textContent = count ? `${count} unsaved ${count === 1 ? "change" : "changes"}` : savedNotice ? "Changes saved" : "";
  dirtyCountLabel.className = `editor-dirty-count${count ? " has-changes" : savedNotice ? " success" : ""}`;
}

function syncRoute(){
  const params = new URLSearchParams(editorSearch(state.route));
  if(embedded) params.set("embed", "1");
  const next = `${globalThis.location.pathname}?${params}`;
  if(next !== `${globalThis.location.pathname}${globalThis.location.search}`){
    globalThis.history.replaceState(null, "", next);
  }
}

function confirmDiscard(){
  return dirtyCount() === 0 || globalThis.confirm("Discard your unsaved changes?");
}

function clearEdits(){
  state.matchEdits.clear();
  state.standingEdits.clear();
  state.strokeEdits.clear();
  state.rowErrors.clear();
  dropNewMembers([...state.newMembers.values()]);
}

// New players leave the table, with their scores and their filter chips.
function dropNewMembers(members){
  if(!members.length) return;
  members.forEach((member) => {
    state.newMembers.delete(member.discord_user_id);
    state.selectedPlayers.delete(String(member.display_name).trim().toLowerCase());
    const prefix = `${newPlayerKey(member)}:`;
    [...state.strokeEdits.keys()].filter((key) => key.startsWith(prefix)).forEach((key) => state.strokeEdits.delete(key));
  });
  renderPlayerFilter();
}

function newPlayerKey(member){
  return newPlayerId(member);
}

async function rpc(name, args){
  const { data, error } = await supabase.rpc(name, args);
  if(error) throw error;
  return data;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function loadEditions(){
  const competition = COMPETITIONS[state.route.competition];
  state.editions = await rpc("results_admin_editions", { p_competition:competition.key }) ?? [];
  const has = (key) => Boolean(key) && state.editions.some((edition) => edition.edition_key === key);
  if(!has(state.route.edition)){
    const current = CURRENT_PERIODS[competition.key]?.edition;
    state.route.edition = has(current) ? current : defaultEditionKey(state.editions);
  }
  editionLabel.textContent = competition.editionLabel;
  editionSelect.replaceChildren(...state.editions.map((edition) => option(
    edition.edition_key,
    `${edition.label}${edition.status === "published" ? "" : ` (${edition.status})`}${edition.completed_at ? " · complete" : ""}`,
    edition.edition_key === state.route.edition,
  )));
}

function fetchEdition(){
  return rpc("results_admin_edition", { p_competition:state.route.competition, p_edition:state.route.edition });
}

// Reads rows of a public table whose column is one of many values, in batches
// short enough for a request URL.
async function readIn(table, columns, column, values, filter = (query) => query){
  const rows = [];
  for(const part of chunk([...new Set(values)].filter(Boolean), 100)){
    const { data, error } = await filter(supabase.from(table).select(columns)).in(column, part);
    if(error) throw error;
    rows.push(...(data ?? []));
  }
  return rows;
}

const MEMBER_COLUMNS = "discord_user_id,display_name,username,avatar_url,server_avatar_url,is_current_member,updated_at";

// Other competitions map players on the entrant: the Discord IDs the published
// results carry, and those members.
async function loadPublishedEntrantIdentities(){
  const entrants = state.payload.entrants ?? [];
  const { readTournamentEdition } = await import("/tournament-results.mjs");
  const published = await readTournamentEdition(state.route.competition, state.route.edition).catch(() => null);
  const discordIds = new Map((published?.entrants ?? [])
    .filter((entrant) => entrant.discord_user_id)
    .map((entrant) => [entrant.id, String(entrant.discord_user_id)]));
  const members = await readIn("discord_guild_members", MEMBER_COLUMNS, "discord_user_id", [...discordIds.values()]);
  return entrantIdentities(entrants, discordIds, members);
}

// A Pro League player's Discord member through their league alias, from the
// public alias and member lists the rest of the site reads.
async function loadPublicIdentities(){
  if(state.route.competition !== "proleague") return loadPublishedEntrantIdentities();
  const entrants = state.payload.entrants ?? [];
  const aliases = await readIn(
    "player_league_aliases", "league_player_key,discord_user_id", "league_player_key",
    entrants.map((entrant) => normalizePlayerAliasKey(entrant.display_name)),
    (query) => query.eq("league_key", "shotgun_pro_league").eq("active", true),
  );
  const members = await readIn(
    "discord_guild_members", MEMBER_COLUMNS, "discord_user_id",
    aliases.map((alias) => alias.discord_user_id),
  );
  return aliasIdentities(entrants, aliases, members);
}

// Each entrant's Discord member (mapped on the entrant, or through the
// player's league alias). The admin function is used when it can be called;
// otherwise the public lists give the same names and avatars.
async function loadIdentities(){
  if(!state.payload) return new Map();
  try{
    const rows = await rpc("results_admin_entrant_identities", { p_edition_id:state.payload.edition.id }) ?? [];
    return new Map(rows.map((row) => [row.entrant_id, row]));
  }catch(error){
    console.warn("The editor's identity function is unavailable; using public alias data.", error);
  }
  try{
    return await loadPublicIdentities();
  }catch(error){
    console.warn("Unable to load Discord identities.", error);
    return new Map();
  }
}

async function loadEdition(){
  state.payload = state.route.edition
    ? await fetchEdition()
    : null;
  state.identities = await loadIdentities();
  state.rosters = rostersView() && state.payload
    ? await rpc("results_admin_world_cup_rosters", { p_edition_id:state.payload.edition.id }) ?? []
    : null;
  const stages = editableStages(state.payload);
  const current = CURRENT_PERIODS[state.route.competition];
  const preferred = current && (current.edition === state.route.edition || current.stage === "regular") ? current.stage : "";
  const stage = stages.find((candidate) => candidate.stage_key === state.route.stage) ?? defaultStage(state.payload, preferred);
  state.route.stage = stage?.stage_key ?? "";
  // Members chosen to add belong to the stage they were chosen in.
  if(state.stageId !== (stage?.id ?? null)) dropNewMembers([...state.newMembers.values()]);
  state.stageId = stage?.id ?? null;
  state.screen = stageScreen(stage);
  state.notice = settledEditionNotice({ editions:state.editions, payload:state.payload, stageId:state.stageId });
  stageSelect.replaceChildren(...stages.map((candidate) => option(candidate.stage_key, candidate.label, candidate.id === state.stageId)));
  // A season with one stage has no stage to choose, like the seasons played as a single stage.
  stageField.hidden = stages.length < 2;
  syncRoute();
  render();
}

async function reloadAll({ keepEdits = false } = {}){
  if(!keepEdits) clearEdits();
  await loadEditions();
  await loadEdition();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderTitle(){
  const competition = COMPETITIONS[state.route.competition];
  const edition = state.payload?.edition;
  title.textContent = edition ? `${competition.label} · ${edition.label}` : competition.label;
}

// Seasons are not locked: editing a past season, a finished event or a past stage
// asks first. Returns false when the admin declines.
function confirmSettled(action){
  return !state.notice || globalThis.confirm(settledConfirmPrompt(state.notice, action));
}

function textInput({ value, disabled, label, dataset, error = "", className = "editor-score-input", numeric = true }){
  const input = element("input", {
    className,
    attrs:{ type:"text", inputmode:numeric ? "numeric" : "text", autocomplete:"off", "aria-label":label },
  });
  input.value = value;
  input.disabled = disabled;
  // Keeps an unsaved invalid entry marked after a re-render.
  input.setCustomValidity(error);
  Object.assign(input.dataset, dataset);
  return input;
}

function cellError(value){
  return parseResultCell(value, { allowText:state.model.scoring !== "games" }).error ?? "";
}

// A match's outcome and winner override, chosen from the row's options menu.
// The menu button holds the row's current choice (its draft, else what is
// saved) for readMatchRow, as the selects they replace did.
function outcomeChoices(row){
  const choices = [["normal", "Normal"], ["void", "Void"]];
  // A round robin scored by games voids a withdrawn player's matches; it has no forfeits to record.
  if(state.model.scoring !== "games" || state.model.isBracket || row.outcome === "forfeit"){
    choices.splice(1, 0, ["forfeit-a", `Forfeit: ${row.aName}`], ["forfeit-b", `Forfeit: ${row.bName}`]);
  }
  return choices;
}

function overrideChoices(row){
  return [["", "No override"], ["a", row.aName], ["b", row.bName]];
}

function matchOptionValues(row, edit){
  const outcome = edit?.outcome ?? row.outcome;
  return {
    outcome:outcome === "forfeit" ? `forfeit-${edit?.forfeitSide ?? row.forfeitSide}` : outcome,
    override:edit?.winnerOverride ?? row.winnerOverride,
  };
}

// What the menu has set that the Result column does not already say: an
// unsaved outcome, and any winner override.
function matchOptionNotes(row, { outcome, override }){
  const notes = [];
  const saved = matchOptionValues(row, null);
  if(outcome !== saved.outcome){
    const label = outcomeChoices(row).find(([value]) => value === outcome)?.[1] ?? outcome;
    notes.push(`Outcome on save: ${label}`);
  }
  if(override) notes.push(`Winner override: ${override === "a" ? row.aName : row.bName}`);
  return notes.map((text) => element("span", { className:"results-db-option-note", text }));
}

function matchOptionsCell(row, edit, showOverride){
  const values = matchOptionValues(row, edit);
  const button = element("button", {
    className:"results-db-menu-button",
    attrs:{
      type:"button",
      "aria-label":`${showOverride ? "Outcome and winner override" : "Outcome"}, ${row.aName} v ${row.bName}`,
      "aria-haspopup":"menu",
      "aria-expanded":"false",
      title:showOverride ? "Outcome and winner override" : "Outcome",
    },
  }, [lucideIcon("ellipsis", "results-db-menu-icon")]);
  button.dataset.matchMenu = String(row.id);
  button.dataset.outcome = values.outcome;
  if(showOverride) button.dataset.override = values.override;
  button.disabled = !row.editable;
  return element("td", { className:"results-db-options-cell" }, [button]);
}

function matchMenuItems(button, row){
  const choice = (field, value, label) => {
    const checked = button.dataset[field] === value;
    const item = element("button", {
      className:"results-db-menu-item results-db-menu-choice",
      attrs:{ type:"button", role:"menuitemradio", "aria-checked":checked ? "true" : "false" },
    }, [lucideIcon("check", `results-db-menu-check${checked ? "" : " is-hidden"}`), element("span", { text:label })]);
    item.addEventListener("click", () => {
      closePlayerMenu({ focus:true });
      if(checked) return;
      button.dataset[field] = value;
      const tr = button.closest("tr[data-match-id]");
      tr?.querySelector(".results-db-option-notes")?.replaceChildren(...matchOptionNotes(row, {
        outcome:button.dataset.outcome,
        override:button.dataset.override ?? "",
      }));
      // The same path a typed score takes: the row's draft is read back from it.
      button.dispatchEvent(new Event("input", { bubbles:true }));
    });
    return item;
  };
  const items = [
    element("p", { className:"results-db-menu-heading", text:"Outcome" }),
    ...outcomeChoices(row).map(([value, label]) => choice("outcome", value, label)),
  ];
  if("override" in button.dataset){
    items.push(
      element("p", { className:"results-db-menu-heading", text:"Winner override" }),
      ...overrideChoices(row).map(([value, label]) => choice("override", value, label)),
    );
  }
  return items;
}

function openMatchMenu(button){
  const row = matchRows(state.model).find((candidate) => candidate.id === Number(button.dataset.matchMenu));
  if(row) showMenu(button, `Options for ${row.aName} v ${row.bName}`, () => matchMenuItems(button, row));
}

function standingsTable(group, model){
  const body = element("tbody");
  const typed = model.typedStandings;
  group.players.forEach((player) => {
    const edit = state.standingEdits.get(player.entryId);
    const error = state.rowErrors.get(`entry:${player.entryId}`);
    const tr = element("tr", {
      className:[player.withdrawn ? "is-withdrawn-player" : "", edit ? "is-dirty" : "", error ? "has-error" : ""].filter(Boolean).join(" "),
      attrs:{ "data-player":filterKey([{ name:player.name, ...entrantAvatar(player.entrantId) }]), "data-standing-entry":typed ? player.entryId : null },
    });
    tr.append(element("td", { className:"editor-seed-cell", text:player.slot ?? "" }));
    tr.append(element("td", { className:"editor-player-cell" }, [
      entrantNameLabel(player.name, player.entrantId),
      player.withdrawn ? element("span", { className:"results-db-chip is-withdrawn results-db-inline-chip", text:"Withdrawn" }) : null,
      error ? element("span", { className:"results-db-row-error", text:error }) : null,
    ]));
    if(typed){
      [["points", "Points", true], ["diff", "Difference", true], ["record", "Record", false]].forEach(([field, label, numeric]) => {
        const value = edit ? edit.text[field] : player.typed[field];
        tr.append(element("td", { className:"editor-score-cell" }, [textInput({
          value,
          disabled:!canEdit(),
          label:`${player.name}, ${label}`,
          dataset:{ standing:field },
          numeric,
          className:numeric ? "editor-score-input" : "editor-score-input results-db-record-input",
          error:numeric && edit ? parseScoreInput(value, { min:-9999, max:9999 }).error ?? "" : "",
        })]));
      });
    }else{
      const record = player.record;
      tr.append(element("td", { className:"results-db-number", text:record ? `${record.wins}–${record.losses}` : "" }));
      tr.append(element("td", { className:"results-db-number", text:record ? `${record.gamesWon}–${record.gamesLost}` : "" }));
      tr.append(element("td", { className:"results-db-number", text:record ? String(record.diff) : "" }));
      const cell = element("td");
      if(player.canWithdraw){
        const action = element("button", {
          className:`editor-button${player.withdrawn ? "" : " is-danger"}`,
          text:player.withdrawn ? "Reinstate" : "Withdraw",
          attrs:{ type:"button" },
        });
        action.dataset.entryId = String(player.entryId);
        action.dataset.withdrawn = player.withdrawn ? "true" : "false";
        action.disabled = !canEdit();
        cell.append(action);
      }
      tr.append(cell);
    }
    body.append(tr);
  });
  const headings = typed ? ["#", "Team", "Pts", "Diff", "Record"] : ["#", "Player", "W–L", "Games", "Diff", ""];
  return element("div", { className:"editor-table-scroll" }, [
    element("table", { className:"editor-table results-db-standings" }, [
      element("thead", {}, [element("tr", {}, headings.map((label) => element("th", { text:label })))]),
      body,
    ]),
  ]);
}

function renderMatches(extraGames){
  const retainedColumns = state.model?.stage?.id === state.stageId ? state.model.columns : [];
  const model = applyIdentityNames(matchStageModel(state.payload, state.stageId, { extraGames, retainedColumns }), identityName);
  state.model = model;
  if(!model){
    tables.replaceChildren(element("p", { className:"results-db-empty", text:"This stage has no matches." }));
    return;
  }
  const showScore = model.scoring !== "games";
  const showOverride = model.isBracket || showScore;
  const gameHeads = () => model.columns.map((column) => element("th", { text:column.label }));
  const columnCount = model.columns.length * 2 + (showScore ? 2 : 0) + 5;
  const sections = model.groups.map((group) => {
    const parts = [element("h2", { className:"results-db-group-title", text:group.label })];
    if(group.players.length && (model.typedStandings || model.scoring === "games")) parts.push(standingsTable(group, model));

    if(group.sections.some((section) => section.matches.length)){
      const head = element("tr", {}, [
        element("th", { text:"Player" }),
        ...gameHeads(),
        showScore ? element("th", { text:"Score" }) : null,
        element("th", { text:"" }),
        showScore ? element("th", { text:"Score" }) : null,
        ...gameHeads(),
        element("th", { text:"Player" }),
        element("th", { text:"Result" }),
        element("th", { className:"results-db-options-cell" }, [element("span", { className:"results-db-sr-only", text:"Options" })]),
      ].filter(Boolean));
      const body = element("tbody");
      group.sections.forEach((section) => {
        if(section.label) body.append(element("tr", {}, [element("td", { className:"results-db-week", text:section.label, attrs:{ colspan:columnCount } })]));
        section.matches.forEach((row) => body.append(matchRow(row, model, { showScore, showOverride })));
      });
      parts.push(element("div", { className:"editor-table-scroll" }, [
        element("table", { className:"editor-table results-db-matches" }, [element("thead", {}, [head]), body]),
      ]));
    }
    return element("section", { className:"results-db-group editor-table-section" }, parts);
  });

  const heading = element("div", { className:"editor-table-heading" }, [
    element("h2", { text:model.stage.label }),
    element("span", { text:showScore
      ? "Enter the match score; F, W or - may be typed in place of a number. Results update after saving."
      : "Enter each round. Blank means not played. Results and standings update after saving." }),
  ]);
  if(showScore){
    const addGame = element("button", { className:"editor-button", text:model.columns.length ? "Add game column" : "Add game columns", attrs:{ type:"button", title:"Show one more round or set per match" } });
    addGame.dataset.addGame = "1";
    addGame.disabled = !canEdit();
    heading.append(addGame);
  }
  tables.replaceChildren(heading, ...(sections.length ? sections : [element("p", { className:"results-db-empty", text:"No matches in this stage." })]));
}

function matchRow(row, model, { showScore, showOverride }){
  const edit = state.matchEdits.get(row.id);
  const voided = (edit?.outcome ?? row.outcome) === "void";
  const inputsDisabled = !row.editable || voided;
  const error = state.rowErrors.get(row.id);
  const scoreValue = (side) => edit ? edit.text.score[side] : row.score[side];
  const gameValue = (side, index) => edit?.text.cells[side][model.columns[index].key] ?? row.cells[side][index];
  const tr = element("tr", {
    className:[
      row.status === "withdrawn" ? "is-withdrawn" : "",
      row.status === "void" ? "is-void" : "",
      edit ? "is-dirty" : "",
      error ? "has-error" : "",
    ].filter(Boolean).join(" "),
    attrs:{ "data-match-id":row.id, "data-player":filterKey([
      { name:row.aName, ...entrantAvatar(row.aPlayerEntrantId) },
      { name:row.bName, ...entrantAvatar(row.bPlayerEntrantId) },
    ]) },
  });
  const gameCells = (side, name) => model.columns.map((column, index) => element("td", { className:"editor-score-cell" }, [textInput({
    value:gameValue(side, index),
    error:edit ? cellError(gameValue(side, index)) : "",
    disabled:inputsDisabled,
    label:`${name} ${column.label}`,
    dataset:{ part:"game", side, gameKey:column.key },
    numeric:model.scoring === "games",
  })]));
  const scoreCell = (side, name) => element("td", { className:"editor-score-cell results-db-score-cell" }, [textInput({
    value:scoreValue(side),
    error:edit ? cellError(scoreValue(side)) : "",
    disabled:inputsDisabled,
    label:`${name} match score`,
    dataset:{ part:"score", side },
    numeric:false,
  })]);

  tr.append(matchSideCell(row, "a", "editor-player-cell"));
  tr.append(...gameCells("a", row.aName));
  if(showScore) tr.append(scoreCell("a", row.aName));
  tr.append(element("td", { className:"results-db-vs", text:"v" }));
  if(showScore) tr.append(scoreCell("b", row.bName));
  tr.append(...gameCells("b", row.bName));
  tr.append(matchSideCell(row, "b", "editor-player-cell results-db-side-b"));
  const chipClass = row.status === "played" ? "is-played" : `is-${row.status}`;
  const options = matchOptionValues(row, edit);
  tr.append(element("td", { className:"results-db-result" }, [
    element("span", { className:`results-db-chip ${chipClass}`, text:matchResultLabel(row, model) }),
    element("span", { className:"results-db-option-notes" }, matchOptionNotes(row, {
      outcome:options.outcome,
      override:showOverride ? options.override : "",
    })),
    error ? element("span", { className:"results-db-row-error", text:error }) : null,
    error && edit ? element("button", { className:"editor-button", text:"Discard draft", attrs:{ type:"button", "data-discard-match":row.id } }) : null,
  ]));
  tr.append(matchOptionsCell(row, edit, showOverride));
  return tr;
}

// A side's name, or for an open bracket slot (a 2026 World Cup wildcard) a
// choice of team, or for a Super League playoff place a choice of player, that
// saves at once.
function matchSideCell(row, side, className){
  const name = side === "a" ? row.aName : row.bName;
  const slot = row.slots?.[side];
  if(!slot) return element("td", { className }, [entrantNameLabel(name, side === "a" ? row.aPlayerEntrantId : row.bPlayerEntrantId)]);
  const select = element("select", {
    className:"editor-select results-db-slot-select",
    attrs:{ "aria-label":`${slot.label || "Open slot"}, ${slot.player ? "player" : "team"} in match ${row.matchKey}` },
  });
  if(slot.player){
    const groups = new Map();
    for(const player of playerSlotOptions(state.payload, state.model, row, side)){
      if(!groups.has(player.groupLabel)) groups.set(player.groupLabel, element("optgroup", { attrs:{ label:player.groupLabel } }));
      groups.get(player.groupLabel).append(option(String(player.id), identityName(player.id) || player.name, player.id === slot.entrantId));
    }
    select.replaceChildren(option("", slot.label || "TBD", !slot.entrantId), ...groups.values());
  }else{
    select.replaceChildren(
      option("", slot.label ? `${slot.label} (open)` : "TBD", !slot.teamId),
      ...teamSlotOptions(state.payload, state.model, row, side).map((team) => option(String(team.id), team.name, team.id === slot.teamId)),
    );
  }
  select.dataset.slotMatch = String(row.id);
  select.dataset.slotSide = side;
  select.disabled = teamSlotLocked(row) || !canEdit();
  return element("td", { className }, [select]);
}

// Puts the chosen team into the slot, or empties it.
function setMatchTeam(select){
  const row = matchRows(state.model).find((candidate) => candidate.id === Number(select.dataset.slotMatch));
  const side = select.dataset.slotSide;
  const slot = row?.slots?.[side];
  if(!row || !slot || !canEdit() || state.busy) return;
  if(slot.player){
    setMatchPlayer(select, row, side, slot);
    return;
  }
  const teamId = select.value ? Number(select.value) : null;
  const team = teamId ? state.payload?.teams?.find((candidate) => candidate.id === teamId) : null;
  // The choice shows the saved team until the change is saved.
  select.value = slot.teamId ? String(slot.teamId) : "";
  if(teamId === slot.teamId || (teamId && !team)) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  const place = slot.label || `match ${row.matchKey}`;
  if(state.notice && !confirmChange(team ? `Put ${team.name} into ${place}?` : `Empty ${place}?`)) return;
  void runAction("Saving bracket team", async () => {
    await rpc("results_admin_set_match_team", {
      p_match_id:row.id, p_expected_version:row.version, p_side:side, p_team_id:teamId,
    });
    return team ? `${team.name} placed in ${place}. Logged.` : `${place} is open again. Logged.`;
  });
}

// Puts the chosen player into a Super League playoff place, or empties it. The
// final and 3rd place follow from the semi-final results.
function setMatchPlayer(select, row, side, slot){
  const entrantId = select.value ? Number(select.value) : null;
  const player = entrantId ? playerSlotOptions(state.payload, state.model, row, side).find((candidate) => candidate.id === entrantId) : null;
  // The choice shows the saved player until the change is saved.
  select.value = slot.entrantId ? String(slot.entrantId) : "";
  if(entrantId === slot.entrantId || (entrantId && !player)) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  const playerName = player ? identityName(player.id) || player.name : "";
  const place = `match ${row.matchKey}`;
  if(state.notice && !confirmChange(player ? `Put ${playerName} into ${place}?` : `Empty this side of ${place}?`)) return;
  void runAction("Saving playoff player", async () => {
    await rpc("results_admin_set_match_player", {
      p_match_id:row.id, p_expected_version:row.version, p_side:side, p_entrant_id:entrantId,
    });
    return player ? `${playerName} placed in ${place}. Logged.` : `This side of ${place} is open again. Logged.`;
  });
}

function readMatchRow(tr, row){
  const text = { score:{ ...row.score }, cells:{ a:{}, b:{} } };
  tr.querySelectorAll("input[data-part]").forEach((input) => {
    if(input.dataset.part === "score") text.score[input.dataset.side] = input.value;
    else text.cells[input.dataset.side][input.dataset.gameKey] = input.value;
  });
  const options = tr.querySelector("button[data-match-menu]")?.dataset ?? {};
  const outcomeValue = options.outcome ?? row.outcome;
  const [outcome, forfeitSide = ""] = outcomeValue.split("-");
  const winnerOverride = options.override ?? row.winnerOverride;
  return { text, outcome, forfeitSide, winnerOverride };
}

// The player's Discord server name and avatar when they are mapped; the
// name from the results sheet otherwise.
function playerIdentity(player){
  // A new player is a server member: their server name and avatar.
  if(player.isNew){
    return {
      name:player.name,
      avatar:player.member.server_avatar_url || player.member.avatar_url || DEFAULT_AVATAR,
      member:true,
      mapped:true,
      identity:null,
    };
  }
  const identity = state.identities.get(player.entrantId);
  const memberName = identity?.member_display_name || identity?.member_username || "";
  return {
    name:memberName || player.name,
    avatar:memberName ? identity.avatar_url || DEFAULT_AVATAR : DEFAULT_AVATAR,
    member:Boolean(memberName),
    mapped:Boolean(identity?.mapped_by),
    identity,
  };
}

function playerLabel(player){
  return playerIdentity(player).name;
}

// A player's avatar as the table shows it: the Discord member's, or a faded placeholder.
function entrantAvatar(entrantId){
  const { avatar, member } = entrantId ? playerIdentity({ entrantId }) : { avatar:DEFAULT_AVATAR, member:false };
  return { avatar, member };
}

// A mapped entrant's Discord server name, or nothing to keep their results name.
function identityName(entrantId){
  const identity = state.identities.get(entrantId);
  return identity?.member_display_name || identity?.member_username || "";
}

// A standings or match player: their avatar and name. A side with no entrant (TBD, Bye,
// "Winner of match 3") is its label alone.
function entrantNameLabel(name, entrantId){
  if(!entrantId) return element("span", { text:name });
  const { avatar, member } = entrantAvatar(entrantId);
  const image = element("img", { className:`results-db-avatar${member ? "" : " is-unmapped"}`, attrs:{ src:avatar, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
  image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
  return element("div", { className:"results-db-player" }, [
    image,
    element("span", { className:"results-db-player-name", text:name, attrs:{ title:name } }),
  ]);
}

// Row names for the chip filter, newline separated and lowercased. Each name
// keeps the avatar its options and chips show.
function filterKey(players){
  players.forEach(({ name, avatar, member }) => {
    if(name && !state.filterNames.has(name)) state.filterNames.set(name, { avatar:avatar || DEFAULT_AVATAR, member:Boolean(member) });
  });
  return players.map(({ name }) => name).filter(Boolean).join("\n").toLowerCase();
}

function filterAvatar(name){
  const { avatar, member } = state.filterNames.get(name)
    ?? [...state.filterNames].find(([candidate]) => candidate.toLowerCase() === name.toLowerCase())?.[1]
    ?? { avatar:DEFAULT_AVATAR, member:false };
  const image = element("img", { className:`results-db-filter-avatar${member ? "" : " is-unmapped"}`, attrs:{ src:avatar, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
  image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
  return image;
}

// A team's colours and logo: one choice for every season with the team's name.
function teamPresentation(teamId){
  const team = teamId ? state.model?.teams?.get(teamId) : null;
  if(!team) return null;
  return { id:team.id, name:team.name, style:teamStyleOf(team), logo:teamLogoUrl(team.logoPath) };
}

function applyTeamStyle(cell, team){
  if(!team) return;
  cell.classList.add("has-team-style");
  if(team.style){
    cell.style.background = team.style.bg;
    cell.style.color = team.style.fg;
  }
}

function teamCell(player){
  const team = teamPresentation(player.teamId);
  const cell = element("td", { className:"editor-context-cell results-db-team-cell" });
  if(!team){
    cell.append(element("span", { className:"results-db-solo", text:"Solo player" }));
    return cell;
  }
  applyTeamStyle(cell, team);
  if(team.logo){
    const logo = element("img", { className:"editor-team-logo", attrs:{ src:team.logo, alt:"", loading:"lazy" } });
    logo.addEventListener("error", () => logo.remove());
    cell.append(logo);
  }
  cell.append(element("span", { text:team.name }));
  return cell;
}

// Lucide icons (lucide.dev), inlined as the site does: each is its shapes on the 24px grid.
const LUCIDE_ICONS = {
  ellipsis:[["circle", { cx:12, cy:12, r:1 }], ["circle", { cx:19, cy:12, r:1 }], ["circle", { cx:5, cy:12, r:1 }]],
  x:[["path", { d:"M18 6 6 18" }], ["path", { d:"m6 6 12 12" }]],
  check:[["path", { d:"M20 6 9 17l-5-5" }]],
  plus:[["path", { d:"M5 12h14" }], ["path", { d:"M12 5v14" }]],
  // The table toolbar's actions.
  "rotate-ccw":[["path", { d:"M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }], ["path", { d:"M3 3v5h5" }]],
  "trash-2":[
    ["path", { d:"M3 6h18" }], ["path", { d:"M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }],
    ["path", { d:"M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }],
    ["line", { x1:10, x2:10, y1:11, y2:17 }], ["line", { x1:14, x2:14, y1:11, y2:17 }],
  ],
  "calendar-plus":[
    ["path", { d:"M16 19h6" }], ["path", { d:"M16 2v4" }], ["path", { d:"M19 16v6" }],
    ["path", { d:"M21 12.598V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8.5" }],
    ["path", { d:"M3 10h18" }], ["path", { d:"M8 2v4" }],
  ],
  "list-plus":[["path", { d:"M11 12H3" }], ["path", { d:"M16 6H3" }], ["path", { d:"M16 18H3" }], ["path", { d:"M18 9v6" }], ["path", { d:"M21 12h-6" }]],
  users:[
    ["path", { d:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }], ["circle", { cx:9, cy:7, r:4 }],
    ["path", { d:"M22 21v-2a4 4 0 0 0-3-3.87" }], ["path", { d:"M16 3.13a4 4 0 0 1 0 7.75" }],
  ],
  import:[["path", { d:"M12 3v12" }], ["path", { d:"m8 11 4 4 4-4" }], ["path", { d:"M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4" }]],
};

function lucideIcon(name, className = ""){
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  Object.entries({
    class:`lucide lucide-${name}${className ? ` ${className}` : ""}`,
    viewBox:"0 0 24 24",
    fill:"none",
    stroke:"currentColor",
    "stroke-width":"2",
    "stroke-linecap":"round",
    "stroke-linejoin":"round",
    "aria-hidden":"true",
    focusable:"false",
  }).forEach(([attribute, value]) => svg.setAttribute(attribute, value));
  LUCIDE_ICONS[name].forEach(([tag, attributes]) => {
    const shape = document.createElementNS(namespace, tag);
    Object.entries(attributes).forEach(([attribute, value]) => shape.setAttribute(attribute, String(value)));
    svg.append(shape);
  });
  return svg;
}

// The captain's badge, after their name, as the public Pro League page shows it.
function captainBadge(){
  return element("span", { className:"results-db-captain", attrs:{ role:"img", "aria-label":"Captain", title:"Captain" } });
}

function playerCell(player){
  const { name, avatar, member } = playerIdentity(player);
  // Team colours stay in the Team column; the player reads as ordinary table text.
  const cell = element("td", { className:"editor-player-cell results-db-player-cell" });
  const menu = element("button", {
    className:"results-db-menu-button",
    attrs:{ type:"button", "aria-label":`Options for ${name}`, "aria-haspopup":"menu", "aria-expanded":"false", title:"Player options" },
  }, [lucideIcon("ellipsis", "results-db-menu-icon")]);
  menu.dataset.playerMenu = player.isNew ? player.entrantId : String(player.entryId);
  menu.disabled = !canEdit();
  // Players not yet mapped to a server member keep their sheet name and a faded placeholder.
  const image = element("img", { className:`results-db-avatar${member ? "" : " is-unmapped"}`, attrs:{ src:avatar, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
  image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
  // A new player is marked until changes are saved.
  const added = player.isNew
    ? element("span", { className:"results-db-new-mark", attrs:{ role:"img", "aria-label":"New player", title:"New player: saved with your changes once they have a score or a team" } }, [lucideIcon("plus", "results-db-new-icon")])
    : null;
  cell.append(element("div", { className:"results-db-player" }, [
    added,
    image,
    element("span", { className:"results-db-player-name", text:name, attrs:{ title:name } }),
    player.teamId && player.isCaptain ? captainBadge() : null,
    menu,
  ]));
  return cell;
}

function sortHeader(label, key, attrs = {}){
  const active = state.sort?.key === key ? state.sort.direction : "";
  const button = element("button", {
    className:`results-db-sort${active ? " is-active" : ""}`,
    // The sorted column is marked by its coloured heading, not an icon.
    text:label,
    attrs:{ type:"button", title:active ? `Sorted by ${label.toLowerCase()}, ${active === "asc" ? "ascending" : "descending"}` : `Sort by ${label.toLowerCase()}` },
  });
  button.dataset.sort = key;
  return element("th", { attrs:{ ...attrs, "aria-sort":active === "asc" ? "ascending" : active === "desc" ? "descending" : "none" } }, [button]);
}

// The table lists each team's roster under a heading row unless it is sorted
// or filtered to chosen players; then every player has a row with a Team column.
function strokeGrouped(model){
  const showTeams = Boolean(model) && (model.hasTeams || state.route.competition === "proleague");
  return showTeams && !state.sort && !state.selectedPlayers.size;
}

function isDefaultView(){
  return !state.sort && !state.selectedPlayers.size;
}

// A total and rank cell that follows the scores as they are typed.
function liveCell(kind, key, value){
  // The Total column opens with a heavier line that runs unbroken from the header down.
  const cell = element("td", { className:`results-db-number${kind === "liveTotal" ? " results-db-total-start" : ""}`, text:value ?? "" });
  cell.dataset[kind] = key;
  return cell;
}

function updateLiveTotals(){
  if(state.screen !== "rounds" || !state.model) return;
  const standings = strokeStandings(state.model, state.strokeEdits);
  const read = (key) => {
    const [kind, id] = key.split(":");
    // A new player's id is new-<Discord ID>; every other id is a number.
    return (kind === "team" ? standings.teams : standings.players).get(/^\d+$/.test(id) ? Number(id) : id) ?? {};
  };
  tables.querySelectorAll("td[data-live-total]").forEach((cell) => { cell.textContent = formatScore(read(cell.dataset.liveTotal).total); });
  tables.querySelectorAll("td[data-live-rank]").forEach((cell) => { cell.textContent = read(cell.dataset.liveRank).rank ?? ""; });
  const weeks = strokeGroupTotals(state.model, state.strokeEdits);
  tables.querySelectorAll("[data-live-group]").forEach((cell) => {
    const [, teamId, group] = cell.dataset.liveGroup.split(":");
    cell.textContent = formatScore(weeks.teams.get(Number(teamId))?.get(group) ?? null);
  });
}

function strokePlayerRow(player, model, { showTeamColumn, roster, standings, lastInGroup, disabled, bracket }){
  const { name:label, avatar, member } = playerIdentity(player);
  const tr = element("tr", {
    className:[roster ? "results-db-roster-row" : "", player.isNew ? "results-db-new-row" : ""].filter(Boolean).join(" "),
    attrs:{ "data-player":filterKey([{ name:label, avatar, member }]) },
  });
  if(showTeamColumn) tr.append(teamCell(player));
  tr.append(playerCell(player));
  // Only the finalists play the final; a final score already saved stays editable so it can be cleared.
  const outOfFinal = Boolean(bracket) && !bracket.finalists.has(player.teamId);
  model.rounds.forEach((round) => {
    const key = `${player.entrantId}:${round.round_key}`;
    const edited = state.strokeEdits.has(key);
    const locked = outOfFinal && round.round_group === "f" && !edited && player.cells[round.round_key].score === null;
    const input = textInput({
      value:edited ? state.strokeEdits.get(key).text : formatScore(player.cells[round.round_key].score),
      disabled:disabled || locked,
      error:edited ? parseStrokeScore(state.strokeEdits.get(key).text).error ?? "" : "",
      label:`${label}, ${round.label}`,
      dataset:{ cell:key },
    });
    if(locked) input.title = "Only the finalists play the final. Tick the team\u2019s semifinal Winner box first.";
    tr.append(element("td", {
      className:`editor-score-cell${edited ? " is-dirty" : ""}${lastInGroup.has(round.round_key) ? " editor-week-separator" : ""}`,
    }, [input]));
  });
  if(bracket) return tr;
  const standing = standings.players.get(player.entrantId) ?? {};
  tr.append(liveCell("liveTotal", `player:${player.entrantId}`, formatScore(standing.total)));
  tr.append(liveCell("liveRank", `player:${player.entrantId}`, standing.rank));
  return tr;
}

// A championship team's total for one week, under that week's rounds, with
// its Winner box: in a semifinal it sends the team to the final, in the
// final it makes the team champion. A team that lost its semifinal is out.
function championshipWeekCell(team, group, { bracket, weeks }){
  const cell = element("td", { className:"results-db-team-score results-db-week-score", attrs:{ colspan:group.rounds.length } });
  const total = element("span", { className:"results-db-week-total", text:formatScore(weeks.teams.get(team.id)?.get(group.key) ?? null) });
  total.dataset.liveGroup = `team:${team.id}:${group.key}`;
  const content = element("div", { className:"results-db-week-cell" }, [total]);
  cell.append(content);
  const status = bracket.status.get(team.id) ?? "";
  const final = group.key === "f";
  if(final && (status === "out" || status === "")){
    if(status === "out") content.append(element("span", { className:"results-db-week-out", text:"Out" }));
    return cell;
  }
  const won = final ? status === "champion" : bracket.finalists.has(team.id);
  const box = element("input", { attrs:{ type:"checkbox" } });
  box.checked = won;
  box.disabled = !canEdit();
  box.dataset.winner = String(team.id);
  box.dataset.winnerGroup = group.key;
  const opponent = bracket.opponent(team.id);
  const title = final ? `${team.name} won the championship`
    : `${team.name} won the semifinal${opponent ? ` against ${opponent.name}` : ""}`;
  content.append(element("label", { className:`results-db-winner${won ? " is-won" : ""}`, attrs:{ title } }, [
    box,
    element("span", { text:"Winner" }),
  ]));
  return cell;
}

// A championship seed without a team: a choice of the season's other teams, and blank weeks.
function championshipSeedRow(section, model){
  const tr = element("tr", { className:"results-db-section-row is-open-seed" });
  const select = element("select", {
    className:"editor-select results-db-seed-select",
    attrs:{ "aria-label":`${section.seed} seed team` },
  }, [
    element("option", { text:"Choose a team", attrs:{ value:"" } }),
    ...championshipTeamChoices(state.payload, model).map((team) => element("option", { text:team.name, attrs:{ value:String(team.id) } })),
  ]);
  select.dataset.seed = String(section.seed);
  select.disabled = !canEdit();
  tr.append(element("td", { className:"results-db-section-cell" }, [
    element("div", { className:"results-db-section-heading" }, [
      select,
      element("span", { className:"results-db-seed", text:`${section.seed} seed` }),
    ]),
  ]));
  model.groups.forEach((group) => tr.append(element("td", { className:"results-db-team-score", attrs:{ colspan:group.rounds.length } })));
  return tr;
}

// The heading row of a team's roster (or of the solo players), with the team's total and rank.
function strokeSectionRow(section, model, { standings, bracket, weeks }){
  if(bracket && section.seed && !section.team) return championshipSeedRow(section, model);
  const tr = element("tr", { className:`results-db-section-row${section.team ? "" : " is-solo"}` });
  // The heading spans the player and round columns, so the team's colour runs the full width unbroken.
  // A championship team's heading spans the player column; each week then shows the team's total.
  const weekly = Boolean(bracket && section.team);
  const heading = element("td", { className:"results-db-section-cell", attrs:{ colspan:weekly ? 1 : model.rounds.length + 1 } });
  const team = section.team ? teamPresentation(section.team.id) ?? { name:section.team.name, style:null, logo:"" } : null;
  const label = element("div", { className:"results-db-section-heading" });
  heading.append(label);
  if(team){
    applyTeamStyle(heading, team);
    if(team.logo){
      const logo = element("img", { className:"editor-team-logo", attrs:{ src:team.logo, alt:"", loading:"lazy" } });
      logo.addEventListener("error", () => logo.remove());
      label.append(logo);
    }
    label.append(element("span", { className:"results-db-section-name", text:team.name }));
    const seed = bracket ? model.stageTeams.find((candidate) => candidate.id === section.team.id)?.seed : null;
    if(seed) label.append(element("span", { className:"results-db-seed", text:`${seed} seed` }));
    // Edit the team's colours and logo, or its roster in this stage.
    const menu = element("button", {
      className:"results-db-menu-button",
      attrs:{ type:"button", "aria-label":`Options for ${team.name}`, "aria-haspopup":"menu", "aria-expanded":"false", title:"Team options" },
    }, [lucideIcon("ellipsis", "results-db-menu-icon")]);
    menu.dataset.teamMenu = String(section.team.id);
    menu.disabled = !canEdit();
    label.append(menu);
  }else{
    label.append(element("span", { className:"results-db-section-name", text:"Solo players" }));
  }
  tr.append(heading);
  if(weekly){
    model.groups.forEach((group) => tr.append(championshipWeekCell(section.team, group, { bracket, weeks })));
  }else if(bracket){
    // The championship has no stage total or rank.
  }else if(section.team){
    const standing = standings.teams.get(section.team.id) ?? {};
    const total = liveCell("liveTotal", `team:${section.team.id}`, formatScore(standing.total));
    const rank = liveCell("liveRank", `team:${section.team.id}`, standing.rank);
    // The team colour stops at the scores; the team's total and rank stand out on their own.
    total.classList.add("results-db-team-score");
    rank.classList.add("results-db-team-score");
    tr.append(total, rank);
  }else{
    tr.append(element("td", { className:"results-db-number results-db-total-start" }), element("td", { className:"results-db-number" }));
  }
  return tr;
}

function renderRounds(){
  const model = strokeStageModel(state.payload, state.stageId);
  state.model = model;
  if(!model){
    tables.replaceChildren(element("p", { className:"results-db-empty", text:"This stage has no rounds." }));
    return;
  }
  // A Pro League regular-season stage adds server members from the player filter.
  if(addsMembers()){
    const inStage = stageMemberIds();
    dropNewMembers([...state.newMembers.values()].filter((member) => inStage.has(member.discord_user_id)));
    model.players.push(...newPlayerRows(model, state.newMembers.values()));
  }
  const disabled = !canEdit();
  const bracket = isChampionshipStage(model.stage) ? championshipBracket(model) : null;
  const showTeams = model.hasTeams || state.route.competition === "proleague";
  const grouped = strokeGrouped(model);
  const showTeamColumn = showTeams && !grouped;
  tables.dataset.layout = grouped ? "grouped" : "flat";
  const groupRow = element("tr", { className:"editor-header-group-row" }, [
    showTeamColumn ? sortHeader("Team", "team", { rowspan:2, class:"results-db-team-heading" }) : null,
    sortHeader("Player", "player", { rowspan:2 }),
    ...model.groups.map((group) => element("th", { text:group.label, attrs:{ colspan:group.rounds.length, scope:"colgroup" } })),
    // A championship week is won by the lower team total; it has no stage total or rank.
    bracket ? null : sortHeader("Total", "total", { rowspan:2, class:"results-db-total-start" }),
    bracket ? null : sortHeader("Rank", "rank", { rowspan:2 }),
  ].filter(Boolean));
  // A long round name (The Noptational's levels) is shortened in the header and kept as its tooltip.
  const roundRow = element("tr", { className:"editor-header-round-row" }, model.groups.flatMap((group) => group.rounds.map((round, index) => (
    element("th", { text:round.label.length > 6 ? `R${index + 1}` : round.label, attrs:{ title:round.label } })
  ))));
  // The last week needs no separator of its own: the Total column's line follows it.
  const lastInGroup = new Set(model.groups.slice(0, -1).map((group) => group.rounds.at(-1).round_key));
  const standings = strokeStandings(model, state.strokeEdits);
  const weeks = strokeGroupTotals(model, state.strokeEdits);
  const rowOptions = { showTeamColumn, standings, lastInGroup, disabled, bracket, weeks };
  const body = element("tbody");
  if(grouped){
    strokeDefaultSections(model, playerLabel).forEach((section) => {
      body.append(strokeSectionRow(section, model, rowOptions));
      section.players.forEach((player) => body.append(strokePlayerRow(player, model, { ...rowOptions, roster:true })));
    });
  }else{
    sortStrokePlayers(model.players, state.sort, playerLabel).forEach((player) => body.append(strokePlayerRow(player, model, rowOptions)));
  }

  const addButton = element("button", { className:"editor-button", text:"Add player", attrs:{ type:"button" } });
  addButton.dataset.addPlayer = "1";
  addButton.disabled = disabled;
  // Any other stage adds a player by a typed name.
  const addField = element("input", {
    className:"editor-player-filter-input results-db-add-input",
    attrs:{ type:"text", id:"resultsAddPlayerName", maxlength:PLAYER_NAME_LIMIT, placeholder:"New player name", autocomplete:"off", "aria-label":"New player name" },
  });
  addField.disabled = disabled;

  // Each toolbar action leads with its icon; Delete reads red and the Add actions green.
  const toolbarLabel = (icon, text) => [lucideIcon(icon, "results-db-toolbar-icon"), element("span", { text })];
  const defaultButton = element("button", {
    className:"editor-button",
    attrs:{ type:"button", title:isDefaultView() ? "The table is in its default view" : "Clear the sort and player filter" },
  }, toolbarLabel("rotate-ccw", "Default view"));
  defaultButton.dataset.defaultView = "1";
  defaultButton.disabled = isDefaultView();
  const toolbar = [defaultButton];
  // Seasons, stages and teams are added in the Pro League.
  if(state.route.competition === "proleague"){
    const toolbarButton = (icon, text, key, title, enabled = true, tone = "") => {
      const button = element("button", {
        className:`editor-button${tone ? ` ${tone}` : ""}`,
        attrs:{ type:"button", title },
      }, toolbarLabel(icon, text));
      button.dataset[key] = "1";
      button.disabled = disabled || !enabled;
      toolbar.push(button);
    };
    const kind = teamStageKind(model.stage);
    // Delete removes the stage on screen, or the season once it has one stage.
    const deleting = deleteTarget(state.payload, model.stage);
    if(deleting){
      toolbarButton("trash-2", deleting.button, "deletePeriod", `Delete ${deleting.name}. Its data is kept, and the action logs can restore it.`, true, "is-danger");
    }
    toolbarButton("calendar-plus", "Add season", "addSeason", `Add Season ${nextSeasonNumber(state.editions)} with a blank Stage 1`, true, "is-add");
    toolbarButton("list-plus", "Add stage", "addStage", "Add a regular-season stage or the championship to this season",
      isNumberedSeason(state.payload?.edition), "is-add");
    // A championship's teams come from its seeds, and its players from their teams.
    if(kind === "regular"){
      toolbarButton("users", "Create team", "createTeam", `Add a new team to ${model.stage.label} only`);
      toolbarButton("import", "Import teams", "importTeams", "Add every team and its players from the most recent earlier stage");
    }
  }
  const parts = [element("div", { className:"results-db-table-toolbar" }, toolbar)];
  parts.push(
    element("div", { className:"editor-table-scroll" }, [
      element("table", { className:`editor-table is-pro-league results-db-rounds${bracket ? " is-championship" : ""}` }, [element("thead", {}, [groupRow, roundRow]), body]),
    ]),
    bracket || addsMembers() ? null : element("div", { className:"results-db-add-player" }, [
      addField,
      addButton,
    ]),
  );
  tables.replaceChildren(element("section", { className:"editor-table-section" }, parts.filter(Boolean)));
}

// ---------------------------------------------------------------------------
// Player chip filter
// ---------------------------------------------------------------------------

function applyFilter(){
  tables.querySelectorAll("tr[data-player]").forEach((tr) => {
    tr.hidden = !rowMatchesPlayerFilter(tr.dataset.player.split("\n"), state.selectedPlayers);
  });
}

function hidePlayerFilterOptions(){
  filterMemberSearchId += 1;
  filterMembers = [];
  playerFilterOptions.hidden = true;
  playerFilterInput.setAttribute("aria-expanded", "false");
}

// Whether the player filter also adds server members: in a Pro League
// regular-season stage that can be edited.
function addsMembers(){
  return state.route.competition === "proleague" && canEdit() && state.screen === "rounds"
    && teamStageKind(state.model?.stage) === "regular";
}

// The Discord users whose players are in the stage.
function stageMemberIds(){
  return new Set((state.model?.players ?? [])
    .filter((player) => !player.isNew)
    .map((player) => state.identities.get(player.entrantId)?.resolved_discord_user_id)
    .filter(Boolean));
}

// Server members found for what is typed, shown after the stage's players.
let filterMembers = [];
let filterMemberTimer = null;
let filterMemberSearchId = 0;

function renderPlayerFilterOptions(){
  const query = playerFilterInput.value.trim().toLowerCase();
  const matches = query
    ? [...state.filterNames.keys()]
      .filter((name) => name.toLowerCase().includes(query) && !state.selectedPlayers.has(name.toLowerCase()))
      .sort((left, right) => left.localeCompare(right, undefined, { sensitivity:"base" }))
      .slice(0, 8)
    : [];
  const listed = new Set(matches.map((name) => name.toLowerCase()));
  const members = query ? filterMembers.filter((member) => !listed.has(String(member.display_name).toLowerCase())) : [];
  playerFilterOptions.replaceChildren(
    ...matches.map((name) => {
      const choice = element("button", { attrs:{ type:"button", role:"option" } }, [
        filterAvatar(name),
        element("span", { className:"results-db-filter-name", text:name }),
      ]);
      choice.dataset.playerName = name;
      return choice;
    }),
    ...members.map((member) => {
      const choice = element("button", { className:"results-db-member-option", attrs:{ type:"button", role:"option", title:`Add ${member.display_name} to ${state.model.stage.label}` } }, [
        memberAvatar(member),
        element("span", { className:"results-db-filter-name", text:member.display_name }),
        element("span", { className:"results-db-add-detail", text:`@${member.username}` }),
      ]);
      choice.dataset.filterMember = member.discord_user_id;
      return choice;
    }),
  );
  const shown = matches.length + members.length > 0;
  playerFilterOptions.hidden = !shown;
  playerFilterInput.setAttribute("aria-expanded", String(shown));
}

// The closest server members to what is typed who are not in the stage or
// already chosen.
async function searchFilterMembers(){
  const term = memberSearchTerm(playerFilterInput.value);
  const searchId = ++filterMemberSearchId;
  if(!addsMembers() || term.length < 2){
    filterMembers = [];
    renderPlayerFilterOptions();
    return;
  }
  const { data, error } = await findServerMembers(term, 25);
  if(searchId !== filterMemberSearchId) return;
  const inStage = stageMemberIds();
  filterMembers = error ? [] : rankMemberMatches(data ?? [], term)
    .filter((member) => !inStage.has(member.discord_user_id) && !state.newMembers.has(member.discord_user_id))
    .slice(0, 6);
  renderPlayerFilterOptions();
}

function memberAvatar(member){
  const image = element("img", { className:"results-db-filter-avatar", attrs:{ src:member.server_avatar_url || member.avatar_url || DEFAULT_AVATAR, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
  image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
  return image;
}

// A server member chosen in the filter gets a chip and a new row of their own.
function chooseFilterMember(id){
  const member = filterMembers.find((candidate) => candidate.discord_user_id === id);
  if(!member || !addsMembers()) return;
  state.newMembers.set(member.discord_user_id, { ...member, teamId:null });
  state.filterNames.set(member.display_name, { avatar:member.server_avatar_url || member.avatar_url || DEFAULT_AVATAR, member:true });
  state.selectedPlayers.set(String(member.display_name).trim().toLowerCase(), member.display_name);
  state.armedPlayerFilter = "";
  playerFilterInput.value = "";
  hidePlayerFilterOptions();
  render();
  renderPlayerFilter(true);
  playerFilterInput.focus();
}

function updatePlayerFilterPlaceholder(){
  playerFilterInput.placeholder = (
    document.activeElement === playerFilterInput
    || playerFilterInput.value
    || state.selectedPlayers.size
  ) ? "" : addsMembers() ? "Filter players or add server members" : "Filter by individual players";
}

function renderPlayerFilter(scrollToEnd = false){
  if(!state.selectedPlayers.has(state.armedPlayerFilter)) state.armedPlayerFilter = "";
  playerFilterChips.replaceChildren(...[...state.selectedPlayers.values()].map((name) => {
    const remove = element("button", { attrs:{ type:"button", "aria-label":`Remove ${name} filter` } }, [lucideIcon("x", "results-db-chip-remove-icon")]);
    remove.dataset.removePlayer = name;
    const chip = element("span", {
      className:`editor-player-filter-chip${name.toLowerCase() === state.armedPlayerFilter ? " is-selected" : ""}`,
    }, [filterAvatar(name), element("span", { className:"results-db-filter-name", text:name }), remove]);
    chip.dataset.playerFilterToken = name;
    return chip;
  }));
  playerFilterClear.hidden = !state.selectedPlayers.size;
  updatePlayerFilterPlaceholder();
  renderPlayerFilterOptions();
  if(scrollToEnd) playerFilterEntry.scrollLeft = playerFilterEntry.scrollWidth;
}

function addPlayerFilter(name){
  const cleanName = String(name || "").trim();
  if(!cleanName) return;
  state.selectedPlayers.set(cleanName.toLowerCase(), cleanName);
  state.armedPlayerFilter = "";
  playerFilterInput.value = "";
  hidePlayerFilterOptions();
  renderPlayerFilter(true);
  refreshPlayerFilter();
  playerFilterInput.focus();
}

function removePlayerFilter(name){
  const key = String(name || "").trim().toLowerCase();
  state.selectedPlayers.delete(key);
  state.armedPlayerFilter = "";
  // A new player's row goes with their chip.
  const added = [...state.newMembers.values()].filter((member) => String(member.display_name).trim().toLowerCase() === key);
  dropNewMembers(added);
  if(added.length) render();
  renderPlayerFilter();
  refreshPlayerFilter();
}

// Applies the player filter, switching the stroke table between its team
// sections and its flat list when a filter is added or the last one removed.
function refreshPlayerFilter(){
  if(tables.dataset.layout && tables.dataset.layout !== (strokeGrouped(state.model) ? "grouped" : "flat")) render();
  else applyFilter();
}

function showDefaultView(){
  state.sort = null;
  dropNewMembers([...state.newMembers.values()]);
  state.selectedPlayers.clear();
  state.armedPlayerFilter = "";
  playerFilterInput.value = "";
  renderPlayerFilter();
  render();
  tables.querySelector('button[data-sort="player"]')?.focus();
}

function render({ extraGames = 0 } = {}){
  renderTitle();
  closePlayerMenu();
  state.filterNames = new Map();
  delete tables.dataset.layout;
  renderViewTabs();
  if(rostersView()){
    state.model = null;
    renderRosters();
  }else if(!state.payload || !state.stageId){
    state.model = null;
    tables.replaceChildren(element("p", { className:"results-db-empty", text:state.payload ? "This edition has no stage with results to edit." : "Nothing to edit." }));
  }else if(state.screen === "rounds"){
    renderRounds();
  }else{
    renderMatches(extraGames);
  }
  applyFilter();
  // The filter says it adds server members only where it does.
  updatePlayerFilterPlaceholder();
  updateActions();
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

async function saveMatches(){
  const rows = new Map(matchRows(state.model).map((row) => [row.id, row]));
  const players = new Map(standingPlayers(state.model).map((player) => [player.entryId, player]));
  const plans = [];
  for(const [matchId, edit] of orderedMatchDrafts(state.payload.matches, state.matchEdits)){
    const row = rows.get(matchId);
    if(!row){
      state.rowErrors.set(matchId, "This match was removed since you loaded it. Cancel to see the latest results.");
      continue;
    }
    const values = matchEditFromInputs(row, state.model, edit);
    if(values.errors.length){
      state.rowErrors.set(matchId, values.errors.join(" "));
      continue;
    }
    plans.push({ key:matchId, edits:state.matchEdits, edit, row });
  }
  for(const [entryId, edit] of state.standingEdits){
    const player = players.get(entryId);
    if(!player){
      state.rowErrors.set(`entry:${entryId}`, "This entry was removed since you loaded it. Cancel to see the latest results.");
      continue;
    }
    const standing = standingEdit({ ...player, version:edit.version }, edit.text);
    if(standing.errors.length){
      state.rowErrors.set(`entry:${entryId}`, standing.errors.join(" "));
      continue;
    }
    plans.push({ key:entryId, errorKey:`entry:${entryId}`, edits:state.standingEdits, edit, calls:[{ fn:"results_admin_set_entry_standings", args:standing.args }] });
  }
  if(state.rowErrors.size) return { saved:0, failed:state.rowErrors.size };

  let saved = 0;
  for(const plan of plans){
    try{
      if(plan.row){
        await saveMatchDraft(plan.row, state.model, plan.edit, rpc, async () =>
          applyIdentityNames(matchStageModel(await fetchEdition(), state.stageId, { retainedColumns:state.model.columns }), identityName));
      }else{
        await saveResultCalls(plan.calls, plan.edit, rpc);
      }
      plan.edits.delete(plan.key);
      saved += 1;
    }catch(error){
      state.rowErrors.set(plan.errorKey ?? plan.key, rpcErrorMessage(error));
      if(!plan.row && isConflictError(error)) plan.edits.delete(plan.key);
    }
  }
  return { saved, failed:plans.length - saved, noun:["result", "results"] };
}

async function saveRounds(){
  const { changes, errors } = strokeChanges(state.model, state.strokeEdits);
  const added = newPlayerSaves(state.model, state.newMembers.values(), state.strokeEdits);
  if(errors.length || added.errors.length) throw new Error([...errors, ...added.errors].join(" "));
  // New players with a score or a team join the stage first: a team's on its
  // team, the rest as solo players. Their scores are then saved with the others.
  const newScores = [];
  function keepSavedMember(plan, entrantId){
    if(!entrantId) throw new Error("The saved player has no entrant ID. Reload the stage before retrying.");
    // Membership and round scores are separate transactions. Rekey the draft as
    // soon as membership succeeds, so even a later membership failure is retryable.
    const prefix = newPlayerKey(plan.member);
    for(const score of plan.scores){
      const key = `${prefix}:${score.round_key}`;
      const draft = state.strokeEdits.get(key);
      state.strokeEdits.set(`${entrantId}:${score.round_key}`, { ...draft, version:null });
      newScores.push({ entrant_id:entrantId, round_key:score.round_key, expected_version:null, score:score.score });
    }
    state.newMembers.delete(plan.member.discord_user_id);
    for(const key of state.strokeEdits.keys()) if(key.startsWith(prefix + ":")) state.strokeEdits.delete(key);
  }
  for(const plan of added.plans.filter((candidate) => candidate.teamId)){
    const saved = await rpc("results_admin_add_team_member", {
      p_stage_id:state.stageId, p_team_id:plan.teamId, p_discord_user_id:plan.member.discord_user_id,
    });
    keepSavedMember(plan, saved.entrant_id);
  }
  const solo = added.plans.filter((candidate) => !candidate.teamId);
  if(solo.length){
    const saved = await rpc("results_admin_add_stage_members", {
      p_stage_id:state.stageId, p_discord_user_ids:solo.map((plan) => plan.member.discord_user_id),
    });
    const ids = new Map((saved.entrants ?? []).map(row => [row.discord_user_id, row.entrant_id]));
    for(const plan of solo) keepSavedMember(plan, ids.get(plan.member.discord_user_id));
  }
  dropNewMembers(added.dropped);
  let saved = 0;
  for(const part of chunk([...changes, ...newScores])){
    await rpc("results_admin_set_stroke_rounds", { p_stage_id:state.stageId, p_changes:part });
    saved += part.length;
    part.forEach((change) => state.strokeEdits.delete(`${change.entrant_id}:${change.round_key}`));
  }
  state.strokeEdits.clear();
  const players = added.plans.length;
  return {
    saved, failed:0, noun:["round score", "round scores"],
    note:players ? `${joinNames(added.plans.map((plan) => plan.member.display_name))} added to ${state.model.stage.label}.` : "",
  };
}

async function save(){
  if(state.busy || !dirtyCount()) return;
  if(!confirmSettled("Save these changes")){
    setMessage("Not saved. Your changes are still here.");
    return;
  }
  state.busy = true;
  state.rowErrors.clear();
  updateActions();
  setMessage("Saving…");
  try{
    const result = state.screen === "rounds" ? await saveRounds() : await saveMatches();
    await reloadAll({ keepEdits:true });
    if(result.failed){
      setMessage(`${result.saved} saved. ${result.failed} could not be saved; see the marked ${result.failed === 1 ? "row" : "rows"}.`, "error");
    }else{
      setMessage(result.note && !result.saved ? `${result.note} Logged.`
        : `${result.note ? `${result.note} ` : ""}${result.saved} ${result.noun[result.saved === 1 ? 0 : 1]} saved and logged.`, "success");
      showSavedNotice();
    }
  }catch(error){
    // A batch that failed wrote nothing; earlier batches did. Reload either way,
    // and drop the edits only when they were made against stale values.
    await reloadAll({ keepEdits:!isConflictError(error) }).catch(() => {});
    setMessage(rpcErrorMessage(error), "error");
  }finally{
    state.busy = false;
    render();
  }
}

async function runAction(label, task){
  if(state.busy) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  state.busy = true;
  updateActions();
  setMessage(`${label}…`);
  try{
    const message = await task();
    await reloadAll();
    setMessage(message, "success");
  }catch(error){
    await reloadAll().catch(() => {});
    setMessage(rpcErrorMessage(error), "error");
  }finally{
    state.busy = false;
    updateActions();
  }
}

// ---------------------------------------------------------------------------
// Add player by name, outside the Pro League's regular-season stages
// ---------------------------------------------------------------------------

function addPlayer(){
  const input = $("resultsAddPlayerName");
  const parsed = parsePlayerName(input?.value, state.model);
  if(!parsed.ok){
    setMessage(parsed.error, "error");
    input?.focus();
    return;
  }
  const stage = state.model.stage;
  const prompt = `Add ${parsed.name} to ${stage.label}?`;
  if(!globalThis.confirm(state.notice ? `${state.notice.message}\n\n${prompt}` : prompt)) return;
  void runAction("Adding player", async () => {
    await rpc("results_admin_add_stroke_player", { p_stage_id:stage.id, p_display_name:parsed.name });
    return `${parsed.name} added to ${stage.label} and logged.`;
  });
}

function confirmChange(prompt){
  return globalThis.confirm(state.notice ? `${state.notice.message}\n\n${prompt}` : prompt);
}

// ---------------------------------------------------------------------------
// Player menu: team assignment for this stage, and mapping to a Discord member
// ---------------------------------------------------------------------------

let playerMenu = null;

function closePlayerMenu({ focus = false } = {}){
  if(!playerMenu) return;
  const { node, button, searchTimer } = playerMenu;
  clearTimeout(searchTimer);
  playerMenu = null;
  node.remove();
  if(button.isConnected){
    button.setAttribute("aria-expanded", "false");
    if(focus) button.focus();
  }
}

function positionPlayerMenu(){
  if(!playerMenu) return;
  const { node, button } = playerMenu;
  const anchor = button.getBoundingClientRect();
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  const left = Math.min(Math.max(8, anchor.right - width), globalThis.innerWidth - width - 8);
  const below = anchor.bottom + 4;
  const top = below + height > globalThis.innerHeight - 8 ? Math.max(8, anchor.top - height - 4) : below;
  node.style.left = `${left}px`;
  node.style.top = `${top}px`;
}

function menuItem(text, action, { danger = false } = {}){
  const item = element("button", { className:`results-db-menu-item${danger ? " is-danger" : ""}`, text, attrs:{ type:"button", role:"menuitem" } });
  item.addEventListener("click", action);
  return item;
}

function playerMenuItems(player){
  const { name, mapped } = playerIdentity(player);
  const items = [];
  // A new player's team is chosen now and saved with the other changes.
  if(player.isNew){
    if(state.model.stageTeams.some((team) => team.id !== player.teamId)){
      items.push(menuItem(player.teamId ? "Change team" : "Add to team", () => openTeamPicker(player)));
    }
    if(player.teamId) items.push(menuItem(`Remove from ${player.teamName}`, () => setNewPlayerTeam(player, null)));
    items.push(menuItem("Remove new player", () => {
      closePlayerMenu();
      removePlayerFilter(player.name);
    }, { danger:true }));
    return items;
  }
  // One entry opens the team picker; only teams that play in this stage are offered.
  if(state.model.stageTeams.some((team) => team.id !== player.teamId)){
    items.push(menuItem(player.teamId ? "Change team" : "Add to team", () => openTeamPicker(player)));
  }
  if(player.teamId){
    items.push(player.isCaptain
      ? menuItem("Remove captain", () => setCaptain(player, false))
      : menuItem("Make captain", () => setCaptain(player, true)));
    items.push(menuItem(`Remove from ${player.teamName}`, () => setEntryTeam(player, null), { danger:true }));
  }
  // A Pro League player is mapped by their league alias, which every season shares.
  if(state.route.competition === "proleague"){
    items.push(mapped
      ? menuItem("Remove Discord mapping", () => unmapPlayer(player), { danger:true })
      : menuItem("Map to user", () => showMemberSearch(player)));
  }
  if(!items.length){
    items.push(element("p", { className:"results-db-menu-note", text:`This stage has no teams for ${name}.` }));
  }
  return items;
}

// Opens a menu against its button; a second click on the same button closes it.
function showMenu(button, label, items){
  const wasOpen = playerMenu?.button === button;
  closePlayerMenu();
  if(wasOpen || state.busy || !canEdit()) return;
  const node = element("div", { className:"results-db-menu", attrs:{ role:"menu", "aria-label":label } });
  playerMenu = { node, button, searchTimer:0 };
  node.append(...items());
  document.body.append(node);
  button.setAttribute("aria-expanded", "true");
  positionPlayerMenu();
  node.querySelector("button")?.focus();
}

function openPlayerMenu(button){
  const key = button.dataset.playerMenu;
  const player = state.model?.players?.find((candidate) => (candidate.isNew ? candidate.entrantId : String(candidate.entryId)) === key);
  if(player) showMenu(button, `Options for ${playerLabel(player)}`, () => playerMenuItems(player));
}

function openTeamMenu(button){
  const team = state.model?.teams?.get(Number(button.dataset.teamMenu));
  if(!team) return;
  showMenu(button, `Options for ${team.name}`, () => [
    menuItem("Edit team info", () => openBrandDialog(team)),
    menuItem("Edit roster", () => openRosterDialog(team)),
    menuItem("Remove team", () => removeTeam(team), { danger:true }),
  ]);
}

// The team picker: each team of this stage in its colours, with its logo.
let teamPickerPlayer = null;

function openTeamPicker(player){
  // Focus returns to the player's menu button when the picker closes.
  closePlayerMenu({ focus:true });
  teamPickerPlayer = player;
  teamTitle.textContent = player.teamId ? "Change team" : "Add to team";
  teamOptions.replaceChildren(...state.model.stageTeams.map((team) => {
    const current = team.id === player.teamId;
    const presentation = teamPresentation(team.id);
    const option = element("button", {
      className:`results-db-team-option${presentation.style ? " has-team-style" : ""}`,
      attrs:{ type:"submit", value:String(team.id), "aria-label":current ? `${team.name}, current team` : team.name },
    });
    if(presentation.style){
      option.style.background = presentation.style.bg;
      option.style.color = presentation.style.fg;
    }
    if(presentation.logo){
      const logo = element("img", { className:"editor-team-logo", attrs:{ src:presentation.logo, alt:"", loading:"lazy" } });
      logo.addEventListener("error", () => logo.remove());
      option.append(logo);
    }
    option.append(element("span", { className:"results-db-team-option-name", text:team.name }));
    if(current) option.append(element("span", { className:"results-db-team-option-current", text:"Current" }));
    option.disabled = current;
    return option;
  }));
  teamDialog.returnValue = "";
  teamDialog.showModal();
  teamOptions.querySelector("button:not(:disabled)")?.focus();
}

teamDialog.addEventListener("close", () => {
  const player = teamPickerPlayer;
  teamPickerPlayer = null;
  const team = state.model?.stageTeams?.find((candidate) => String(candidate.id) === teamDialog.returnValue);
  if(player?.isNew && team) setNewPlayerTeam(player, team);
  else if(player && team) setEntryTeam(player, team);
});

// A new player's team, kept with the unsaved changes.
function setNewPlayerTeam(player, team){
  closePlayerMenu();
  const member = state.newMembers.get(player.member.discord_user_id);
  if(!member) return;
  member.teamId = team?.id ?? null;
  render();
}

function setEntryTeam(player, team){
  const name = playerLabel(player);
  const stage = state.model.stage.label;
  closePlayerMenu({ focus:true });
  if(state.notice && !confirmChange(team
    ? `Put ${name} on ${team.name} in ${stage}?`
    : `Remove ${name} from ${player.teamName} in ${stage}?`)) return Promise.resolve();
  return runAction(team ? "Assigning team" : "Removing from team", async () => {
    await rpc("results_admin_set_entry_team", {
      p_stage_entry_id:player.entryId,
      p_expected_version:player.entryVersion,
      p_team_id:team ? team.id : null,
    });
    return team
      ? `${name} is on ${team.name} in ${stage}. Other stages keep their rosters.`
      : `${name} is a solo player in ${stage}. Other stages keep their rosters.`;
  });
}

function setCaptain(player, captain){
  const name = playerLabel(player);
  const stage = state.model.stage.label;
  closePlayerMenu({ focus:true });
  if(state.notice && !confirmChange(captain
    ? `Make ${name} captain of ${player.teamName} in ${stage}?`
    : `Remove ${name} as captain of ${player.teamName} in ${stage}?`)) return Promise.resolve();
  return runAction(captain ? "Making captain" : "Removing captain", async () => {
    await rpc("results_admin_set_captain", {
      p_stage_entry_id:player.entryId,
      p_expected_version:player.entryVersion,
      p_captain:captain,
    });
    return captain
      ? `${name} is captain of ${player.teamName} in ${stage}.`
      : `${name} is no longer captain of ${player.teamName} in ${stage}.`;
  });
}

// Team dialogs act at once, so they open only without unsaved score edits.
function canOpenTeamDialog(){
  if(!dirtyCount()) return true;
  setMessage("Save or cancel your unsaved changes first.", "error");
  return false;
}

// ---------------------------------------------------------------------------
// Edit team: one logo and pair of colours for every season with the team's name
// ---------------------------------------------------------------------------

let brandEdit = null;

function hexColor(value){
  const text = String(value || "").trim().toLowerCase();
  const hex = text.startsWith("#") ? text : `#${text}`;
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : null;
}

function renderBrandPreview(){
  if(!brandEdit) return;
  const on = brandEdit.colorsOn;
  brandPreview.classList.toggle("has-team-style", on);
  brandPreview.style.background = on ? brandEdit.bg : "";
  brandPreview.style.color = on ? brandEdit.fg : "";
  brandPreviewName.textContent = brandEdit.create ? (cleanTeamName(brandNameInput.value) || "New team") : brandEdit.team.name;
  const logo = brandEdit.file ? brandEdit.fileUrl : teamLogoUrl(brandEdit.logoPath);
  for(const image of [brandPreviewLogo, brandLogo]){
    image.hidden = !logo;
    if(logo) image.src = logo;
    else image.removeAttribute("src");
  }
  brandLogoEmpty.hidden = Boolean(logo);
  brandDrop.title = logo ? "Drop a PNG here, or click to choose another" : "Drop a PNG here, or click to choose one";
  brandLogoRemove.disabled = !logo;
  brandColors.classList.toggle("is-off", !on);
  [brandBgInput, brandFgInput, brandBgSwatch, brandFgSwatch].forEach((input) => { input.disabled = !on; });
  brandBgSwatch.value = brandEdit.bg;
  brandFgSwatch.value = brandEdit.fg;
}

function showBrandError(message){
  brandError.textContent = message;
  brandError.hidden = !message;
}

// Edit team shows a team's logo and colours; Create team (team null) asks for a
// name, with the logo and colours optional.
function openBrandDialog(team, { create = false } = {}){
  closePlayerMenu({ focus:true });
  if(!canOpenTeamDialog()) return;
  if(create && !canEdit()) return;
  if(brandEdit?.fileUrl) URL.revokeObjectURL(brandEdit.fileUrl);
  brandEdit = {
    team:create ? null : team,
    create,
    logoPath:create ? null : team.logoPath,
    file:null,
    fileUrl:"",
    colorsOn:!create && Boolean(team.colorBg && team.colorFg),
    bg:(!create && team.colorBg) || "#1c4487",
    fg:(!create && team.colorFg) || "#ffffff",
  };
  const stageLabel = state.model?.stage?.label ?? "this stage";
  // A new team is named here; an existing team's name shows beside its logo.
  brandNameInput.readOnly = !create;
  brandNameInput.required = create;
  brandNameInput.value = create ? "" : team.name;
  brandNameInput.placeholder = create ? `A new team in ${stageLabel}` : "";
  brandSave.textContent = create ? "Create team" : "Save team";
  brandTitle.textContent = create ? "Create team" : "Edit team info";
  // A settled season still warns before a new team is added to it.
  brandNotice.textContent = create ? state.notice?.message ?? "" : "";
  brandNotice.hidden = !brandNotice.textContent;
  brandColorsOn.checked = brandEdit.colorsOn;
  brandBgInput.value = brandEdit.bg;
  brandFgInput.value = brandEdit.fg;
  brandLogoInput.value = "";
  showBrandError("");
  brandSave.disabled = false;
  renderBrandPreview();
  brandDialog.returnValue = "";
  brandDialog.showModal();
  if(create) brandNameInput.focus();
}

// A logo is a square PNG of at least 512 pixels a side, within the bucket's 5 MB.
async function checkLogoFile(file){
  if(file.type !== "image/png") return "Choose a PNG file.";
  if(file.size > 5 * 1024 * 1024) return "The logo must be 5 MB or smaller.";
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if(![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => signature[index] === byte)) return "That file is not a PNG image.";
  let image;
  try{
    image = await createImageBitmap(file);
  }catch{
    return "That PNG could not be read.";
  }
  const { width, height } = image;
  image.close();
  if(width !== height) return `The logo must be square; this one is ${width} × ${height} pixels.`;
  if(width < 512) return `The logo must be at least 512 × 512 pixels; this one is ${width} × ${height}.`;
  return "";
}

// A chosen or dropped PNG previews at once; it uploads when the team is saved.
async function chooseLogoFile(file){
  if(!file || !brandEdit) return;
  const problem = await checkLogoFile(file);
  if(problem){
    brandLogoInput.value = "";
    showBrandError(problem);
    return;
  }
  if(!brandEdit) return;
  showBrandError("");
  if(brandEdit.fileUrl) URL.revokeObjectURL(brandEdit.fileUrl);
  brandEdit.file = file;
  brandEdit.fileUrl = URL.createObjectURL(file);
  renderBrandPreview();
}

brandLogoInput.addEventListener("change", () => { void chooseLogoFile(brandLogoInput.files?.[0]); });

// Dragging a file over the logo marks it as the place to drop.
for(const type of ["dragenter", "dragover"]){
  brandDrop.addEventListener(type, (event) => {
    if(!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    brandDrop.classList.add("is-dragging");
  });
}
brandDrop.addEventListener("dragleave", (event) => {
  if(!brandDrop.contains(event.relatedTarget)) brandDrop.classList.remove("is-dragging");
});
// A file dropped elsewhere in the dialog is ignored, so the browser does not open it in place of the editor.
for(const type of ["dragover", "drop"]){
  brandDialog.addEventListener(type, (event) => {
    if(!event.dataTransfer?.types?.includes("Files") || brandDrop.contains(event.target)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  });
}
brandDrop.addEventListener("drop", (event) => {
  event.preventDefault();
  brandDrop.classList.remove("is-dragging");
  const files = [...(event.dataTransfer?.files ?? [])];
  if(files.length > 1){
    showBrandError("Drop one PNG file.");
    return;
  }
  brandLogoInput.value = "";
  void chooseLogoFile(files[0]);
});

brandLogoRemove.addEventListener("click", () => {
  if(!brandEdit) return;
  if(brandEdit.fileUrl) URL.revokeObjectURL(brandEdit.fileUrl);
  Object.assign(brandEdit, { file:null, fileUrl:"", logoPath:null });
  brandLogoInput.value = "";
  renderBrandPreview();
});

brandColorsOn.addEventListener("change", () => {
  if(!brandEdit) return;
  brandEdit.colorsOn = brandColorsOn.checked;
  renderBrandPreview();
});

// Each swatch opens the system colour picker; its choice fills the hex field.
for(const [swatch, input] of [[brandBgSwatch, brandBgInput], [brandFgSwatch, brandFgInput]]){
  swatch.addEventListener("input", () => {
    input.value = swatch.value.toLowerCase();
    input.dispatchEvent(new Event("input"));
  });
}

for(const [input, key] of [[brandBgInput, "bg"], [brandFgInput, "fg"]]){
  input.addEventListener("input", () => {
    const hex = hexColor(input.value);
    input.setCustomValidity(hex ? "" : "Enter a hex colour such as #1c4487.");
    if(!hex || !brandEdit) return;
    brandEdit[key] = hex;
    renderBrandPreview();
  });
}

function cleanTeamName(value){
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

brandNameInput.addEventListener("input", () => {
  brandNameInput.setCustomValidity("");
  renderBrandPreview();
});

// Uploads a chosen logo under the team's folder; a new name every time, so a
// replaced logo is never served from a cache.
async function uploadTeamLogo(teamId, file){
  const logoPath = `${teamId}/${crypto.randomUUID()}.png`;
  const { error } = await supabase.storage.from("team-logos").upload(logoPath, file, {
    contentType:"image/png", cacheControl:"31536000", upsert:false,
  });
  if(error) throw new Error(`The logo could not be uploaded: ${error.message}`);
  return logoPath;
}

// Create team: the team first, then any logo and colours chosen for it. A team
// name that already has a logo and colours keeps those unless new ones were chosen.
async function createTeam(){
  const edit = brandEdit;
  if(!edit?.create || state.busy) return;
  const name = cleanTeamName(brandNameInput.value);
  if(!name || name.length > 60){
    showBrandError("Enter a team name of 1 to 60 characters.");
    brandNameInput.focus();
    return;
  }
  if((state.model?.stageTeams ?? []).some((team) => team.name.toLowerCase() === name.toLowerCase())){
    showBrandError(`${name} is already in ${state.model.stage.label}.`);
    brandNameInput.focus();
    return;
  }
  if(edit.colorsOn && (!hexColor(brandBgInput.value) || !hexColor(brandFgInput.value))){
    showBrandError("Enter both colours as hex codes such as #1c4487.");
    return;
  }
  if(dirtyCount()){
    showBrandError("Save or cancel your unsaved score changes first.");
    return;
  }
  const stage = state.model.stage;
  state.busy = true;
  brandSave.disabled = true;
  updateActions();
  showBrandError("");
  let created;
  try{
    created = await rpc("results_admin_add_stage_team", { p_stage_id:stage.id, p_name:name });
  }catch(error){
    showBrandError(rpcErrorMessage(error));
    state.busy = false;
    brandSave.disabled = false;
    updateActions();
    return;
  }
  brandDialog.close("saved");
  let message = `${created.name} added to ${stage.label} and logged.`;
  let tone = "success";
  try{
    await reloadAll();
    const team = state.model?.teams?.get(created.team_id);
    if(team && (edit.file || edit.colorsOn)){
      const logoPath = edit.file ? await uploadTeamLogo(team.id, edit.file) : team.logoPath;
      await rpc("results_admin_set_team_brand", {
        p_team_id:team.id,
        p_expected_version:team.brandVersion,
        p_color_bg:edit.colorsOn ? hexColor(brandBgInput.value) : team.colorBg,
        p_color_fg:edit.colorsOn ? hexColor(brandFgInput.value) : team.colorFg,
        p_logo_path:logoPath,
      });
      await reloadAll();
      const branding = [edit.file ? "logo" : "", edit.colorsOn ? "colours" : ""].filter(Boolean).join(" and ");
      message = `${created.name} added to ${stage.label} with its ${branding}, and logged.`;
    }
  }catch(error){
    message = `${created.name} was added to ${stage.label}, but its logo and colours were not saved: ${rpcErrorMessage(error)} Use Edit team info to add them.`;
    tone = "error";
    await reloadAll().catch(() => {});
  }finally{
    state.busy = false;
    brandSave.disabled = false;
    updateActions();
  }
  setMessage(message, tone);
}

async function saveBrand(){
  const edit = brandEdit;
  if(edit?.create){
    await createTeam();
    return;
  }
  if(!edit || state.busy) return;
  if(edit.colorsOn && (!hexColor(brandBgInput.value) || !hexColor(brandFgInput.value))){
    showBrandError("Enter both colours as hex codes such as #1c4487.");
    return;
  }
  if(dirtyCount()){
    showBrandError("Save or cancel your unsaved score changes first.");
    return;
  }
  state.busy = true;
  brandSave.disabled = true;
  updateActions();
  showBrandError("");
  try{
    const logoPath = edit.file ? await uploadTeamLogo(edit.team.id, edit.file) : edit.logoPath;
    await rpc("results_admin_set_team_brand", {
      p_team_id:edit.team.id,
      p_expected_version:edit.team.brandVersion,
      p_color_bg:edit.colorsOn ? hexColor(brandBgInput.value) : null,
      p_color_fg:edit.colorsOn ? hexColor(brandFgInput.value) : null,
      p_logo_path:logoPath,
    });
    brandDialog.close("saved");
    await reloadAll();
    setMessage(`${edit.team.name} saved for every season and stage with that name.`, "success");
  }catch(error){
    if(isConflictError(error)){
      brandDialog.close();
      try{
        await reloadAll();
        setMessage("Another admin changed this team. Reopen Edit team info to review the latest branding and apply your changes.", "error");
      }catch{
        setMessage("Another admin changed this team. Reload the page to get its latest branding before editing again.", "error");
      }
    }else{
      showBrandError(rpcErrorMessage(error));
    }
  }finally{
    state.busy = false;
    brandSave.disabled = false;
    updateActions();
  }
}

brandForm.addEventListener("submit", (event) => {
  if(event.submitter?.value !== "save") return;
  event.preventDefault();
  void saveBrand();
});

brandDialog.addEventListener("close", () => {
  if(brandEdit?.fileUrl) URL.revokeObjectURL(brandEdit.fileUrl);
  brandEdit = null;
});

// ---------------------------------------------------------------------------
// World Cup rosters: each year's teams, a new team, and the next year
// ---------------------------------------------------------------------------

const WORLD_CUP_FLAG_PATH = "/assets/flag-icons/4x3/";
const WORLD_CUP_PLAYER_LABELS = ["Player 1", "Player 2"];

function rostersView(){
  return state.route.competition === "worldcup" && state.route.view === "rosters";
}

function rosterTeams(){
  return worldCupRosterTeams(state.rosters, { identities:state.identities, flagFor:worldCupFlagCodeForTeam });
}

function flagImage(code, className = "results-db-wc-flag"){
  if(!/^[a-z]{2}(-[a-z]{3})?$/.test(code || "") || code === "xx") return null;
  const image = element("img", { className, attrs:{ src:`${WORLD_CUP_FLAG_PATH}${code}.svg`, alt:"", loading:"lazy", decoding:"async" } });
  image.addEventListener("error", () => image.remove(), { once:true });
  return image;
}

function avatarImage(url, known = true){
  const image = element("img", {
    className:`results-db-avatar${known ? "" : " is-unmapped"}`,
    attrs:{ src:url || DEFAULT_AVATAR, alt:"", loading:"lazy", referrerpolicy:"no-referrer" },
  });
  image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
  return image;
}

// The Results and Rosters tabs show for a World Cup year only.
function renderViewTabs(){
  const worldCup = state.route.competition === "worldcup";
  viewTabs.hidden = !worldCup;
  viewTabs.querySelectorAll("[data-view]").forEach((tab) => {
    const selected = (tab.dataset.view || "") === (state.route.view || "");
    tab.setAttribute("aria-selected", String(selected));
    tab.classList.toggle("is-active", selected);
    tab.disabled = state.busy;
  });
  const rosters = rostersView();
  playerFilter.hidden = rosters;
  stageField.hidden = rosters || editableStages(state.payload).length < 2;
}

function renderRosters(){
  const edition = state.payload?.edition;
  if(!edition){
    tables.replaceChildren(element("p", { className:"results-db-empty", text:"Nothing to edit." }));
    return;
  }
  const teams = rosterTeams();
  const toolbarLabel = (icon, text) => [lucideIcon(icon, "results-db-toolbar-icon"), element("span", { text })];
  const nextYear = nextWorldCupYear(state.editions);
  const createButton = element("button", {
    className:"editor-button is-add",
    attrs:{ type:"button", title:`Create a team for ${edition.label}: its country and two players` },
  }, toolbarLabel("users", "Create team"));
  createButton.disabled = !canEdit() || !state.rosters;
  createButton.addEventListener("click", () => openWorldCupTeamDialog());
  const yearButton = element("button", {
    className:"editor-button is-add",
    attrs:{ type:"button", title:nextYear ? `Add ${nextYear} as a draft year to build its rosters` : "Add the next World Cup year" },
  }, toolbarLabel("calendar-plus", "Add year"));
  yearButton.disabled = !canEdit() || !nextYear;
  yearButton.addEventListener("click", () => addWorldCupYear(nextYear));

  const playerCount = teams.reduce((total, team) => total + team.players.length, 0);
  const summary = element("p", {
    className:"results-db-wc-summary",
    text:`${teams.length} ${teams.length === 1 ? "team" : "teams"} · ${playerCount} ${playerCount === 1 ? "player" : "players"}`
      + (edition.status === "published" ? "" : ` · ${edition.label} is a draft, not shown on the site`),
  });
  const list = teams.length
    ? element("ul", { className:"results-db-wc-teams", attrs:{ "aria-label":`${edition.label} teams` } }, teams.map((team) => (
      element("li", { className:"results-db-wc-team" }, [
        element("div", { className:"results-db-wc-team-name" }, [
          flagImage(team.flag),
          element("span", { text:team.name }),
        ]),
        element("ul", { className:"results-db-wc-team-players" }, team.players.map((player) => (
          element("li", { className:"results-db-player" }, [
            avatarImage(player.avatar, player.known),
            element("span", { className:"results-db-player-name", text:player.name, attrs:{ title:player.username ? `@${player.username}` : player.name } }),
          ])
        ))),
      ])
    )))
    : element("p", { className:"results-db-empty", text:state.rosters ? `${edition.label} has no teams yet.` : "Unable to load the rosters." });
  tables.replaceChildren(element("section", { className:"editor-table-section results-db-wc-rosters" }, [
    element("div", { className:"results-db-table-toolbar" }, [createButton, yearButton]),
    summary,
    list,
  ]));
}

async function selectView(view){
  if(state.busy || (state.route.view || "") === view) return;
  if(!confirmDiscard()) return;
  state.busy = true;
  updateActions();
  state.route = { ...state.route, view };
  clearEdits();
  setMessage("");
  try{
    await loadEdition();
  }catch(error){
    setMessage(rpcErrorMessage(error, "Unable to load."), "error");
  }finally{
    state.busy = false;
    render();
  }
}

viewTabs.addEventListener("click", (event) => {
  const tab = event.target.closest("[data-view]");
  if(tab) void selectView(tab.dataset.view || "");
});

// Add year: the next World Cup year, as a draft. It opens on its Rosters tab.
function addWorldCupYear(year){
  if(!year || !globalThis.confirm(`Add ${year} as a draft World Cup year? It stays off the site until it is published. Adding a year cannot be undone.`)) return Promise.resolve();
  return runAction("Adding year", async () => {
    const saved = await rpc("results_admin_add_world_cup_year");
    state.route = { ...state.route, edition:saved.edition_key, stage:"", view:"rosters" };
    return `${saved.edition_key} is added as a draft, and logged. Create its teams here.`;
  });
}

// Create team: a country (its flag and the team's name) and two server members.
const wcTeam = { players:[null, null], searchIds:[0, 0], timers:[0, 0] };

function wcTeamCountries(){
  return sortWorldCupCountries(WORLD_CUP_COUNTRIES);
}

function wcTeamDraft(){
  const country = wcTeamCountries().find((candidate) => candidate.name === wcTeamCountry.value);
  return {
    country:country?.name ?? "",
    flag:country?.code ?? "",
    name:country ? nextWorldCupTeamName(state.rosters, country.name) : "",
    players:wcTeam.players,
  };
}

function showWcTeamError(message){
  wcTeamError.textContent = message;
  wcTeamError.hidden = !message;
}

function renderWcTeamPreview(){
  const draft = wcTeamDraft();
  const flag = draft.flag ? `${WORLD_CUP_FLAG_PATH}${draft.flag}.svg` : "";
  wcTeamFlag.hidden = !flag;
  if(flag) wcTeamFlag.src = flag;
  else wcTeamFlag.removeAttribute("src");
  wcTeamName.textContent = draft.name || "Choose a country";
  wcTeamSave.disabled = state.busy || worldCupTeamDraftErrors(draft, rosterTeams()).length > 0;
}

function renderWcTeamPlayer(index){
  const slot = wcTeamPlayerSlots[index];
  const chosen = wcTeam.players[index];
  const label = WORLD_CUP_PLAYER_LABELS[index];
  if(chosen){
    const clear = element("button", {
      className:"results-db-roster-icon results-db-roster-remove",
      attrs:{ type:"button", "aria-label":`Remove ${chosen.display_name} as ${label.toLowerCase()}`, title:"Choose another player" },
    }, [lucideIcon("x")]);
    clear.addEventListener("click", () => {
      wcTeam.players[index] = null;
      renderWcTeamPlayer(index);
      renderWcTeamPreview();
      slot.querySelector("input")?.focus();
    });
    slot.replaceChildren(
      element("span", { className:"results-db-wc-player-label", text:label }),
      element("div", { className:"results-db-roster-row-item results-db-wc-player-chosen" }, [
        element("div", { className:"results-db-player" }, [
          avatarImage(chosen.server_avatar_url || chosen.avatar_url),
          element("span", { className:"results-db-member-name" }, [
            element("span", { text:chosen.display_name }),
            element("span", { className:"results-db-member-username", text:`@${chosen.username}` }),
          ]),
        ]),
        clear,
      ]),
    );
    return;
  }
  const input = element("input", {
    className:"editor-player-filter-input results-db-member-input",
    attrs:{ type:"search", placeholder:"Search server members", autocomplete:"off", maxlength:"40", "aria-label":`${label}: search server members` },
  });
  const results = element("div", { className:"results-db-member-results", attrs:{ role:"listbox", "aria-label":`${label} choices` } });
  results.hidden = true;
  input.addEventListener("input", () => {
    clearTimeout(wcTeam.timers[index]);
    if(!input.value.trim()){
      wcTeam.searchIds[index] += 1;
      results.hidden = true;
      results.replaceChildren();
      return;
    }
    wcTeam.timers[index] = setTimeout(() => { void searchWcTeamPlayer(index, input.value, results); }, 200);
  });
  input.addEventListener("keydown", (event) => {
    // Escape clears the search before it closes the dialog.
    if(event.key === "Escape" && input.value){
      event.preventDefault();
      input.value = "";
      results.hidden = true;
      results.replaceChildren();
    }
  });
  slot.replaceChildren(element("span", { className:"results-db-wc-player-label", text:label }), input, results);
}

// Server members who match, marked when they already play in this year.
async function searchWcTeamPlayer(index, text, results){
  const term = memberSearchTerm(text);
  if(term.length < 2){
    results.hidden = false;
    results.replaceChildren(element("p", { className:"results-db-menu-note", text:"Type at least 2 letters." }));
    return;
  }
  const searchId = ++wcTeam.searchIds[index];
  const { data, error } = await findServerMembers(term);
  if(searchId !== wcTeam.searchIds[index] || !wcTeamDialog.open) return;
  const places = worldCupRosterPlaces(rosterTeams());
  const other = wcTeam.players[1 - index];
  const members = rankMemberMatches(data ?? [], term);
  const parts = members.map((member) => {
    const team = places.get(member.discord_user_id);
    const isOther = other?.discord_user_id === member.discord_user_id;
    const choice = element("button", { className:"results-db-member", attrs:{ type:"button", role:"option" } }, [
      avatarImage(member.server_avatar_url || member.avatar_url),
      element("span", { className:"results-db-member-name" }, [
        element("span", { text:member.display_name }),
        element("span", {
          className:"results-db-member-username",
          text:team ? `@${member.username} · on ${team}` : isOther ? `@${member.username} · ${WORLD_CUP_PLAYER_LABELS[1 - index]}` : `@${member.username}`,
        }),
      ]),
    ]);
    choice.disabled = Boolean(team) || isOther;
    choice.addEventListener("click", () => {
      wcTeam.players[index] = member;
      renderWcTeamPlayer(index);
      renderWcTeamPreview();
      wcTeamPlayerSlots[1 - index].querySelector("input")?.focus();
    });
    return choice;
  });
  if(error) parts.push(element("p", { className:"results-db-menu-note is-error", text:rpcErrorMessage(error, "Unable to search members.") }));
  else if(!parts.length) parts.push(element("p", { className:"results-db-menu-note", text:`No server member matches “${term}”.` }));
  results.hidden = false;
  results.replaceChildren(...parts);
}

function openWorldCupTeamDialog(){
  if(!canOpenTeamDialog() || !state.rosters || !canEdit()) return;
  const edition = state.payload.edition;
  wcTeam.players = [null, null];
  wcTeamCopy.textContent = `A new team in ${edition.label}. Its name is its country and the next free number.`;
  wcTeamCountry.replaceChildren(
    option("", "Choose a country", true),
    ...wcTeamCountries().map((country) => option(country.name, country.name)),
  );
  showWcTeamError("");
  renderWcTeamPlayer(0);
  renderWcTeamPlayer(1);
  renderWcTeamPreview();
  wcTeamDialog.returnValue = "";
  wcTeamDialog.showModal();
  wcTeamCountry.focus();
}

wcTeamCountry.addEventListener("change", () => {
  showWcTeamError("");
  renderWcTeamPreview();
});

// Enter in a search does not submit the form (its first button is Cancel).
wcTeamForm.addEventListener("keydown", (event) => {
  if(event.key === "Enter" && event.target.matches?.("input")) event.preventDefault();
});

wcTeamForm.addEventListener("submit", (event) => {
  if(event.submitter?.value !== "save") return;
  event.preventDefault();
  void createWorldCupTeam();
});

async function createWorldCupTeam(){
  if(state.busy) return;
  const draft = wcTeamDraft();
  const errors = worldCupTeamDraftErrors(draft, rosterTeams());
  if(errors.length){
    showWcTeamError(errors.join(" "));
    return;
  }
  const edition = state.payload.edition;
  if(state.notice && !confirmChange(`Create ${draft.name} in ${edition.label}?`)) return;
  state.busy = true;
  updateActions();
  wcTeamSave.disabled = true;
  showWcTeamError("");
  try{
    const saved = await rpc("results_admin_add_world_cup_team", {
      p_edition_id:edition.id,
      p_name:draft.name,
      p_flag:draft.flag,
      p_discord_user_ids:draft.players.map((player) => player.discord_user_id),
    });
    wcTeamDialog.close();
    await reloadAll();
    setMessage(`${saved.name} is created in ${edition.label} with ${draft.players.map((player) => player.display_name).join(" and ")}, and logged.`, "success");
  }catch(error){
    showWcTeamError(rpcErrorMessage(error, "The team was not created."));
    // Another admin's team may have taken a name or a player: show the latest rosters.
    await reloadAll().catch(() => {});
  }finally{
    state.busy = false;
    updateActions();
    render();
    if(wcTeamDialog.open) renderWcTeamPreview();
  }
}

wcTeamDialog.addEventListener("close", () => {
  wcTeam.timers.forEach((timer) => clearTimeout(timer));
  wcTeam.searchIds = wcTeam.searchIds.map((id) => id + 1);
  wcTeam.players = [null, null];
});

// ---------------------------------------------------------------------------
// Edit roster: this stage's players on a team, its captain, and adding players
// ---------------------------------------------------------------------------

let rosterTeamId = null;
let rosterSearchTimer = null;
let rosterSearchId = 0;

function rosterTeam(){
  return state.model?.stageTeams?.find((candidate) => candidate.id === rosterTeamId)
    ?? state.model?.teams?.get(rosterTeamId) ?? null;
}

// The roster's changes save at once.
function rosterLocked(){
  return state.busy || !canEdit();
}

async function rosterChange(action){
  if(!canOpenTeamDialog()) return;
  await action();
  renderRosterDialog();
}

function rosterIconButton(icon, className, label, action, { pressed } = {}){
  const button = element("button", {
    className:`results-db-roster-icon ${className}`,
    attrs:{ type:"button", "aria-label":label, title:label },
  }, [lucideIcon(icon)]);
  if(pressed !== undefined) button.setAttribute("aria-pressed", String(pressed));
  button.disabled = rosterLocked();
  button.addEventListener("click", () => { void rosterChange(action); });
  return button;
}

function renderRosterDialog(){
  const model = state.model;
  const team = rosterTeamId ? model?.teams?.get(rosterTeamId) : null;
  if(!team || !rosterDialog.open){
    if(rosterDialog.open) rosterDialog.close();
    return;
  }
  const section = strokeDefaultSections(model, playerLabel).find((candidate) => candidate.team?.id === team.id);
  const players = section?.players ?? [];
  rosterList.replaceChildren(...(players.length ? players.map((player) => {
    const { name, avatar, member } = playerIdentity(player);
    const image = element("img", { className:`results-db-avatar${member ? "" : " is-unmapped"}`, attrs:{ src:avatar, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
    image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
    return element("li", { className:"results-db-roster-row-item" }, [
      // The check marks the captain: a click on another player makes them captain instead.
      rosterIconButton("check", "results-db-roster-captain",
        player.isCaptain ? `${name} is captain. Remove as captain` : `Make ${name} captain`,
        () => setCaptain(player, !player.isCaptain), { pressed:player.isCaptain }),
      element("div", { className:"results-db-player" }, [
        image,
        element("span", { className:"results-db-player-name", text:name, attrs:{ title:name } }),
      ]),
      rosterIconButton("x", "results-db-roster-remove", `Remove ${name} from ${team.name}`, () => setEntryTeam(player, null)),
    ]);
  }) : [element("li", { className:"results-db-dialog-note", text:`No players are on ${team.name} in ${model.stage.label}.` })]));

  // A team's four rows under it on the public page hold at most four players.
  const full = players.length >= 4;
  rosterSearch.disabled = rosterLocked() || full;
  rosterSearch.placeholder = full ? `${team.name} has four players. Remove one to add another.` : "Search to add a player";
  if(full) rosterSearch.value = "";
  if(rosterSearch.value.trim()) void searchRoster(rosterSearch.value);
  else hideRosterResults();
}

function openRosterDialog(team){
  closePlayerMenu({ focus:true });
  if(!canOpenTeamDialog()) return;
  rosterTeamId = team.id;
  rosterSearch.value = "";
  rosterError.hidden = true;
  rosterDialog.showModal();
  renderRosterDialog();
}

function hideRosterResults(){
  rosterSearchId += 1;
  rosterResults.hidden = true;
  rosterResults.replaceChildren();
}

function rosterChoice({ avatar, name, detail, disabled = false, onChoose }){
  const image = element("img", { className:"results-db-avatar", attrs:{ src:avatar || DEFAULT_AVATAR, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
  image.addEventListener("error", () => { image.src = DEFAULT_AVATAR; }, { once:true });
  const choice = element("button", { className:"results-db-member", attrs:{ type:"button", role:"option" } }, [
    image,
    element("span", { className:"results-db-member-name" }, [
      element("span", { text:name }),
      element("span", { className:"results-db-member-username", text:detail }),
    ]),
  ]);
  choice.disabled = disabled || rosterLocked();
  choice.addEventListener("click", () => {
    rosterSearch.value = "";
    hideRosterResults();
    void rosterChange(onChoose);
  });
  return choice;
}

// The stage's players not on this team whose name matches, then the server's
// members who match and do not already play in this stage.
async function searchRoster(text){
  const team = rosterTeam();
  const term = memberSearchTerm(text);
  if(!team || !rosterDialog.open) return;
  if(term.length < 2){
    rosterResults.hidden = false;
    rosterResults.replaceChildren(element("p", { className:"results-db-menu-note", text:"Type at least 2 letters." }));
    return;
  }
  const searchId = ++rosterSearchId;
  const lower = term.toLowerCase();
  const stagePlayers = state.model.players
    .filter((player) => player.teamId !== team.id)
    .filter((player) => [player.name, playerLabel(player)].some((name) => String(name).toLowerCase().includes(lower)))
    .slice(0, 6);
  const { data, error } = await findServerMembers(term);
  if(searchId !== rosterSearchId || !rosterDialog.open) return;

  // A member whose player is in this stage is chosen by that player.
  const inStage = new Map(state.model.players.map((player) => [state.identities.get(player.entrantId)?.resolved_discord_user_id, player]));
  inStage.delete(undefined);
  inStage.delete(null);
  const listed = new Set(stagePlayers.map((player) => player.entrantId));
  const members = (data ?? []).filter((member) => !listed.has(inStage.get(member.discord_user_id)?.entrantId));

  const parts = [];
  if(stagePlayers.length){
    parts.push(element("p", { className:"results-db-roster-results-label", text:`In ${state.model.stage.label}` }));
    stagePlayers.forEach((player) => {
      const { name, avatar } = playerIdentity(player);
      parts.push(rosterChoice({
        avatar, name,
        detail:player.teamId ? `Moves from ${player.teamName}` : "Solo player",
        onChoose:() => setEntryTeam(player, team),
      }));
    });
  }
  if(members.length){
    parts.push(element("p", { className:"results-db-roster-results-label", text:"Server members" }));
    members.forEach((member) => {
      const player = inStage.get(member.discord_user_id);
      const onTeam = player?.teamId === team.id;
      parts.push(rosterChoice({
        avatar:member.server_avatar_url || member.avatar_url,
        name:member.display_name,
        detail:onTeam ? `On ${team.name}` : player ? `@${member.username} · ${player.teamId ? `moves from ${player.teamName}` : "solo player"}` : `@${member.username}`,
        disabled:onTeam,
        onChoose:() => addTeamMember(member, team),
      }));
    });
  }
  if(error) parts.push(element("p", { className:"results-db-menu-note is-error", text:rpcErrorMessage(error, "Unable to search members.") }));
  else if(!parts.length) parts.push(element("p", { className:"results-db-menu-note", text:`No player or server member matches “${term}”.` }));
  rosterResults.hidden = false;
  rosterResults.replaceChildren(...parts);
}

// A server member joins the team in this stage: their player in this season,
// or a new player mapped to them.
function addTeamMember(member, team){
  const stage = state.model.stage;
  if(state.notice && !confirmChange(`Add ${member.display_name} to ${team.name} in ${stage.label}?`)) return Promise.resolve();
  return runAction("Adding player", async () => {
    const saved = await rpc("results_admin_add_team_member", {
      p_stage_id:stage.id, p_team_id:team.id, p_discord_user_id:member.discord_user_id,
    });
    return `${saved.display_name} is on ${team.name} in ${stage.label}, and logged.`;
  });
}

rosterSearch.addEventListener("input", () => {
  clearTimeout(rosterSearchTimer);
  if(!rosterSearch.value.trim()){
    hideRosterResults();
    return;
  }
  rosterSearchTimer = setTimeout(() => { void searchRoster(rosterSearch.value); }, 200);
});

rosterSearch.addEventListener("keydown", (event) => {
  // Escape clears the search before it closes the dialog.
  if(event.key === "Escape" && rosterSearch.value){
    event.preventDefault();
    rosterSearch.value = "";
    hideRosterResults();
  }
});

rosterDialog.addEventListener("close", () => {
  rosterTeamId = null;
  clearTimeout(rosterSearchTimer);
  rosterSearch.value = "";
  hideRosterResults();
});

// Current, human members of the server whose names match, by display name.
function findServerMembers(term, limit = 8){
  const pattern = `*${term}*`;
  return supabase
    .from("discord_guild_members")
    .select("discord_user_id,display_name,username,avatar_url,server_avatar_url")
    .eq("is_current_member", true)
    .eq("is_bot", false)
    .or(`display_name.ilike.${pattern},username.ilike.${pattern},nickname.ilike.${pattern},global_name.ilike.${pattern}`)
    .order("display_name")
    .limit(limit);
}

function showMemberSearch(player){
  if(!playerMenu) return;
  const { node } = playerMenu;
  const input = element("input", {
    className:"editor-player-filter-input results-db-member-input",
    attrs:{ type:"search", placeholder:"Search server members", autocomplete:"off", "aria-label":`Search server members to map ${player.name}` },
  });
  const results = element("div", { className:"results-db-member-results", attrs:{ role:"listbox", "aria-label":"Server members" } }, [
    element("p", { className:"results-db-menu-note", text:"Type at least 2 letters." }),
  ]);
  node.replaceChildren(input, results);
  node.classList.add("is-search");
  input.value = player.name;
  input.addEventListener("input", () => {
    clearTimeout(playerMenu?.searchTimer);
    if(playerMenu) playerMenu.searchTimer = setTimeout(() => { void searchMembers(player, input.value, results); }, 200);
  });
  positionPlayerMenu();
  input.focus();
  input.select();
  void searchMembers(player, input.value, results);
}

async function searchMembers(player, text, results){
  const term = memberSearchTerm(text);
  if(term.length < 2){
    results.replaceChildren(element("p", { className:"results-db-menu-note", text:"Type at least 2 letters." }));
    positionPlayerMenu();
    return;
  }
  const { data, error } = await findServerMembers(term);
  if(!playerMenu || !results.isConnected) return;
  if(error){
    results.replaceChildren(element("p", { className:"results-db-menu-note is-error", text:rpcErrorMessage(error, "Unable to search members.") }));
  }else if(!data?.length){
    results.replaceChildren(element("p", { className:"results-db-menu-note", text:`No server member matches “${term}”.` }));
  }else{
    const taken = new Set([...state.identities.values()].map((identity) => identity.resolved_discord_user_id).filter(Boolean));
    results.replaceChildren(...data.map((member) => {
      const avatar = element("img", { className:"results-db-avatar", attrs:{ src:member.server_avatar_url || member.avatar_url || DEFAULT_AVATAR, alt:"", loading:"lazy", referrerpolicy:"no-referrer" } });
      avatar.addEventListener("error", () => { avatar.src = DEFAULT_AVATAR; }, { once:true });
      const inUse = taken.has(member.discord_user_id);
      const choice = element("button", {
        className:"results-db-member",
        attrs:{ type:"button", role:"option", title:inUse ? "Already mapped to a player in this season" : `@${member.username}` },
      }, [
        avatar,
        element("span", { className:"results-db-member-name" }, [
          element("span", { text:member.display_name }),
          element("span", { className:"results-db-member-username", text:inUse ? "Already mapped this season" : `@${member.username}` }),
        ]),
      ]);
      choice.disabled = inUse;
      choice.addEventListener("click", () => mapPlayer(player, member));
      return choice;
    }));
  }
  positionPlayerMenu();
}

// Mapping adds the player's league alias: every Pro League season with this
// name, and the member's player page, link to that member.
function mapPlayer(player, member){
  closePlayerMenu({ focus:true });
  if(!confirmChange(`Map ${player.name} to ${member.display_name} (@${member.username})? Every Pro League season with this name, and ${member.display_name}'s player page, will use this mapping.`)) return;
  void runAction("Mapping player", async () => {
    await rpc("results_admin_map_player", { p_entrant_id:player.entrantId, p_discord_user_id:member.discord_user_id });
    return `${player.name} is mapped to ${member.display_name} in every Pro League season.`;
  });
}

// Removing deactivates the league alias, so no season links this name to the member.
function unmapPlayer(player){
  const snapshot = state.identities.get(player.entrantId)?.mapping_snapshot;
  if(!snapshot){
    closePlayerMenu({ focus:true });
    setMessage("Reload this player's mapping before removing it.", "error");
    return;
  }
  const { name } = playerIdentity(player);
  closePlayerMenu({ focus:true });
  if(!confirmChange(`Remove the Discord mapping from ${player.name}${name !== player.name ? ` (now shown as ${name})` : ""}? Every Pro League season with this name, and the member's player page, stop linking them. Undo can restore it.`)) return;
  void runAction("Removing mapping", async () => {
    await rpc("results_admin_unmap_player", { p_entrant_id:player.entrantId, p_expected_mapping:snapshot });
    return `${player.name} is no longer mapped to a Discord user.`;
  });
}

// ---------------------------------------------------------------------------
// Seasons and stages
// ---------------------------------------------------------------------------

// Opens a new season or stage once it is made: the editor moves to it.
function openPeriod(editionKey, stageKey){
  state.route = { ...state.route, edition:editionKey, stage:stageKey };
  state.sort = null;
  state.selectedPlayers.clear();
}

function addSeason(){
  if(!canEdit()) return;
  const number = nextSeasonNumber(state.editions);
  if(!globalThis.confirm(`Add Season ${number} to the Pro League with a blank Stage 1?`)) return;
  void runAction("Adding season", async () => {
    const saved = await rpc("results_admin_add_season", { p_competition:"proleague" });
    openPeriod(saved.edition_key, saved.stage_key);
    return `Season ${saved.edition_key} added with a blank Stage 1, and logged.`;
  });
}

function openStageDialog(){
  if(!canEdit() || state.busy) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  const options = stageAddOptions(state.payload);
  stageRegularLabel.textContent = options.regular.label;
  stageRegular.disabled = !options.regular.available;
  stageRegularOption.title = options.regular.reason;
  stageChampionship.disabled = !options.championship.available;
  stageChampionshipOption.title = options.championship.reason;
  stageRegular.checked = options.regular.available;
  stageChampionship.checked = !options.regular.available && options.championship.available;
  stageConfirm.disabled = !options.regular.available && !options.championship.available;
  stageDialog.returnValue = "";
  stageDialog.showModal();
}

stageDialog.addEventListener("close", () => {
  if(stageDialog.returnValue !== "confirm") return;
  const kind = stageChampionship.checked ? "championship" : stageRegular.checked ? "regular" : "";
  if(!kind || !state.payload) return;
  const edition = state.payload.edition;
  void runAction("Adding stage", async () => {
    const saved = await rpc("results_admin_add_stage", { p_edition_id:edition.id, p_kind:kind });
    openPeriod(edition.edition_key, saved.stage_key);
    return kind === "championship"
      ? `Championship added to ${edition.label} and logged.`
      : `Stage ${saved.stage_key.replace("stage-", "")} added to ${edition.label} and logged.`;
  });
});

// ---------------------------------------------------------------------------
// Delete stage, delete season: kept in the database, restored from the logs
// ---------------------------------------------------------------------------

const DELETE_WORD = "DELETE";

function openDeleteDialog(){
  if(!canEdit() || state.busy) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  const target = deleteTarget(state.payload, state.model?.stage);
  if(!target) return;
  deleteTitle.textContent = `${target.button}?`;
  const moves = target.moves.length ? ` ${target.moves.join(", ")}.` : "";
  deleteCopy.textContent = `${target.name} leaves the public site and the results editor. Its data is kept, and the action logs can restore it.${moves}`;
  deleteConfirm.textContent = target.button;
  deleteInput.value = "";
  deleteConfirm.disabled = true;
  deleteDialog.returnValue = "";
  deleteDialog.showModal();
  deleteInput.focus();
}

deleteInput.addEventListener("input", () => {
  deleteConfirm.disabled = deleteInput.value.trim() !== DELETE_WORD;
});

// Enter deletes only once DELETE is typed; the form's first button is Cancel.
deleteInput.addEventListener("keydown", (event) => {
  if(event.key !== "Enter") return;
  event.preventDefault();
  if(!deleteConfirm.disabled) deleteDialog.close("confirm");
});

deleteDialog.addEventListener("close", () => {
  if(deleteDialog.returnValue !== "confirm" || deleteInput.value.trim() !== DELETE_WORD) return;
  const target = deleteTarget(state.payload, state.model?.stage);
  const edition = state.payload?.edition;
  const stage = state.model?.stage;
  if(!target || !edition || !stage) return;
  if(target.kind === "season"){
    void runAction("Deleting season", async () => {
      await rpc("results_admin_delete_season", { p_edition_id:edition.id, p_confirmation:DELETE_WORD });
      openPeriod("", "");
      return `${edition.label} deleted and logged. Restore it from the action logs.`;
    });
    return;
  }
  void runAction("Deleting stage", async () => {
    await rpc("results_admin_delete_stage", { p_stage_id:stage.id, p_confirmation:DELETE_WORD });
    openPeriod(edition.edition_key, target.openStageKey);
    return `${target.name} deleted and logged. Restore it from the action logs.`;
  });
});

// ---------------------------------------------------------------------------
// Remove team: the team leaves this stage; its players stay as solo players
// ---------------------------------------------------------------------------

function removeTeam(team){
  closePlayerMenu({ focus:true });
  const entry = state.model?.stageTeams?.find((candidate) => candidate.id === team.id);
  if(!entry || !canEdit() || !canOpenTeamDialog()) return;
  const stage = state.model.stage.label;
  const count = state.model.players.filter((player) => player.teamId === team.id).length;
  const players = count === 0 ? "It has no players here."
    : `${count === 1 ? "Its player stays" : `Its ${count} players stay`} in ${stage}, with their scores, as solo players.`;
  if(!confirmChange(`Remove ${team.name} from ${stage}? ${players} Other seasons and stages keep the team. Undo can put it back.`)) return;
  void runAction("Removing team", async () => {
    const saved = await rpc("results_admin_remove_stage_team", {
      p_stage_id:state.stageId, p_team_id:team.id, p_expected_version:entry.entryVersion,
    });
    const moved = saved?.players_moved ?? 0;
    return `${team.name} removed from ${stage}${moved ? `; ${moved} ${moved === 1 ? "player is" : "players are"} now solo` : ""}. Logged.`;
  });
}

// ---------------------------------------------------------------------------
// Import teams: every team and player of the most recent earlier stage
// ---------------------------------------------------------------------------

const IMPORT_ACTIONS = { add:"added", move:"moves onto the team", keep:"already on the team" };

async function startTeamImport(){
  if(state.busy) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  state.busy = true;
  updateActions();
  setMessage("Finding the most recent teams…");
  let plan;
  try{
    plan = teamImportSummary(await rpc("results_admin_stage_team_import_preview", { p_stage_id:state.stageId }));
  }catch(error){
    setMessage(rpcErrorMessage(error), "error");
    return;
  }finally{
    state.busy = false;
    updateActions();
  }
  setMessage("");
  const stage = state.model.stage.label;
  if(!plan.source){
    setMessage(plan.kind === "championship" && !state.model.stageTeams.length
      ? "Choose the championship teams first."
      : "There is no earlier stage with teams to import from.");
    return;
  }
  if(!plan.changes){
    setMessage(`Every team and player from ${plan.sourceLabel} is already in ${stage}.`);
    return;
  }
  state.importPlan = plan;
  const { teamsAdded, playersAdded, playersMoved, captainsAssigned } = plan.counts;
  const parts = [
    teamsAdded ? `${teamsAdded} ${teamsAdded === 1 ? "team" : "teams"}` : "",
    playersAdded ? `${playersAdded} ${playersAdded === 1 ? "player" : "players"}` : "",
  ].filter(Boolean);
  importCopy.textContent = [
    state.notice?.message ?? "",
    `From ${plan.sourceLabel}: ${parts.length ? `adds ${parts.join(" and ")}` : "adds no one new"}`
      + `${playersMoved ? `, and moves ${playersMoved} ${playersMoved === 1 ? "player" : "players"} already here onto their team` : ""}`
      + `${captainsAssigned ? `, assigns ${captainsAssigned} ${captainsAssigned === 1 ? "captain" : "captains"}` : ""} in ${stage}.`
      + " Other seasons and stages keep their rosters. Undo can reverse the import.",
  ].filter(Boolean).join(" ");
  importList.replaceChildren(...plan.teams.map((team) => element("li", { className:"results-db-import-team" }, [
    element("span", { className:"results-db-dialog-player", text:team.name }),
    element("span", { text:team.listed ? `Already in ${stage}` : "Team added" }),
    team.players.length ? element("ul", { className:"results-db-import-players" }, team.players.map((player) => element("li", {}, [
      element("span", { text:`${player.name}${player.captain ? " (captain)" : ""}` }),
      element("span", { className:"results-db-dialog-source", text:[IMPORT_ACTIONS[player.action], player.assignCaptain ? "becomes captain" : ""].filter(Boolean).join(", ") }),
    ]))) : null,
  ])));
  importSkipped.hidden = true;
  importSkipped.textContent = "";
  importDialog.returnValue = "";
  importDialog.showModal();
}

importDialog.addEventListener("close", () => {
  const plan = state.importPlan;
  state.importPlan = null;
  if(importDialog.returnValue !== "confirm" || !plan) return;
  const stage = state.model?.stage?.label ?? "this stage";
  void runAction("Importing teams", async () => {
    const saved = await rpc("results_admin_import_stage_teams", { p_stage_id:state.stageId, p_source_stage_id:plan.source.stage_id, p_expected_snapshot:plan.snapshot });
    const teams = saved?.teams_added ?? 0;
    const added = saved?.players_added ?? 0;
    const moved = saved?.players_moved ?? 0;
    const captains = saved?.captains_assigned ?? 0;
    const parts = [
      teams ? `${teams} ${teams === 1 ? "team" : "teams"}` : "",
      added ? `${added} ${added === 1 ? "player" : "players"}` : "",
    ].filter(Boolean);
    return `Imported from ${plan.sourceLabel} into ${stage}: `
      + [parts.length ? `${parts.join(" and ")} added` : "", moved ? `${moved} moved onto their team` : "",
        captains ? `${captains} ${captains === 1 ? "captain" : "captains"} assigned` : ""].filter(Boolean).join(", ")
      + ". Logged.";
  });
});

// ---------------------------------------------------------------------------
// Championship: the Winner boxes send a semifinal winner to the final and
// name the champion
// ---------------------------------------------------------------------------

function setChampionshipWinner(box){
  const won = box.checked;
  // The box shows the saved winner until the change is saved.
  box.checked = !won;
  const teamId = Number(box.dataset.winner);
  const group = box.dataset.winnerGroup;
  const model = state.model;
  const team = model?.stageTeams.find((candidate) => candidate.id === teamId);
  if(!team || !canEdit() || state.busy) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  const bracket = championshipBracket(model);
  const opponent = bracket.opponent(teamId);
  const final = group === "f";
  const champion = model.stageTeams.find((candidate) => candidate.id === bracket.champion);
  const replaced = final ? champion : opponent && bracket.finalists.has(opponent.id) ? opponent : null;
  const prompt = won
    ? final
      ? `Make ${team.name} the champion${replaced ? ` instead of ${replaced.name}` : ""}?`
      : `Send ${team.name} to the final${replaced ? ` instead of ${replaced.name}` : ""}?`
    : final
      ? `Clear ${team.name} as the champion?`
      : `Take ${team.name} out of the final?`;
  // Like a captain, a winner is a click; it asks first when it replaces another team or the season is settled.
  if((state.notice || replaced) && !confirmChange(prompt)) return;
  void runAction("Saving winner", async () => {
    await rpc("results_admin_set_championship_winner", {
      p_stage_id:model.stage.id,
      p_team_id:teamId,
      p_round_group:group,
      p_won:won,
      p_expected_version:state.payload.edition.row_version,
    });
    if(final) return won ? `${team.name} won the championship. Logged.` : `${team.name} is no longer the champion. Logged.`;
    return won ? `${team.name} won the semifinal and plays the final. Logged.` : `${team.name} is out of the final. Logged.`;
  });
}

// A team of the season at an empty championship seed, with its latest
// regular-season roster.
function setChampionshipSeed(select){
  const seed = Number(select.dataset.seed);
  const teamId = Number(select.value);
  // The choice shows the saved seed (none) until the change is saved.
  select.value = "";
  const model = state.model;
  const team = state.payload?.teams?.find((candidate) => candidate.id === teamId);
  if(!team || !model || !canEdit() || state.busy) return;
  if(dirtyCount()){
    setMessage("Save or cancel your unsaved changes first.", "error");
    return;
  }
  if(state.notice && !confirmChange(`Make ${team.name} the ${seed} seed?`)) return;
  void runAction("Saving seed", async () => {
    const saved = await rpc("results_admin_set_championship_seed", {
      p_stage_id:model.stage.id, p_seed:seed, p_team_id:teamId,
    });
    const players = saved?.players ?? 0;
    return `${team.name} is the ${seed} seed${players ? ` with ${players} ${players === 1 ? "player" : "players"}` : ""}. Logged.`;
  });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

tables.addEventListener("input", (event) => {
  const target = event.target;
  // A bracket slot saves on change, apart from the match drafts.
  if(target.dataset.slotSide) return;
  if(target.dataset.cell){
    const key = target.dataset.cell;
    const [entrantId, ...roundParts] = key.split(":");
    // A new player's id is new-<Discord ID>; every other id is a number.
    const player = state.model.players.find((candidate) => String(candidate.entrantId) === entrantId);
    const cell = player?.cells[roundParts.join(":")];
    if(!cell) return;
    const original = cell.score;
    const parsed = parseStrokeScore(target.value);
    if(parsed.ok && parsed.value === original) state.strokeEdits.delete(key);
    else {
      const prior = state.strokeEdits.get(key);
      state.strokeEdits.set(key, { text:target.value, version:prior ? prior.version : cell.version });
    }
    target.closest("td").classList.toggle("is-dirty", state.strokeEdits.has(key));
    target.setCustomValidity(parsed.ok ? "" : parsed.error);
    updateLiveTotals();
    updateActions();
    return;
  }
  const standingRow = target.closest("tr[data-standing-entry]");
  if(standingRow && target.dataset.standing){
    const entryId = Number(standingRow.dataset.standingEntry);
    const player = standingPlayers(state.model).find((candidate) => candidate.entryId === entryId);
    if(!player) return;
    const text = {};
    standingRow.querySelectorAll("input[data-standing]").forEach((input) => { text[input.dataset.standing] = input.value; });
    const edit = standingEdit(player, text);
    if(edit.dirty) state.standingEdits.set(entryId, { text, version:state.standingEdits.get(entryId)?.version ?? player.version });
    else state.standingEdits.delete(entryId);
    standingRow.classList.toggle("is-dirty", state.standingEdits.has(entryId));
    if(target.dataset.standing !== "record") target.setCustomValidity(parseScoreInput(target.value, { min:-9999, max:9999 }).error ?? "");
    updateActions();
    return;
  }
  const tr = target.closest("tr[data-match-id]");
  if(!tr) return;
  const matchId = Number(tr.dataset.matchId);
  const row = matchRows(state.model).find((candidate) => candidate.id === matchId);
  if(!row) return;
  const edit = readMatchRow(tr, row);
  const values = matchEditFromInputs(row, state.model, edit);
  if(target.dataset.part) target.setCustomValidity(cellError(target.value));
  if(matchIsDirty(row, values) || values.errors.length){
    const previous = state.matchEdits.get(matchId);
    state.matchEdits.set(matchId, { ...edit, version:previous?.version ?? row.version, baseline:previous ? previous.baseline : row.baseline });
  }else state.matchEdits.delete(matchId);
  tr.classList.toggle("is-dirty", state.matchEdits.has(matchId));
  const voided = edit.outcome === "void";
  tr.querySelectorAll("input[data-part]").forEach((input) => { input.disabled = !row.editable || voided; });
  updateActions();
});
tables.addEventListener("change", (event) => {
  if(event.target.matches("input[data-winner]")){
    setChampionshipWinner(event.target);
    return;
  }
  if(event.target.matches("select[data-seed]")){
    setChampionshipSeed(event.target);
    return;
  }
  if(event.target.matches("select[data-slot-side]")){
    setMatchTeam(event.target);
    return;
  }
});
tables.addEventListener("keydown", (event) => {
  if(event.target.id !== "resultsAddPlayerName" || event.key !== "Enter") return;
  event.preventDefault();
  addPlayer();
});
tables.addEventListener("click", (event) => {
  const sort = event.target.closest("button[data-sort]");
  if(sort){
    state.sort = nextStrokeSort(state.sort, sort.dataset.sort);
    render();
    tables.querySelector(`button[data-sort="${sort.dataset.sort}"]`)?.focus();
    return;
  }
  const menu = event.target.closest("button[data-player-menu]");
  if(menu){
    openPlayerMenu(menu);
    return;
  }
  const teamMenu = event.target.closest("button[data-team-menu]");
  if(teamMenu){
    openTeamMenu(teamMenu);
    return;
  }
  const matchMenu = event.target.closest("button[data-match-menu]");
  if(matchMenu){
    openMatchMenu(matchMenu);
    return;
  }
  if(event.target.closest("button[data-default-view]")){
    showDefaultView();
    return;
  }
  if(event.target.closest("button[data-import-teams]")){
    void startTeamImport();
    return;
  }
  if(event.target.closest("button[data-delete-period]")){
    openDeleteDialog();
    return;
  }
  if(event.target.closest("button[data-add-season]")){
    addSeason();
    return;
  }
  if(event.target.closest("button[data-add-stage]")){
    openStageDialog();
    return;
  }
  if(event.target.closest("button[data-create-team]")){
    openBrandDialog(null, { create:true });
    return;
  }
  const discard = event.target.closest("button[data-discard-match]");
  if(discard){
    if(state.busy) return;
    const id = Number(discard.dataset.discardMatch);
    state.matchEdits.delete(id);
    state.rowErrors.delete(id);
    render();
    return;
  }
  if(event.target.closest("button[data-add-player]")){
    addPlayer();
    return;
  }
  if(event.target.closest("button[data-add-game]")){
    render({ extraGames:1 });
    return;
  }
  const button = event.target.closest("button[data-entry-id]");
  if(!button) return;
  const withdraw = button.dataset.withdrawn !== "true";
  const player = standingPlayers(state.model).find((candidate) => candidate.entryId === Number(button.dataset.entryId));
  if(!player) return;
  const prompt = withdraw
    ? `Withdraw ${player.name}? Every one of their matches in this stage becomes void and their round scores are removed. Undo can restore them.`
    : `Reinstate ${player.name}? Their void matches against active players become pending again, with no scores.`;
  if(!globalThis.confirm(state.notice ? `${state.notice.message}\n\n${prompt}` : prompt)) return;
  void runAction(withdraw ? "Withdrawing" : "Reinstating", async () => {
    await rpc("results_admin_set_entry_withdrawn", { p_stage_entry_id:player.entryId, p_expected_version:player.version, p_withdrawn:withdraw });
    return `${player.name} ${withdraw ? "withdrawn" : "reinstated"} and logged.`;
  });
});

saveButton.addEventListener("click", () => { void save(); });
// Cancel drops the unsaved changes and shows the latest saved results.
cancelButton.addEventListener("click", async () => {
  if(state.busy) return;
  clearEdits();
  setMessage("");
  state.busy = true;
  render();
  try{
    await reloadAll();
  }catch(error){
    setMessage(rpcErrorMessage(error, "Unable to load."), "error");
  }finally{
    state.busy = false;
    render();
  }
});
// Switches season or stage; unsaved changes are discarded only after the admin agrees.
async function selectPeriod(select, next){
  if(state.busy) return;
  if(!confirmDiscard()){
    select.value = state.route[select === editionSelect ? "edition" : "stage"];
    return;
  }
  state.busy = true;
  updateActions();
  state.route = next;
  clearEdits();
  setMessage("");
  try{
    await loadEdition();
  }catch(error){
    state.payload = null;
    state.stageId = null;
    setMessage(rpcErrorMessage(error, "Unable to load."), "error");
  }finally{
    state.busy = false;
    render();
  }
}
playerFilterInput.addEventListener("input", () => {
  updatePlayerFilterPlaceholder();
  // Server members are searched once typing pauses; the stage's players at once.
  clearTimeout(filterMemberTimer);
  filterMemberSearchId += 1;
  filterMembers = [];
  if(addsMembers() && memberSearchTerm(playerFilterInput.value).length >= 2){
    filterMemberTimer = setTimeout(() => { void searchFilterMembers(); }, 200);
  }
  if(state.armedPlayerFilter){
    state.armedPlayerFilter = "";
    renderPlayerFilter();
  }else{
    renderPlayerFilterOptions();
  }
});
playerFilterInput.addEventListener("focus", updatePlayerFilterPlaceholder);
playerFilterInput.addEventListener("blur", updatePlayerFilterPlaceholder);
playerFilterInput.addEventListener("keydown", (event) => {
  if(event.key === "Escape"){
    hidePlayerFilterOptions();
    return;
  }
  if(event.key === "Backspace" && !playerFilterInput.value){
    const next = playerFilterBackspaceState(state.selectedPlayers.keys(), state.armedPlayerFilter);
    if(!next.armedName && !next.removeName) return;
    event.preventDefault();
    if(next.removeName){
      removePlayerFilter(next.removeName);
    }else{
      state.armedPlayerFilter = next.armedName.toLowerCase();
      renderPlayerFilter(true);
    }
    return;
  }
  if(state.armedPlayerFilter){
    state.armedPlayerFilter = "";
    renderPlayerFilter();
  }
  if(event.key !== "Enter") return;
  // Enter chooses the first player listed, else the first server member.
  const firstMatch = playerFilterOptions.querySelector("[data-player-name], [data-filter-member]");
  if(!firstMatch) return;
  event.preventDefault();
  if(firstMatch.dataset.playerName) addPlayerFilter(firstMatch.dataset.playerName);
  else chooseFilterMember(firstMatch.dataset.filterMember);
});
playerFilterOptions.addEventListener("click", (event) => {
  const member = event.target.closest("[data-filter-member]");
  if(member){
    chooseFilterMember(member.dataset.filterMember);
    return;
  }
  const choice = event.target.closest("[data-player-name]");
  if(choice) addPlayerFilter(choice.dataset.playerName);
});
playerFilterChips.addEventListener("click", (event) => {
  const remove = event.target.closest("[data-remove-player]");
  if(remove){
    removePlayerFilter(remove.dataset.removePlayer);
    return;
  }
  const chip = event.target.closest("[data-player-filter-token]");
  if(!chip) return;
  state.armedPlayerFilter = chip.dataset.playerFilterToken.toLowerCase();
  renderPlayerFilter(true);
  playerFilterInput.focus();
});
playerFilterClear.addEventListener("click", () => {
  const added = state.newMembers.size;
  dropNewMembers([...state.newMembers.values()]);
  if(added) render();
  state.selectedPlayers.clear();
  state.armedPlayerFilter = "";
  playerFilterInput.value = "";
  renderPlayerFilter();
  refreshPlayerFilter();
});

document.addEventListener("pointerdown", (event) => {
  if(playerMenu && !playerMenu.node.contains(event.target) && !playerMenu.button.contains(event.target)) closePlayerMenu();
  if(playerFilterField.contains(event.target)) return;
  hidePlayerFilterOptions();
  if(state.armedPlayerFilter){
    state.armedPlayerFilter = "";
    renderPlayerFilter();
  }
});
document.addEventListener("keydown", (event) => {
  if(!playerMenu) return;
  if(event.key === "Escape"){
    event.preventDefault();
    closePlayerMenu({ focus:true });
    return;
  }
  if(event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = [...playerMenu.node.querySelectorAll("button:not(:disabled)")];
  if(!items.length || event.target.matches?.("input")) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement);
  items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
});
// The menu is placed against its button, so it closes when the page moves.
globalThis.addEventListener("scroll", (event) => {
  if(playerMenu && !playerMenu.node.contains(event.target)) closePlayerMenu();
}, true);
globalThis.addEventListener("resize", () => closePlayerMenu());

editionSelect.addEventListener("change", () => selectPeriod(editionSelect, { ...state.route, edition:editionSelect.value, stage:"" }));
stageSelect.addEventListener("change", () => selectPeriod(stageSelect, { ...state.route, stage:stageSelect.value }));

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

globalThis.addEventListener("beforeunload", (event) => {
  if(!dirtyCount()) return;
  event.preventDefault();
  event.returnValue = "";
});

async function initialize(){
  showAccess("", "", false, true);
  if(!embedded){
    const { data:sessionData, error:sessionError } = await supabase.auth.getSession();
    if(sessionError) throw sessionError;
    if(!sessionData?.session?.user){
      showAccess("Sign in with Discord to edit results.", "", true);
      return;
    }
    const { error:userError } = await supabase.auth.getUser();
    if(userError) throw userError;
    if(!await getTournamentAdminFlag(supabase)){
      showAccess("Admin access is required.", "error");
      return;
    }
  }
  state.busy = true;
  updateActions();
  try{ await reloadAll(); }finally{ state.busy = false; updateActions(); }
  accessPanel.hidden = true;
  editorPanel.hidden = false;
}

initialize().catch((error) => {
  showAccess(rpcErrorMessage(error, "Unable to load the results editor."), "error", true);
});
