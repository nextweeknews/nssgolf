import { CURRENT_RANKED_LEAGUE_SEASON } from "../config.js";
import { getJson, matchPlayers, rankedSeasonInfo } from "../home-leagues-data.mjs?v=7524437d6757";
import { RESORT_SEASON, liveStandings, matchAge, rankedLeague, recentMatches } from "./data.mjs?v=b1a07f7415ea";
import { avatarUrl, escapeHtml, playerProfileHref, podium, standingsTable } from "./table.mjs?v=251372d1eee5";

const leagues = [rankedLeague("resort", RESORT_SEASON), rankedLeague("nss", rankedSeasonInfo(CURRENT_RANKED_LEAGUE_SEASON).season)];
const profiles = new Map();

async function showPreview(league) {
  const panel = document.querySelector(`[data-preview="${league.game}"]`);
  const body = panel.querySelector(".ranking-preview-body");
  panel.querySelector(".ranking-season").textContent = "Season " + league.season;
  panel.querySelector(".qualifier-note")?.toggleAttribute("hidden", !league.qualifierCount);
  try {
    const players = await liveStandings(league, 25);
    for (const player of players) profiles.set(league.game + player.id, player);
    body.innerHTML = players.length ? podium(players.slice(0, 3), league) + standingsTable(players.slice(3), league) : "<p>No ranked players yet this season.</p>";
  } catch {
    body.innerHTML = '<p class="league-unavailable">Standings could not be loaded. <button type="button" class="league-retry">Try again</button></p>';
    body.querySelector("button").addEventListener("click", () => showPreview(league));
  }
}

const viewport = document.querySelector("#match-ticker");
const pauseButton = document.querySelector("#ticker-pause");
const tickerStatus = document.querySelector("#ticker-status");
const hoverCapable = matchMedia("(hover: hover)");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
let paused = false;
let visible = false;
let frame = 0;
let lastFrame = 0;
let position = 0;
let period = 0;
let rendered = "";
let touchUntil = 0;

function readingTicker() {
  return viewport.matches(":focus-within") || (hoverCapable.matches && viewport.matches(":hover")) || Date.now() < touchUntil;
}

function tick(now) {
  if (readingTicker()) { frame = 0; return; }
  const distance = Math.min(now - (lastFrame || now), 80) * 0.032;
  lastFrame = now;
  position = (position + distance) % period;
  viewport.scrollLeft = position;
  frame = requestAnimationFrame(tick);
}

function updateMotion() {
  cancelAnimationFrame(frame);
  frame = 0;
  if (!period || paused || !visible || document.hidden || motion.matches || readingTicker()) return;
  lastFrame = 0;
  position = viewport.scrollLeft;
  frame = requestAnimationFrame(tick);
}

function measure() {
  const strip = viewport.firstElementChild;
  period = strip?.classList.contains("ticker-strip") && strip.scrollWidth > viewport.clientWidth ? strip.offsetWidth : 0;
  if (strip?.nextElementSibling) strip.nextElementSibling.hidden = !period || motion.matches;
  pauseButton.hidden = !period || motion.matches;
  updateMotion();
}
new ResizeObserver(measure).observe(viewport);
new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; updateMotion(); }).observe(viewport);
motion.addEventListener("change", measure);
document.addEventListener("visibilitychange", updateMotion);
for (const event of ["pointerenter", "pointerleave", "focusin"]) viewport.addEventListener(event, updateMotion);
viewport.addEventListener("focusout", () => requestAnimationFrame(updateMotion));
viewport.addEventListener("touchstart", () => { touchUntil = Infinity; updateMotion(); }, { passive: true });
function finishTouch() {
  touchUntil = Date.now() + 1600;
  setTimeout(updateMotion, 1650);
}
for (const event of ["touchend", "touchcancel"]) viewport.addEventListener(event, finishTouch, { passive: true });
pauseButton.addEventListener("click", () => {
  paused = !paused;
  pauseButton.setAttribute("aria-pressed", String(paused));
  pauseButton.textContent = paused ? "Resume" : "Pause";
  updateMotion();
});

