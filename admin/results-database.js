import { buildAuthRedirectTo, createBrowserSupabaseClient } from "/auth/supabase-auth.js?v=20260817-singleton";
import { getTournamentAdminFlag } from "/admin/tournament-results-core.mjs?v=20260818-mobile-sticky-headers";
import { SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON, SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE, SUPER_LEAGUE_SEASON } from "/config.js?v=20260818-season-configuration";
import {
  COMPETITIONS,
  PLAYER_NAME_LIMIT,
  actionLabel,
  actionTimestamp,
  chunk,
  completionControl,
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
  parseEditorRoute,
  parsePlayerName,
  parseResultCell,
  parseScoreInput,
  parseStrokeScore,
  orderedMatchDrafts,
  saveMatchDraft,
  saveResultCalls,
  rpcErrorMessage,
  settledConfirmPrompt,
  settledEditionNotice,
  stageScreen,
  standingEdit,
  standingPlayers,
  strokeChanges,
  strokeStageModel,
} from "/admin/results-database-core.mjs?v=20261207-bracket-drafts";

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
const reloadButton = $("resultsReloadBtn");
const resetButton = $("resultsResetBtn");
const saveButton = $("resultsSaveBtn");
const filterInput = $("resultsPlayerFilter");
const competitionSelect = $("resultsCompetitionSelect");
const editionLabel = $("resultsEditionLabel");
const editionSelect = $("resultsEditionSelect");
const stageSelect = $("resultsStageSelect");
const statusBadge = $("resultsStatusBadge");
const statusCopy = $("resultsStatusCopy");
const completeButton = $("resultsCompleteBtn");
const statusSelect = $("resultsStatusSelect");
const statusButton = $("resultsStatusBtn");
const messageLine = $("resultsMessage");
const tables = $("resultsTables");
const history = $("resultsHistory");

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
};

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
  return state.matchEdits.size + state.standingEdits.size + state.strokeEdits.size;
}

function canEdit(){
  return state.payload?.edition?.can_edit === true;
}

