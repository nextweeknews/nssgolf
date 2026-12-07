import { CURRENT_RANKED_LEAGUE_SEASON } from "../config.js";
import { rankedSeasonInfo } from "../home-leagues-data.mjs?v=7524437d6757";
import { RESORT_SEASON, rankedLeague } from "./data.mjs?v=b1a07f7415ea";
import { seasonStandings } from "./archive.mjs?v=6b9baf011f93";
import { standingsTable, replaceBrokenAvatars } from "./table.mjs?v=251372d1eee5";

const game = document.body.dataset.game;
const current = game === "resort" ? RESORT_SEASON : rankedSeasonInfo(CURRENT_RANKED_LEAGUE_SEASON).season;
const picker = document.querySelector("#ranking-season");
const content = document.querySelector("#season-table");
const cache = new Map();
let selection = 0;
let sortKey = "rank";
let sortDirection = "ascending";
let seasonRows = [];

for (let season = current; season >= 1; season--) picker.add(new Option(`Season ${season}`, season));
replaceBrokenAvatars(content);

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
  content.querySelector("tbody").append(...entries.map(entry => entry.row));
}

function renderTable(rows, league, stats) {
  const focusedKey = content.contains(document.activeElement) && document.activeElement.dataset.sort;
  content.innerHTML = standingsTable(rows, league, true, stats);
  seasonRows = Array.from(content.querySelector("tbody").rows);
  applySort();
  if (focusedKey) content.querySelector(`button[data-sort="${focusedKey}"]`)?.focus({ preventScroll: true });
}

content.addEventListener("click", event => {
  const button = event.target.closest("button[data-sort]");
  if (!button) return;
  const key = button.dataset.sort;
  if (key === sortKey) sortDirection = sortDirection === "ascending" ? "descending" : "ascending";
  else sortDirection = ["win", "top-three", "opponent", "rating", "wins", "matches"].includes(key) ? "descending" : "ascending";
  sortKey = key;
  applySort();
});

async function showResortStats(league, rows, version) {
  const note = document.querySelector("#round-score-status");
  const { scores, records, archivedThrough } = await import("./resort-stats.mjs?v=22d20f970d09")
    .then(module => module.resortSeasonStats(league))
    .catch(() => ({}));
  if (version !== selection) return;
  renderTable(rows, league, { scores, records });
  note.replaceChildren();
  if (!records || !scores || archivedThrough) {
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

async function showSeason() {
  const requested = Number(new URLSearchParams(location.search).get("season"));
  const season = Number.isInteger(requested) && requested > 0 && requested <= current ? requested : current;
  const league = rankedLeague(game, season);
  const version = ++selection;
  picker.value = String(season);
  document.querySelector("#ranking-headline").textContent = `Season ${season}`;
  document.title = `${league.name} rankings · Season ${season}`;
  document.querySelector("#qualification-note").hidden = !league.qualifierCount;
  const note = document.querySelector("#round-score-status");
  if (note) note.textContent = "Loading round statistics…";
  content.setAttribute("aria-busy", "true");
  content.textContent = "Loading standings…";
  try {
    if (season === current || !cache.has(season)) cache.set(season, seasonStandings(league, current).catch(error => { cache.delete(season); throw error; }));
    const rows = await cache.get(season);
    if (version !== selection) return;
    if (rows.length) renderTable(rows, league);
    else content.innerHTML = "<p>No ranked players this season.</p>";
    if (note && rows.length) await showResortStats(league, rows, version);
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

picker.addEventListener("change", () => {
  const url = new URL(location.href);
  url.searchParams.set("season", picker.value);
  history.pushState(null, "", url);
  void showSeason();
});
window.addEventListener("popstate", showSeason);

void showSeason();
