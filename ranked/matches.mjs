import { getJson, matchPlayers, scoreLabel } from "../home-leagues-data.mjs?v=7524437d6757";
import { matchAge, matchPage } from "./data.mjs?v=b1a07f7415ea";
import { applyServerAvatars, serverAvatars } from "./avatars.mjs?v=59d32a52f0ac";
import { avatarAttrs, escapeHtml, playerProfileHref } from "./table.mjs?v=c8e3e06aee57";

const COURSES = { "18-hole": "18-hole Match", "9-hole": "9-hole Match" };

// Resort matches report the course with each player's round; NSS matches carry no course.
export function matchFormat(match) {
  for (const player of matchPlayers(match)) {
    const label = COURSES[player.stats?.course];
    if (label) return label;
  }
  return "Ranked Match";
}

function roundScore(stats) {
  const raw = String(stats?.score ?? "").trim();
  return /^[+-]?\d+$/.test(raw) ? Number(raw) : null;
}

export function matchHasScores(match) {
  return matchPlayers(match).some(player => roundScore(player.stats) !== null);
}

export function matchTime(timestamp, now = Date.now()) {
  if (now - timestamp < 60000) return "Just now";
  if (now - timestamp < 86400000) return matchAge(timestamp, now);
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

export function matchFullTime(timestamp) {
  return new Date(timestamp).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
}

// A row's key for personal bests: the match and the player.
export const roundKey = (match, player) => `${match.match_id ?? match.timestamp}|${player.player_id ?? ""}`;

export const PB_BADGE = '<span class="pb-badge"><span aria-hidden="true">PB</span><span class="ranking-sr-only">Personal best</span></span>';

// Reconcile the badges with the latest complete season, including corrected rounds.
export function markPersonalBests(root, keys) {
  if (!keys) return;
  for (const row of root.querySelectorAll("li[data-round]")) {
    const badge = row.querySelector(".pb-badge");
    if (!keys.has(row.dataset.round)) {
      badge?.remove();
      continue;
    }
    if (badge) continue;
    row.querySelector(".recent-match-player, .match-result-player")?.insertAdjacentHTML("beforeend", PB_BADGE);
  }
}

// `exact` prints the full local date and time, `columns` adds the column labels under the header,
// `links` false names players without profile links, and `highlight` marks one player's row.
export function matchCard(match, profiles = new Map(), now = Date.now(), { exact = false, columns = false, links = true, highlight = null, personalBests = null } = {}) {
  const date = new Date(match.timestamp);
  const full = escapeHtml(matchFullTime(match.timestamp));
  const scores = matchHasScores(match);
  const rows = matchPlayers(match).map(player => {
    const profile = profiles.get(String(player.player_id));
    const name = escapeHtml(player.display_name || profile?.name || "Player");
    const medal = ["", "gold", "silver", "bronze"][player.place] || "";
    const score = roundScore(player.stats);
    const elo = Number.isFinite(player.new_elo) ? Math.round(player.new_elo) : null;
    const delta = Number.isFinite(player.delta) ? Math.round(player.delta) : null;
    const direction = delta > 0 ? "gain" : delta < 0 ? "loss" : "";
    const change = delta === null ? "—" : delta === 0 ? "0" : `${delta > 0 ? "▲" : "▼"}${Math.abs(delta)}`;
    const hidden = text => `<span class="recent-match-label">${text} </span>`;
    const classes = [medal && `is-${medal}`, highlight !== null && String(player.player_id) === String(highlight) && "is-self"].filter(Boolean).join(" ");
    const key = roundKey(match, player);
    const badge = score !== null && personalBests?.has(key) ? PB_BADGE : "";
    const identity = `<img ${avatarAttrs("", profile?.avatar, profile?.avatarFallbacks || [], player.avatar_url)} alt="" width="18" height="18" loading="lazy" referrerpolicy="no-referrer"><span>${name}</span>${badge}`;
    return `<li${classes ? ` class="${classes}"` : ""} data-round="${escapeHtml(key)}">
      <span class="recent-match-place">${hidden("Place")}${Number.isFinite(player.place) ? player.place : "—"}</span>
      ${links ? `<a class="recent-match-player" ${playerProfileHref(String(player.player_id ?? ""))} title="${name}">${identity}</a>` : `<span class="recent-match-player">${identity}</span>`}
      <span class="recent-match-score">${score === null ? "" : hidden("Score") + scoreLabel(score)}</span>
      <span class="recent-match-elo">${hidden("Elo")}${elo ?? "—"}</span>
      <span class="recent-match-delta${direction ? " " + direction : ""}">${hidden("Change")}${change}</span>
    </li>`;
  }).join("");
  return `<article class="recent-match${scores ? "" : " no-scores"}">
    <header><span class="recent-match-format">${matchFormat(match)}</span>${exact
      ? `<time datetime="${date.toISOString()}">${full}</time>`
      : `<time datetime="${date.toISOString()}" data-ts="${match.timestamp}" title="${full}">${matchTime(match.timestamp, now)}</time>`}</header>
    ${columns ? matchColumns(scores) : ""}
    <ol class="recent-match-players">${rows}</ol>
  </article>`;
}

function matchColumns(scores) {
  return `<div class="recent-match-columns${scores ? " has-scores" : ""}" aria-hidden="true"><span>#</span><span>Player</span>${scores ? "<span>Score</span>" : ""}<span>Elo</span><span>+/−</span></div>`;
}

// One match's full leaderboard for a chart popover, in the sidebar's style with its exact time.
export function matchPopover(match, profiles, highlight = null, personalBests = null) {
  return `<div class="match-popover recent-match-list${matchHasScores(match) ? " has-scores" : ""}">${matchCard(match, profiles, Date.now(), { exact: true, columns: true, links: false, highlight, personalBests })}</div>`;
}

export function matchList(matches, profiles, now = Date.now()) {
  const ordered = [...matches].sort((a, b) => b.timestamp - a.timestamp);
  const scores = ordered.some(matchHasScores);
  return `${matchColumns(scores)}
    <div class="recent-match-list${scores ? " has-scores" : ""}">${ordered.map(match => matchCard(match, profiles, now)).join("")}</div>`;
}

const profileCache = new Map();

async function matchProfiles(league, matches) {
  const profiles = profileCache.get(league.game) || new Map();
  profileCache.set(league.game, profiles);
  const ids = [...new Set(matches.flatMap(matchPlayers).map(row => String(row.player_id ?? "")))].filter(id => /^\d+$/.test(id) && !profiles.has(id));
  // The league server's avatars are looked up alongside Team Up's names and general avatars.
  const members = serverAvatars(league, ids);
  try {
    for (let start = 0; start < ids.length; start += 100) {
      const batch = ids.slice(start, start + 100);
      const url = new URL(league.matchesApi + "/players/profiles");
      let options;
      if (league.game === "resort") url.searchParams.set("ids", batch.join(","));
      else options = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ player_ids: batch }) };
      const result = await getJson(url, options);
      for (const [id, profile] of Object.entries(result.profiles || {})) {
        profiles.set(id, { name: profile.name || profile.display_name, avatar: profile.server_avatar_url || profile.avatar_url });
      }
    }
  } catch { /* Finishing order and names are present in the match itself. */ }
  const found = await members;
  for (const id of found.keys()) if (!profiles.has(id)) profiles.set(id, { name: "", avatar: null });
  applyServerAvatars([...profiles].filter(([id]) => found.has(id)).map(([id, profile]) => Object.assign(profile, { id })), found);
  return profiles;
}