function updateActions(){
  const count = dirtyCount();
  tables.inert = state.busy;
  statusSelect.disabled = state.busy || !state.payload;
  saveButton.disabled = state.busy || count === 0 || !canEdit();
  resetButton.disabled = state.busy || count === 0;
  reloadButton.disabled = state.busy;
  competitionSelect.disabled = state.busy;
  editionSelect.disabled = state.busy;
  stageSelect.disabled = state.busy;
  statusButton.disabled = state.busy || !state.payload || statusSelect.value === state.payload.edition.status;
  const completion = completionControl(state.payload?.edition);
  completeButton.hidden = !completion;
  if(completion){
    completeButton.textContent = completion.label;
    completeButton.title = completion.hint;
    completeButton.disabled = state.busy || !completion.enabled || count > 0;
  }
  // Tables and history are rebuilt during the reload that follows a save, while still busy.
  document.querySelectorAll("button[data-undo], button[data-entry-id], button[data-add-player], button[data-add-game]")
    .forEach((button) => { button.disabled = state.busy || (!button.dataset.undo && !canEdit()); });
  dirtyCountLabel.textContent = count ? `${count} unsaved ${count === 1 ? "change" : "changes"}` : "No unsaved changes";
  dirtyCountLabel.className = `editor-dirty-count${count ? " has-changes" : ""}`;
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
  competitionSelect.value = competition.key;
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

async function loadEdition(){
  state.payload = state.route.edition
    ? await fetchEdition()
    : null;
  const stages = editableStages(state.payload);
  const current = CURRENT_PERIODS[state.route.competition];
  const preferred = current && (current.edition === state.route.edition || current.stage === "regular") ? current.stage : "";
  const stage = stages.find((candidate) => candidate.stage_key === state.route.stage) ?? defaultStage(state.payload, preferred);
  state.route.stage = stage?.stage_key ?? "";
  state.stageId = stage?.id ?? null;
  state.screen = stageScreen(stage);
  state.notice = settledEditionNotice({ editions:state.editions, payload:state.payload, stageId:state.stageId });
  stageSelect.replaceChildren(...stages.map((candidate) => option(candidate.stage_key, candidate.label, candidate.id === state.stageId)));
  syncRoute();
  render();
  await loadHistory();
}

async function reloadAll({ keepEdits = false } = {}){
  if(!keepEdits) clearEdits();
  await loadEditions();
  await loadEdition();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderStatus(){
  const competition = COMPETITIONS[state.route.competition];
  const edition = state.payload?.edition;
  title.textContent = edition ? `${competition.label} · ${edition.label}` : competition.label;
  if(!edition){
    statusBadge.textContent = "";
    statusBadge.className = "results-db-badge";
    statusCopy.textContent = `No ${competition.editionLabel.toLowerCase()} of ${competition.label} is in the results database yet.`;
    return;
  }
  statusBadge.textContent = edition.status;
  statusBadge.className = `results-db-badge is-${edition.status}`;
  const statusText = {
    published:"Published: saves show on the public page at once.",
    draft:"Draft: hidden from the public page. Saves are kept and appear when it is published.",
    locked:"Locked before locking was retired: results cannot be edited until it is set to published.",
  }[edition.status] ?? "";
  statusCopy.replaceChildren(...[
    element("span", { text:statusText }),
    state.notice ? element("strong", { className:"results-db-settled", text:` ${state.notice.message} Saving asks you to confirm.` }) : null,
  ].filter(Boolean));
  // Editions are no longer locked; the option appears only to show an edition locked earlier.
  statusSelect.querySelector("option[value=locked]")?.remove();
  if(edition.status === "locked") statusSelect.append(option("locked", "Locked"));
  statusSelect.querySelector("option[value=locked]")?.setAttribute("disabled", "");
  statusSelect.value = edition.status;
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

function outcomeSelect(row, edit){
  const select = element("select", { className:"editor-select", attrs:{ "aria-label":`Outcome, ${row.aName} v ${row.bName}` } });
  const outcome = edit?.outcome ?? row.outcome;
  const current = outcome === "forfeit" ? `forfeit-${edit?.forfeitSide ?? row.forfeitSide}` : outcome;
  const choices = [["normal", "Normal"], ["void", "Void"]];
  // A round robin scored by games voids a withdrawn player's matches; it has no forfeits to record.
  if(state.model.scoring !== "games" || state.model.isBracket || row.outcome === "forfeit"){
    choices.splice(1, 0, ["forfeit-a", `Forfeit: ${row.aName}`], ["forfeit-b", `Forfeit: ${row.bName}`]);
  }
  select.replaceChildren(...choices.map(([value, label]) => option(value, label, value === current)));
  select.dataset.field = "outcome";
  select.disabled = !row.editable;
  return select;
}

function overrideSelect(row, edit){
  const select = element("select", { className:"editor-select", attrs:{ "aria-label":`Winner override, ${row.aName} v ${row.bName}` } });
  const current = edit?.winnerOverride ?? row.winnerOverride;
  select.replaceChildren(option("", "No override", current === ""), option("a", row.aName, current === "a"), option("b", row.bName, current === "b"));
  select.dataset.field = "override";
  select.disabled = !row.editable;
  return select;
}

function standingsTable(group, model){
  const body = element("tbody");
  const typed = model.typedStandings;
  group.players.forEach((player) => {
    const edit = state.standingEdits.get(player.entryId);
    const error = state.rowErrors.get(`entry:${player.entryId}`);
    const tr = element("tr", {
      className:[player.withdrawn ? "is-withdrawn-player" : "", edit ? "is-dirty" : "", error ? "has-error" : ""].filter(Boolean).join(" "),
      attrs:{ "data-player":player.name.toLowerCase(), "data-standing-entry":typed ? player.entryId : null },
    });
    tr.append(element("td", { className:"editor-seed-cell", text:player.slot ?? "" }));
    tr.append(element("td", { className:"editor-player-cell" }, [
      element("span", { text:player.name }),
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
  const model = matchStageModel(state.payload, state.stageId, { extraGames, retainedColumns });
  state.model = model;
  if(!model){
    tables.replaceChildren(element("p", { className:"results-db-empty", text:"This stage has no matches." }));
    return;
  }
  const showScore = model.scoring !== "games";
  const showOverride = model.isBracket || showScore;
  const gameHeads = () => model.columns.map((column) => element("th", { text:column.label }));
  const columnCount = model.columns.length * 2 + (showScore ? 2 : 0) + 5 + (showOverride ? 1 : 0);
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
        element("th", { text:"Outcome" }),
        showOverride ? element("th", { text:"Winner override" }) : null,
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
    attrs:{ "data-match-id":row.id, "data-player":`${row.aName} ${row.bName}`.toLowerCase() },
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

  tr.append(element("td", { className:"editor-player-cell", text:row.aName }));
  tr.append(...gameCells("a", row.aName));
  if(showScore) tr.append(scoreCell("a", row.aName));
  tr.append(element("td", { className:"results-db-vs", text:"v" }));
  if(showScore) tr.append(scoreCell("b", row.bName));
  tr.append(...gameCells("b", row.bName));
  tr.append(element("td", { className:"editor-player-cell results-db-side-b", text:row.bName }));
  const chipClass = row.status === "played" ? "is-played" : `is-${row.status}`;
  tr.append(element("td", { className:"results-db-result" }, [
    element("span", { className:`results-db-chip ${chipClass}`, text:matchResultLabel(row, model) }),
    error ? element("span", { className:"results-db-row-error", text:error }) : null,
    error && edit ? element("button", { className:"editor-button", text:"Discard draft", attrs:{ type:"button", "data-discard-match":row.id } }) : null,
  ]));
  tr.append(element("td", {}, [outcomeSelect(row, edit)]));
  if(showOverride) tr.append(element("td", {}, [overrideSelect(row, edit)]));
  return tr;
}

function readMatchRow(tr, row){
  const text = { score:{ ...row.score }, cells:{ a:{}, b:{} } };
  tr.querySelectorAll("input[data-part]").forEach((input) => {
    if(input.dataset.part === "score") text.score[input.dataset.side] = input.value;
    else text.cells[input.dataset.side][input.dataset.gameKey] = input.value;
  });
  const outcomeValue = tr.querySelector('select[data-field="outcome"]')?.value ?? row.outcome;
  const [outcome, forfeitSide = ""] = outcomeValue.split("-");
  const winnerOverride = tr.querySelector('select[data-field="override"]')?.value ?? row.winnerOverride;
  return { text, outcome, forfeitSide, winnerOverride };
}

function renderRounds(){
  const model = strokeStageModel(state.payload, state.stageId);
  state.model = model;
  if(!model){
    tables.replaceChildren(element("p", { className:"results-db-empty", text:"This stage has no rounds." }));
    return;
  }
  const disabled = !canEdit();
  const groupRow = element("tr", { className:"editor-header-group-row" }, [
    model.hasTeams ? element("th", { text:"Team", attrs:{ rowspan:2 } }) : null,
    element("th", { text:"Player", attrs:{ rowspan:2 } }),
    ...model.groups.map((group) => element("th", { text:group.label, attrs:{ colspan:group.rounds.length, scope:"colgroup" } })),
    element("th", { text:"Total", attrs:{ rowspan:2 } }),
    element("th", { text:"Rank", attrs:{ rowspan:2 } }),
  ].filter(Boolean));
  // A long round name (The Noptational's levels) is shortened in the header and kept as its tooltip.
  const roundRow = element("tr", { className:"editor-header-round-row" }, model.groups.flatMap((group) => group.rounds.map((round, index) => (
    element("th", { text:round.label.length > 6 ? `R${index + 1}` : round.label, attrs:{ title:round.label } })
  ))));
  const lastInGroup = new Set(model.groups.map((group) => group.rounds.at(-1).round_key));
  const body = element("tbody");
  model.players.forEach((player) => {
    const tr = element("tr", { attrs:{ "data-player":`${player.name} ${player.teamName}`.toLowerCase() } });
    if(model.hasTeams) tr.append(element("td", { className:"editor-context-cell", text:player.teamName }));
    tr.append(element("td", { className:"editor-player-cell", text:player.name }));
    model.rounds.forEach((round) => {
      const key = `${player.entrantId}:${round.round_key}`;
      const edited = state.strokeEdits.has(key);
      tr.append(element("td", {
        className:`editor-score-cell${edited ? " is-dirty" : ""}${lastInGroup.has(round.round_key) ? " editor-week-separator" : ""}`,
      }, [textInput({
        value:edited ? state.strokeEdits.get(key).text : formatScore(player.cells[round.round_key].score),
        disabled,
        error:edited ? parseStrokeScore(state.strokeEdits.get(key).text).error ?? "" : "",
        label:`${player.name}, ${round.label}`,
        dataset:{ cell:key },
      })]));
    });
    tr.append(element("td", { className:"results-db-number", text:formatScore(player.total) }));
    tr.append(element("td", { className:"results-db-number", text:player.rank ?? "" }));
    body.append(tr);
  });

  const nameInput = element("input", {
    className:"editor-player-filter-input results-db-add-input",
    attrs:{ type:"text", id:"resultsAddPlayerName", maxlength:PLAYER_NAME_LIMIT, placeholder:"New player name", autocomplete:"off", "aria-label":"New player name" },
  });
  nameInput.disabled = disabled;
  const addButton = element("button", { className:"editor-button", text:"Add player", attrs:{ type:"button" } });
  addButton.dataset.addPlayer = "1";
  addButton.disabled = disabled;

  tables.replaceChildren(element("section", { className:"editor-table-section" }, [
    element("div", { className:"editor-table-heading" }, [
      element("h2", { text:model.stage.label }),
      element("span", { text:"Blank means no round. E or 0 is even par. Totals and ranks update after saving." }),
    ]),
    element("div", { className:"editor-table-scroll" }, [
      element("table", { className:"editor-table is-pro-league results-db-rounds" }, [element("thead", {}, [groupRow, roundRow]), body]),
    ]),
    element("div", { className:"results-db-add-player" }, [
      nameInput,
      addButton,
      element("span", { className:"results-db-add-hint", text:"Adds a player without a team to this stage, after the last listed player." }),
    ]),
  ]));
}

function applyFilter(){
  const needle = filterInput.value.trim().toLowerCase();
  tables.querySelectorAll("tr[data-player]").forEach((tr) => {
    tr.hidden = Boolean(needle) && !tr.dataset.player.includes(needle);
  });
}

function render({ extraGames = 0 } = {}){
  renderStatus();
  if(!state.payload || !state.stageId){
    state.model = null;
    tables.replaceChildren(element("p", { className:"results-db-empty", text:state.payload ? "This edition has no stage with results to edit." : "Nothing to edit." }));
  }else if(state.screen === "rounds"){
    renderRounds();
  }else{
    renderMatches(extraGames);
  }
  applyFilter();
  updateActions();
}

async function loadHistory(){
  if(!state.payload){
    history.replaceChildren();
    return;
  }
  const actions = await rpc("results_admin_actions", { p_edition_id:state.payload.edition.id, p_limit:25 }) ?? [];
  if(!actions.length){
    history.replaceChildren(element("p", { className:"results-db-empty", text:"No changes have been made here in the results editor yet." }));
    return;
  }
  history.replaceChildren(...actions.map((action) => {
    let control;
    if(action.undone_at){
      control = element("span", { className:"action-log-status undone", text:"Undone" });
    }else if(action.can_undo){
      control = element("button", { className:"editor-button action-log-undo", text:"Undo", attrs:{ type:"button" } });
      control.dataset.undo = action.action_id;
      control.disabled = state.busy;
    }else{
      control = element("span", { className:"action-log-status", text:action.action_type === "undo" ? "Undo" : "Locked" });
    }
    return element("article", { className:"action-log-card" }, [
      element("div", { className:"action-log-row" }, [
        element("span", { className:"action-log-time", text:actionTimestamp(action.created_at) }),
        element("span", { className:"results-db-history-summary" }, [
          element("span", { className:"results-db-history-type", text:`${actionLabel(action)} · ${action.change_count} ${action.change_count === 1 ? "row" : "rows"}` }),
          element("span", { text:action.summary }),
        ]),
        element("span", { className:"action-log-actor" }, [element("span", { text:action.actor_username })]),
        control,
      ]),
    ]);
  }));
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
      state.rowErrors.set(matchId, "This match is no longer present. Reload before editing.");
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
      state.rowErrors.set(`entry:${entryId}`, "This entry is no longer present. Reload before editing.");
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
          matchStageModel(await fetchEdition(), state.stageId, { retainedColumns:state.model.columns }));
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
  if(errors.length) throw new Error(errors.join(" "));
  let saved = 0;
  for(const part of chunk(changes)){
    await rpc("results_admin_set_stroke_rounds", { p_stage_id:state.stageId, p_changes:part });
    saved += part.length;
    part.forEach((change) => state.strokeEdits.delete(`${change.entrant_id}:${change.round_key}`));
  }
  state.strokeEdits.clear();
  return { saved, failed:0, noun:["round score", "round scores"] };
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
      setMessage(`${result.saved} ${result.noun[result.saved === 1 ? 0 : 1]} saved and logged.`, "success");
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
    setMessage("Save or reset your unsaved changes first.", "error");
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

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

tables.addEventListener("input", (event) => {
  const target = event.target;
  if(target.dataset.cell){
    const key = target.dataset.cell;
    const [entrantId, ...roundParts] = key.split(":");
    const player = state.model.players.find((candidate) => candidate.entrantId === Number(entrantId));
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
  if(!event.target.matches("select[data-field]")) return;
  event.target.dispatchEvent(new Event("input", { bubbles:true }));
});
tables.addEventListener("keydown", (event) => {
  if(event.key === "Enter" && event.target.id === "resultsAddPlayerName"){
    event.preventDefault();
    addPlayer();
  }
});
tables.addEventListener("click", (event) => {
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

history.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-undo]");
  if(!button) return;
  const prompt = "Undo this change? The rows go back to their values before it, if nothing has changed them since.";
  if(!globalThis.confirm(state.notice ? `${state.notice.message}\n\n${prompt}` : prompt)) return;
  void runAction("Undoing", async () => {
    await rpc("results_admin_undo", { p_action_id:button.dataset.undo });
    return "Change undone and logged.";
  });
});

statusSelect.addEventListener("change", updateActions);
statusButton.addEventListener("click", () => {
  const edition = state.payload?.edition;
  const next = statusSelect.value;
  if(!edition || next === edition.status) return;
  const warning = next === "published" ? "It will show on the public page." : "It will be hidden from the public page.";
  if(!globalThis.confirm(`Set ${edition.label} to ${next}? ${warning}`)){
    statusSelect.value = edition.status;
    updateActions();
    return;
  }
  void runAction("Changing status", async () => {
    await rpc("results_admin_set_edition_status", { p_edition_id:edition.id, p_expected_version:edition.row_version, p_status:next });
    return `${edition.label} is now ${next}.`;
  });
});

completeButton.addEventListener("click", () => {
  const edition = state.payload?.edition;
  const completion = completionControl(edition);
  if(!edition || !completion?.enabled) return;
  const complete = completion.action === "complete";
  const prompt = complete
    ? `Mark ${edition.label} complete? Scores stay editable, but changing them will ask for confirmation.`
    : `Reopen ${edition.label}? It will be treated as still in progress.`;
  if(!globalThis.confirm(prompt)) return;
  void runAction(complete ? "Marking complete" : "Reopening", async () => {
    await rpc("results_admin_set_edition_complete", { p_edition_id:edition.id, p_expected_version:edition.row_version, p_complete:complete });
    return `${edition.label} ${complete ? "marked complete" : "reopened"} and logged.`;
  });
});

saveButton.addEventListener("click", () => { void save(); });
resetButton.addEventListener("click", () => {
  clearEdits();
  render();
  setMessage("Unsaved changes reset.", "success");
});
async function selectPeriod(select, next){
  if(state.busy) return;
  if(!confirmDiscard()){
    if(select) select.value = state.route[select === competitionSelect ? "competition" : select === editionSelect ? "edition" : "stage"];
    return;
  }
  state.busy = true;
  updateActions();
  state.route = next;
  clearEdits();
  setMessage("");
  try{
    if(!select || select === competitionSelect) await reloadAll();
    else await loadEdition();
  }catch(error){
    state.payload = null;
    state.stageId = null;
    history.replaceChildren();
    setMessage(rpcErrorMessage(error, "Unable to load."), "error");
  }finally{
    state.busy = false;
    render();
  }
}
reloadButton.addEventListener("click", () => selectPeriod(null, state.route));
filterInput.addEventListener("input", applyFilter);

competitionSelect.addEventListener("change", () => selectPeriod(competitionSelect, { competition:competitionSelect.value, edition:"", stage:"" }));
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
  competitionSelect.replaceChildren(...Object.values(COMPETITIONS).map((competition) => option(competition.key, competition.label)));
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
