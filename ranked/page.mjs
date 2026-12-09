import { CURRENT_RANKED_LEAGUE_SEASON, NSSR_RANKED_LEAGUE_SEASON } from "../config.js";
import { rankedSeasonInfo } from "../home-leagues-data.mjs?v=7524437d6757";
import { rankedLeague } from "./data.mjs?v=b1a07f7415ea";
import { seasonStandings } from "./archive.mjs?v=6b9baf011f93";
import { standingsSkeleton, standingsTable, replaceBrokenAvatars } from "./table.mjs?v=33558aa9a016";
import { markPersonalBests, refreshMatchTimes, showRecentMatches } from "./matches.mjs?v=90eafe06fef7";
import { attachHeadToHead, attachTooltips, comparisonPanel, drawPlayerCharts, playerDetail } from "./player-detail.mjs?v=2a6dd5442b3d";
import { applyServerAvatars, refreshAvatarImages, serverAvatars } from "./avatars.mjs?v=3206f7283294";
import { showMatchHistory } from "./match-history.mjs?v=ed9c3740bc47";
import { countdown, localDateTime, seasonDates } from "./season-dates.mjs?v=e44941c85170";

const game = document.body.dataset.game;
const current = game === "resort" ? NSSR_RANKED_LEAGUE_SEASON : rankedSeasonInfo(CURRENT_RANKED_LEAGUE_SEASON).season;
const picker = document.querySelector("#ranking-season");
const content = document.querySelector("#season-table");
const matches = document.querySelector("#recent-matches");
const search = document.querySelector("#player-search");
const count = document.querySelector("#ranking-count");
const seasonSpan = document.querySelector("#ranking-season-dates");
let countdownTimer = 0;
const cache = new Map();
let selection = 0;
let sortKey = "rank";
let sortDirection = "ascending";
let seasonRows = [];
let cutoffRow = null;
// Resort rows open a season detail beneath them. Histories are undefined while loading, null when unavailable.
let histories;
// Until the full season arrives (or if it fails), an opened player's own matches are fetched on their own.
let playerHistories = new Map();
let shownSeason = 0;
let shownLeague = null;
let rowsById = new Map();
const openPlayers = new Set();
// Head-to-head choices survive the table redrawing when round statistics arrive.
const comparisons = new Map();
// One list of this season's players feeds every head-to-head search.
const playerNames = document.createElement("datalist");
playerNames.id = "ranking-player-names";
document.body.append(playerNames);
let nameIndex = new Map();
let optionById = new Map();
const chartWidths = new WeakMap();
// Charts redraw when the section's width changes or the Elo panel's height follows its neighbours.
const chartResize = new ResizeObserver(entries => {
  for (const { target } of entries) {
    const state = chartWidths.get(target);
    if (!state) continue;
    const eloHeight = target.querySelector('[data-chart="elo"]')?.clientHeight ?? 0;
    if (state.width === target.clientWidth && state.eloHeight === eloHeight) continue;
    drawPlayerCharts(target, state.history, state.rating);
    state.width = target.clientWidth;
    state.eloHeight = eloHeight;
  }
});

// When the recent matches sit below the standings (narrow screens), the table stops at 25 rows until
// "Show all" is pressed, so the matches are a short scroll away. Wide screens always show every row:
// the limit only takes effect inside the stacked layout's container query.
const ROW_LIMIT = 25;
let showAllRows = false;
const showAll = document.createElement("div");
showAll.className = "ranking-show-all";
showAll.hidden = true;
showAll.innerHTML = '<button type="button" class="site-button">Show all</button>';
const showAllButton = showAll.querySelector("button");
content.after(showAll);
showAllButton.addEventListener("click", () => {
  const next = content.querySelector("tr.is-limit-end ~ tr[data-rank]");
  showAllRows = true;
  applyLimit();
  // Focus moves to the first newly shown player, where the button was.
  next?.querySelector(".ranking-player")?.focus({ preventScroll: true });
});