function matchCard(match) {
  const league = match.league;
  const date = new Date(match.timestamp);
  return `<article class="ticker-match" data-game="${league.game}"><header><strong>${league.name}</strong><time datetime="${date.toISOString()}" data-ts="${match.timestamp}" title="${escapeHtml(date.toLocaleString(undefined, { dateStyle:"long", timeStyle:"short" }))}">${matchAge(match.timestamp)}</time></header>
    <ol>${matchPlayers(match).map(player => {
      const profile = profiles.get(league.game + player.player_id);
      const name = escapeHtml(player.display_name || profile?.name || "Player");
      const delta = player.delta;
      const direction = delta > 0 ? "gain" : delta < 0 ? "loss" : "";
      const change = !Number.isFinite(delta) ? "—" : `${delta > 0 ? "▲" : delta < 0 ? "▼" : ""}${Math.abs(delta)}`;
      return `<li><span class="ticker-place">${player.place}</span><a ${playerProfileHref(player.player_id)} title="${name}"><img src="${avatarUrl(player.avatar_url || profile?.avatar)}" alt="" width="20" height="20" loading="lazy"><span>${name}</span></a><span class="ticker-delta ${direction}">${change}</span></li>`;
    }).join("")}</ol></article>`;
}

async function matchProfiles(league, matches) {
  const ids = [...new Set(matches.flatMap(matchPlayers).map(row => row.player_id))].filter(id => id && !profiles.has(league.game + id));
  if (!ids.length) return;
  try {
    for (let start = 0; start < ids.length; start += 100) {
      const batch = ids.slice(start, start + 100);
      const url = new URL(league.matchesApi + "/players/profiles");
      let options;
      if (league.game === "resort") url.searchParams.set("ids", batch.join(","));
      else options = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ player_ids: batch }) };
      const result = await getJson(url, options);
      for (const [id, profile] of Object.entries(result.profiles || {})) {
        profiles.set(league.game + id, { name: profile.name || profile.display_name, avatar: profile.avatar_url });
      }
    }
  } catch { /* Finishing order and names are present in the match itself. */ }
}

const matchFeeds = new Map();
let loading = false;
async function refreshMatches() {
  if (loading) return;
  loading = true;
  try {
    const feeds = await Promise.allSettled(leagues.map(async league => {
      const matches = await recentMatches(league);
      await matchProfiles(league, matches);
      matchFeeds.set(league.game, matches);
    }));
    const failed = leagues.filter((league, index) => feeds[index].status === "rejected");
    tickerStatus.replaceChildren();
    if (failed.length) {
      tickerStatus.append(failed.map(league => league.name).join(" and ") + " matches unavailable. ");
      const retry = document.createElement("button");
      retry.className = "league-retry";
      retry.textContent = "Try again";
      retry.onclick = refreshMatches;
      tickerStatus.append(retry);
    }
    const matches = [...matchFeeds.values()].flat().sort((a, b) => b.timestamp - a.timestamp);
    const snapshot = JSON.stringify(matches);
    if (rendered === snapshot) return;
    rendered = snapshot;
    viewport.replaceChildren();
    if (matches.length) {
      const strip = document.createElement("div");
      strip.className = "ticker-strip";
      strip.innerHTML = matches.map(matchCard).join("");
      const repeat = strip.cloneNode(true);
      repeat.setAttribute("aria-hidden", "true");
      repeat.querySelectorAll("a").forEach(link => link.tabIndex = -1);
      viewport.append(strip, repeat);
    } else if (!failed.length) {
      viewport.textContent = "No ranked matches yet.";
    }
    viewport.scrollLeft = 0;
    measure();
  } finally { loading = false; }
}

document.querySelector("#ranked-league .teamup-credit").href = leagues[1].url;
for (const league of leagues) void showPreview(league);
void refreshMatches();
setInterval(() => {
  if (document.hidden) return;
  for (const time of viewport.querySelectorAll("time[data-ts]")) time.textContent = matchAge(Number(time.dataset.ts));
}, 60000);