const PAGE_SIZE = 10;

// Round statistics carry each Resort player's course and score.
export async function recentMatches(league, limit = 10, request = getJson) {
  return (await recentMatchPage(league, null, request, limit)).matches;
}

// One page of the season's matches, newest first, with the cursor for the next page (null at the end).
export async function recentMatchPage(league, cursor = null, request = getJson, limit = PAGE_SIZE) {
  const params = { include: "stats", limit };
  if (cursor) params.cursor = cursor;
  const payload = await matchPage(league, params, request);
  return {
    matches: payload.matches.filter(match => Number.isFinite(match.timestamp) && match.results?.length).sort((a, b) => b.timestamp - a.timestamp),
    cursor: payload.cursor || null,
  };
}

// Placeholder cards the shape of a match in the list while a page loads.
export function recentMatchSkeleton(count = 2, scores = true) {
  const cell = '<span class="skeleton"></span>';
  const row = `<li><span class="skeleton"></span><span class="recent-match-player"><span class="skeleton avatar-skeleton"></span><span class="skeleton name-skeleton"></span></span>${cell.repeat(scores ? 3 : 2)}</li>`;
  return Array.from({ length: count }, () => `<article class="recent-match is-loading" aria-hidden="true">
    <header><span class="skeleton recent-match-format-skeleton"></span><span class="skeleton recent-match-time-skeleton"></span></header>
    <ol class="recent-match-players">${row.repeat(4)}</ol>
  </article>`).join("");
}

let stopRecent = null;