function applyLimit() {
  const table = content.querySelector("table");
  content.querySelector("tr.is-limit-end")?.classList.remove("is-limit-end");
  // The loading skeleton is 25 rows; a disabled button holds the real one's place beneath it.
  const loading = Boolean(table?.classList.contains("is-loading"));
  const rows = table && !loading ? [...table.tBodies[0].querySelectorAll("tr[data-rank]:not([hidden])")] : [];
  const limited = !showAllRows && !search.value.trim() && rows.length > ROW_LIMIT;
  table?.classList.toggle("is-limited", limited);
  if (limited) rows[ROW_LIMIT - 1].classList.add("is-limit-end");
  showAll.hidden = !limited && !(loading && !showAllRows);
  showAllButton.disabled = loading;
  showAllButton.setAttribute("aria-label", `Show all ${rows.length} players`);
}

for (let season = current; season >= 1; season--) picker.add(new Option(`Season ${season}`, season));
replaceBrokenAvatars(content);
replaceBrokenAvatars(matches);
setInterval(() => { if (!document.hidden) refreshMatchTimes(matches); }, 60000);

function applySort() {
  const header = content.querySelector(`button[data-sort="${sortKey}"]`).closest("th");
  content.querySelector("th[aria-sort]")?.removeAttribute("aria-sort");
  header.setAttribute("aria-sort", sortDirection);

  const ascending = sortDirection === "ascending";
  const entries = seasonRows.map(row => {
    const raw = row.cells[header.cellIndex].dataset.sortValue;
    const value = raw === undefined ? (ascending ? Infinity : -Infinity) : Number(raw);
    return { row, value, rank: Number(row.dataset.rank) };
  });
  entries.sort((a, b) => {
    if (a.value === b.value) return a.rank - b.rank;
    return ascending ? a.value - b.value : b.value - a.value;
  });
  const body = content.querySelector("tbody");
  body.append(...entries.map(entry => entry.row));
  for (const detail of body.querySelectorAll("tr.player-detail")) {
    body.querySelector(`tr[data-player="${CSS.escape(detail.dataset.detailFor)}"]`)?.after(detail);
  }
  placeCutoff();
  applyLimit();
}

// Rank and rating keep the qualifiers together, so only they draw the cutoff bar; other sorts
// scatter the qualifiers and show just their highlight. The note sits under the bar (and under an
// open detail of the last qualifier) when the qualifiers lead the table.
function placeCutoff() {
  const body = content.querySelector("tbody");
  const together = (sortKey === "rank" || sortKey === "rating") && !search.value.trim();
  content.querySelector("table").classList.toggle("shows-cutoff", together);
  if (!cutoffRow) return;
  const leading = together && (sortDirection === "ascending") === (sortKey === "rank");
  cutoffRow.hidden = !leading;
  if (leading) [...body.querySelectorAll("tr.is-qualified")].at(-1).after(cutoffRow);
  else body.append(cutoffRow);
}

const loadResortStats = () => import("./resort-stats.mjs?v=1f0cd8770224");

// A player's season history: from the full season once loaded, otherwise their own matches, fetched once.
// `history` is undefined while loading and null when unavailable; `promise` settles when it is known.
function playerHistory(id) {
  if (histories instanceof Map) return { history: histories.get(id) || [] };
  if (!playerHistories.has(id)) {
    const entry = { history: undefined };
    const league = shownLeague;
    entry.promise = loadResortStats().then(module => module.resortPlayerHistory(league, id))
      .then(history => { entry.history = history; }, () => { entry.history = null; });
    playerHistories.set(id, entry);
  }
  return playerHistories.get(id);
}

// Fills in a detail opened while its player's matches were loading, unless it has closed, the full
// season has already filled it, or another season is showing.
function refreshDetail(id, entry) {
  const detail = content.querySelector(`tr.player-detail[data-detail-for="${CSS.escape(id)}"]`);
  const row = content.querySelector(`tr[data-player="${CSS.escape(id)}"]`);
  if (!detail || !row || detail.dataset.ready || histories instanceof Map || playerHistories.get(id) !== entry) return;
  chartResize.unobserve(detail.querySelector(".player-detail-body"));
  detail.remove();
  openDetail(row);
  placeCutoff();
}

function openDetail(row) {
  const id = row.dataset.player;
  const entry = playerHistory(id);
  const { history } = entry;
  const detail = document.createElement("tr");
  detail.className = "player-detail" + (row.classList.contains("is-qualified") ? " is-qualified" : "");
  detail.id = `player-detail-${id}`;
  detail.dataset.detailFor = id;
  // A detail with its matches is kept as it is when the table redraws.
  if (Array.isArray(history)) detail.dataset.ready = "true";
  const cell = detail.insertCell();
  cell.colSpan = [...row.cells].reduce((sum, td) => sum + td.colSpan, 0);
  const self = rowsById.get(id) || { id };
  cell.innerHTML = playerDetail(self, history, shownLeague);
  row.after(detail);
  row.classList.add("is-expanded");
  row.querySelector(".ranking-toggle")?.setAttribute("aria-expanded", "true");
  detail.hidden = row.hidden;
  const body = cell.querySelector(".player-detail-body");
  attachTooltips(body, { profiles: rowsById, self: id, personalBests: () => personalBestKeys });
  drawPlayerCharts(body, history, self.rating);
  chartWidths.set(body, { history, rating: self.rating, width: body.clientWidth, eloHeight: body.querySelector('[data-chart="elo"]')?.clientHeight ?? 0 });
  chartResize.observe(body);
  if (history === undefined) entry.promise.then(() => refreshDetail(id, entry));
}

// One modal serves both detail actions; closing it (button, Escape or a click outside) stops any loading
// and empties it, and the browser returns focus to the button that opened it.
let modal = null;
// The season's personal-best rounds ("match|player"), once the full season has loaded.
let personalBestKeys = null;

function clearModal() {
  modal.stop?.();
  modal.stop = null;
  modal.querySelector(".ranked-modal-body").replaceChildren();
}

function openModal(kind, title, subtitle, { showSubtitle = true } = {}) {
  if (!modal) {
    modal = document.createElement("dialog");
    modal.className = "ranked-modal";
    modal.setAttribute("aria-labelledby", "ranked-modal-title");
    modal.setAttribute("aria-describedby", "ranked-modal-subtitle");
    modal.innerHTML = `<div class="ranked-modal-shell">
      <header class="ranked-modal-head"><div><h2 id="ranked-modal-title"></h2><p class="ranked-modal-subtitle" id="ranked-modal-subtitle"></p></div>
        <button type="button" class="ranked-modal-close" aria-label="Close"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg></button></header>
      <div class="ranked-modal-body"></div>
    </div>`;
    document.body.append(modal);
    replaceBrokenAvatars(modal);
    modal.querySelector(".ranked-modal-close").addEventListener("click", () => modal.close());
    modal.addEventListener("click", event => { if (event.target === modal) modal.close(); });
    // The close event arrives a moment later; by then the modal may already be showing something new.
    modal.addEventListener("close", () => { if (!modal.open) clearModal(); });
  }
  clearModal();
  modal.dataset.kind = kind;
  modal.querySelector("#ranked-modal-title").textContent = title;
  // Some modals name their subject only for screen readers; the title says enough on screen.
  const note = modal.querySelector(".ranked-modal-subtitle");
  note.textContent = subtitle;
  note.classList.toggle("ranking-sr-only", !showSubtitle);
  const body = modal.querySelector(".ranked-modal-body");
  body.scrollTop = 0;
  return body;
}

function openComparison(id) {
  const self = rowsById.get(id) || { id };
  const { history } = playerHistory(id);
  if (!Array.isArray(history)) return;
  const body = openModal("compare", "Head-to-head", `${self.name || "Player"} · Season ${shownLeague.season}`);
  body.innerHTML = comparisonPanel(self, playerNames.id);
  modal.showModal();
  attachTooltips(body);
  attachHeadToHead(body, {
    self, history,
    resolve: text => nameIndex.get(normalize(text)) || null,
    lookup: other => {
      const { history: theirs, promise } = playerHistory(other);
      return { row: rowsById.get(other), history: theirs, retry: () => playerHistories.delete(other), pending: theirs === undefined ? promise : null };
    },
    initial: optionById.get(comparisons.get(id)),
    onChange: other => other ? comparisons.set(id, other) : comparisons.delete(id),
  });
  body.querySelector(".h2h-search input")?.focus();
}