// Fills the sidebar with the season's newest matches, ten at a time. Wide screens load the next ten as the
// sidebar's own scroll nears the bottom; when the sidebar sits below the standings, the page's stylesheet
// hides that trigger and shows a "View 10 more" button instead. Settles once the first page is shown.
// `personalBests` returns the season's personal-best rounds as known when each page arrives.
export function showRecentMatches(container, league, { personalBests = () => null, request = getJson } = {}) {
  stopRecent?.();
  const scroller = container.closest(".recent-matches") || container;
  const scores = league.game === "resort";
  container.setAttribute("aria-busy", "true");
  container.innerHTML = `${matchColumns(scores)}
    <div class="recent-match-list${scores ? " has-scores" : ""}"></div>
    <div class="recent-match-list recent-match-pending${scores ? " has-scores" : ""}">${recentMatchSkeleton(4, scores)}</div>
    <p class="recent-match-end" role="status"></p>
    <div class="recent-match-more" hidden><button type="button" class="site-button">View 10 more</button></div>
    <div class="recent-match-sentinel" aria-hidden="true"></div>`;
  const list = container.querySelector(".recent-match-list");
  const pending = container.querySelector(".recent-match-pending");
  const end = container.querySelector(".recent-match-end");
  const more = container.querySelector(".recent-match-more");
  const sentinel = container.querySelector(".recent-match-sentinel");
  const seen = new Set();
  const cursors = new Set();
  let cursor = null;
  let done = false;
  let loading = false;
  let stopped = false;
  let first;
  const firstShown = new Promise(resolve => { first = resolve; });

  // The trigger counts only while the stylesheet shows it (wide screens).
  const nearBottom = () => sentinel.offsetParent !== null && sentinel.getBoundingClientRect().top <= scroller.getBoundingClientRect().bottom + 240;

  async function load() {
    if (loading || done || stopped) return;
    loading = true;
    end.replaceChildren();
    more.querySelector("button").disabled = true;
    pending.innerHTML = recentMatchSkeleton(seen.size ? 2 : 4, list.classList.contains("has-scores"));
    try {
      const page = await recentMatchPage(league, cursor, request);
      const fresh = page.matches.filter(match => {
        const key = match.match_id ?? match.timestamp;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const profiles = await matchProfiles(league, fresh);
      if (stopped) return;
      // A season whose matches turn out to carry scores gains the score column.
      if (fresh.some(matchHasScores) && !list.classList.contains("has-scores")) {
        list.classList.add("has-scores");
        pending.classList.add("has-scores");
        container.querySelector(".recent-match-columns").outerHTML = matchColumns(true);
      }
      const now = Date.now();
      list.insertAdjacentHTML("beforeend", fresh.map(match => matchCard(match, profiles, now, { personalBests: personalBests() })).join(""));
      if (!page.cursor || cursors.has(page.cursor)) done = true;
      else { cursors.add(page.cursor); cursor = page.cursor; }
      if (!seen.size) container.innerHTML = '<p class="recent-match-note">No ranked matches this season.</p>';
      else if (done) end.textContent = "That’s every match this season.";
    } catch {
      if (stopped) return;
      const retry = '<button type="button" class="league-retry">Try again</button>';
      if (seen.size) end.innerHTML = `More matches could not be loaded. ${retry}`;
      else container.innerHTML = `<p class="recent-match-note">Matches could not be loaded. ${retry}</p>`;
      container.querySelector(".league-retry").addEventListener("click", () => {
        if (seen.size) void load();
        else void showRecentMatches(container, league, { personalBests, request }).then(first);
      });
      return;
    } finally {
      if (!stopped) {
        loading = false;
        pending.replaceChildren();
        more.hidden = done || !seen.size;
        more.querySelector("button").disabled = false;
        container.setAttribute("aria-busy", "false");
        first();
      }
    }
    // A short page may leave the bottom in view, which the observer will not report again; check once
    // the new cards have been laid out.
    requestAnimationFrame(() => { if (!done && !stopped && nearBottom()) void load(); });
  }

  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) void load();
  }, { root: scroller === container ? null : scroller, rootMargin: "0px 0px 240px 0px" });
  observer.observe(sentinel);
  more.querySelector("button").addEventListener("click", () => { void load(); });
  stopRecent = () => { stopped = true; observer.disconnect(); first(); };
  void load();
  return firstShown;
}

export function refreshMatchTimes(container, now = Date.now()) {
  for (const time of container.querySelectorAll("time[data-ts]")) time.textContent = matchTime(Number(time.dataset.ts), now);
}