function openMatchHistory(id) {
  const self = rowsById.get(id) || { id };
  const count = Number.isFinite(self.matches) ? ` · ${self.matches} match${self.matches === 1 ? "" : "es"}` : "";
  const body = openModal("matches", "Recent matches", `${self.name || "Player"} · Season ${shownLeague.season}${count}`, { showSubtitle: false });
  modal.showModal();
  modal.stop = showMatchHistory(body, { league: shownLeague, playerId: id, name: self.name || "this player", profiles: rowsById, personalBests: () => personalBestKeys });
}

// Puts a detail kept across a redraw back under its player's new row.
function restoreDetail(row, detail) {
  detail.className = "player-detail" + (row.classList.contains("is-qualified") ? " is-qualified" : "");
  detail.cells[0].colSpan = [...row.cells].reduce((sum, td) => sum + td.colSpan, 0);
  row.after(detail);
  row.classList.add("is-expanded");
  row.querySelector(".ranking-toggle")?.setAttribute("aria-expanded", "true");
  detail.hidden = row.hidden;
  chartResize.observe(detail.querySelector(".player-detail-body"));
}

function toggleDetail(row) {
  const id = row.dataset.player;
  const open = content.querySelector(`tr.player-detail[data-detail-for="${CSS.escape(id)}"]`);
  if (open) {
    chartResize.unobserve(open.querySelector(".player-detail-body"));
    open.remove();
    openPlayers.delete(id);
    row.classList.remove("is-expanded");
    row.querySelector(".ranking-toggle")?.setAttribute("aria-expanded", "false");
  } else {
    openPlayers.add(id);
    openDetail(row);
  }
  placeCutoff();
}

// Search matches names without regard to case or accents.
function normalize(text) {
  return String(text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

// Names a player can be chosen by: their name, or with their rank when two players share it.
function indexPlayers(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(normalize(row.name), (counts.get(normalize(row.name)) || 0) + 1);
  nameIndex = new Map();
  optionById = new Map();
  playerNames.replaceChildren(...rows.filter(row => row.name).map(row => {
    const unique = counts.get(normalize(row.name)) === 1;
    const value = unique ? row.name : `${row.name} (#${row.rank})`;
    nameIndex.set(normalize(value), row.id);
    if (unique) nameIndex.set(normalize(row.name), row.id);
    optionById.set(row.id, value);
    return new Option(value);
  }));
}

// The toolbar search narrows the table to matching players; the cutoff and its note return when cleared.
function applySearch() {
  const table = content.querySelector("table");
  if (!table) { count.textContent = ""; return; }
  const query = normalize(search.value);
  let shown = 0;
  for (const row of seasonRows) {
    const name = row.querySelector(".ranking-player")?.title || "";
    row.hidden = Boolean(query) && !normalize(name).includes(query);
    if (!row.hidden) shown++;
  }
  for (const detail of content.querySelectorAll("tr.player-detail")) {
    detail.hidden = Boolean(content.querySelector(`tr[data-player="${CSS.escape(detail.dataset.detailFor)}"]`)?.hidden);
  }
  table.classList.toggle("is-filtered", Boolean(query));
  let empty = content.querySelector("tr.search-empty");
  if (query && !shown) {
    if (!empty) {
      empty = document.createElement("tr");
      empty.className = "search-empty";
      const cell = empty.insertCell();
      cell.colSpan = table.tHead.rows[0].cells.length;
      table.tBodies[0].prepend(empty);
    }
    empty.cells[0].textContent = `No players match “${search.value.trim()}”.`;
  } else empty?.remove();
  const total = seasonRows.length;
  count.textContent = query ? `${shown} of ${total} players` : `${total} ranked player${total === 1 ? "" : "s"}`;
  placeCutoff();
  applyLimit();
}

function renderTable(rows, league, stats, { keepDetails = true } = {}) {
  const active = content.contains(document.activeElement) ? document.activeElement : null;
  const focusedKey = active?.dataset.sort;
  const focusedPlayer = active?.classList.contains("ranking-toggle") && active.closest("tr").dataset.player;
  chartResize.disconnect();
  // Details that already show their matches move to the new table untouched, keeping any comparison
  // being typed; the rest are rebuilt.
  const kept = new Map(keepDetails ? [...content.querySelectorAll("tr.player-detail")].filter(detail => detail.dataset.ready).map(detail => [detail.dataset.detailFor, detail]) : []);
  rowsById = new Map(rows.map(row => [row.id, row]));
  if (game === "resort") indexPlayers(rows);
  content.innerHTML = standingsTable(rows, league, true, stats);
  cutoffRow = content.querySelector("tr.qualifier-cutoff");
  seasonRows = Array.from(content.querySelector("tbody").rows).filter(row => row !== cutoffRow);
  for (const id of openPlayers) {
    const row = content.querySelector(`tr[data-player="${CSS.escape(id)}"]`);
    if (!row) openPlayers.delete(id);
    else if (kept.has(id)) restoreDetail(row, kept.get(id));
    else openDetail(row);
  }
  applySort();
  applySearch();
  if (active?.isConnected && active.closest("tr.player-detail") && document.activeElement !== active) active.focus({ preventScroll: true });
  if (focusedKey) content.querySelector(`button[data-sort="${focusedKey}"]`)?.focus({ preventScroll: true });
  if (focusedPlayer) content.querySelector(`tr[data-player="${CSS.escape(focusedPlayer)}"] .ranking-toggle`)?.focus({ preventScroll: true });
}

content.addEventListener("click", event => {
  const action = event.target.closest("button[data-detail-action]");
  if (action) {
    const id = action.closest("tr.player-detail")?.dataset.detailFor;
    if (id) (action.dataset.detailAction === "compare" ? openComparison : openMatchHistory)(id);
    return;
  }
  const button = event.target.closest("button[data-sort]");
  // Anywhere on a Resort player's row opens or closes their season detail.
  const row = !button && !event.target.closest("a") && event.target.closest("tr[data-player]");
  if (row) return toggleDetail(row);
  if (!button) return;
  const key = button.dataset.sort;
  if (key === sortKey) sortDirection = sortDirection === "ascending" ? "descending" : "ascending";
  else sortDirection = ["win", "top-three", "opponent", "rating", "wins", "matches"].includes(key) ? "descending" : "ascending";
  sortKey = key;
  applySort();
});

async function showResortStats(league, rows, version, stats) {
  const loaded = await stats;
  if (version !== selection) return;
  applyResortStats(league, rows, loaded);
  // A cached season is re-read in the background; the table redraws only if anything changed, and then
  // rebuilds open details from the corrected matches.
  void loaded.refresh?.then(newer => {
    if (newer && version === selection) applyResortStats(league, rows, newer, { keepDetails: false });
  });
}

function applyResortStats(league, rows, { scores, records, archivedThrough, stale, histories: seasonHistories, personalBests }, options) {
  // Personal bests need the whole season, so their badges join the match lists once it has loaded.
  personalBestKeys = personalBests ?? null;
  markPersonalBests(matches, personalBestKeys);
  if (modal?.open) markPersonalBests(modal, personalBestKeys);
  const note = document.querySelector("#round-score-status");
  histories = seasonHistories ?? null;
  renderTable(rows, league, { scores, records }, options);
  note.replaceChildren();
  if (!records || !scores || archivedThrough || stale) {
    if (stale) note.append("The match feed is unavailable. Showing saved match statistics. ");
    if (archivedThrough) {
      const date = new Date(archivedThrough).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
      note.append(`Live round scores unavailable. Showing scores through ${date}. `);
    }
    const missing = [!scores && "Round scores", !records && "Opponent results"].filter(Boolean);
    if (missing.length) note.append(missing.join(" and ") + " unavailable. ");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "league-retry";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => { retry.disabled = true; void showSeason(); });
    note.append(retry);
  }
}

// Team Up reports general avatars; the league server's avatars replace them once looked up.
async function showServerAvatars(rows, league, version) {
  if (!rows.serverAvatars) {
    rows.serverAvatars = serverAvatars(league, rows.map(row => row.id)).then(members => applyServerAvatars(rows, members));
  }
  await rows.serverAvatars;
  if (version === selection) refreshAvatarImages(content, rowsById);
}

// Beside the season picker: a live countdown to the end of the current season, or a past season's dates.
function showSeasonDates(season) {
  clearInterval(countdownTimer);
  const dates = seasonDates(game, season);
  seasonSpan.replaceChildren();
  seasonSpan.removeAttribute("title");
  if (!dates) return;
  const time = (date, text) => Object.assign(document.createElement("time"), { dateTime: date.at.toISOString(), textContent: text ?? date.label });
  if (season !== current) {
    seasonSpan.append(time(dates.start), " – ", time(dates.end));
    return;
  }
  // The end is shown in the visitor's own time; the title keeps the league's Central time.
  seasonSpan.title = `Season ${season} ends ${dates.end.label} at 10:00 AM US Central time`;
  const end = localDateTime(dates.end.at);
  // Narrow toolbars break between the date, its time and the countdown, never inside them.
  const group = (...parts) => {
    const span = document.createElement("span");
    span.className = "ranking-nowrap";
    span.append(...parts);
    return span;
  };
  const [day, clock] = end.split(" at ");
  const endTime = time(dates.end, "");
  endTime.className = "ranking-end";
  endTime.append(group(day), clock ? " at " : "", clock ? group(clock) : "");
  const left = document.createElement("span");
  left.className = "ranking-countdown";
  seasonSpan.append("Season ends ", endTime, " ", group("(in ", left, ")"));
  const tick = () => {
    const text = countdown(dates.end.at);
    if (text) { left.textContent = text; return; }
    clearInterval(countdownTimer);
    seasonSpan.replaceChildren("Season ended ", time(dates.end, end));
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

async function showSeason() {
  const requested = Number(new URLSearchParams(location.search).get("season"));
  const season = Number.isInteger(requested) && requested > 0 && requested <= current ? requested : current;
  const league = rankedLeague(game, season);
  const version = ++selection;
  if (season !== shownSeason) { openPlayers.clear(); comparisons.clear(); playerHistories = new Map(); personalBestKeys = null; showAllRows = false; }
  // Retrying a season tries again for players whose own matches failed to load.
  for (const [id, entry] of playerHistories) if (entry.history === null) playerHistories.delete(id);
  shownSeason = season;
  shownLeague = league;
  histories = undefined;
  chartResize.disconnect();
  picker.value = String(season);
  showSeasonDates(season);
  document.querySelector("#ranking-headline").textContent = `Season ${season}`;
  const credit = document.querySelector("#teamup-credit");
  if (credit && league.url) credit.href = league.url;
  document.title = `${league.name} rankings · Season ${season}`;
  void showRecentMatches(matches, league, { personalBests: () => personalBestKeys }).then(() => { if (version === selection) markPersonalBests(matches, personalBestKeys); });
  // Round statistics load quietly behind skeleton cells; the note under the headline only reports problems.
  const note = document.querySelector("#round-score-status");
  note?.replaceChildren();
  content.setAttribute("aria-busy", "true");
  content.innerHTML = standingsSkeleton(league, true, ROW_LIMIT);
  applyLimit();
  count.textContent = "";
  // The Resort season's matches take several requests in a row, so they load alongside the standings.
  const stats = note ? loadResortStats().then(module => module.resortSeasonStats(league)).catch(() => ({})) : null;
  try {
    if (season === current || !cache.has(season)) cache.set(season, seasonStandings(league, current).catch(error => { cache.delete(season); throw error; }));
    const rows = await cache.get(season);
    if (version !== selection) return;
    if (rows.length) {
      renderTable(rows, league, note ? { pending: true } : undefined);
      void showServerAvatars(rows, league, version);
    } else content.innerHTML = "<p>No ranked players this season.</p>";
    if (note && rows.length) await showResortStats(league, rows, version, stats);
    else note?.replaceChildren();
  } catch {
    if (version !== selection) return;
    note?.replaceChildren();
    content.innerHTML = '<p>Season standings could not be loaded. <button type="button" class="league-retry">Try again</button></p>';
    content.querySelector("button").addEventListener("click", showSeason);
  } finally {
    if (version === selection) content.setAttribute("aria-busy", "false");
  }
}

search.addEventListener("input", applySearch);
search.addEventListener("keydown", event => {
  if (event.key === "Escape" && search.value) { search.value = ""; applySearch(); }
});

picker.addEventListener("change", () => {
  const url = new URL(location.href);
  url.searchParams.set("season", picker.value);
  history.pushState(null, "", url);
  void showSeason();
});
window.addEventListener("popstate", showSeason);

void showSeason();
