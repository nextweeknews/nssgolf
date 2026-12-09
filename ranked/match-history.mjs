import { getJson, matchPlayers, scoreLabel } from "../home-leagues-data.mjs?v=7524437d6757";
import { matchPage } from "./data.mjs?v=b1a07f7415ea";
import { avatarAttrs, escapeHtml } from "./table.mjs?v=33558aa9a016";
import { matchFullTime, matchHasScores, PB_BADGE, roundKey } from "./matches.mjs?v=90eafe06fef7";

// A player's recent matches, ten at a time, each laid out like the OBS match results graphic: a titled
// card with Place, Player, Score, Elo and +/− columns and the player's own row lit in their medal colour.
export const PAGE_SIZE = 10;

const TITLES = { "18-hole": "18-Hole Match Results", "9-hole": "9-Hole Match Results" };
const MEDALS = ["", "gold", "silver", "bronze"];

export function matchResultsTitle(match) {
  for (const player of matchPlayers(match)) {
    const title = TITLES[player.stats?.course];
    if (title) return title;
  }
  return "Match Results";
}

function roundScore(stats) {
  const raw = String(stats?.score ?? "").trim();
  return /^[+-]?\d+$/.test(raw) ? Number(raw) : null;
}

const label = text => `<span class="ranking-sr-only">${text} </span>`;

export function matchResultsCard(match, playerId, profiles = new Map(), personalBests = null) {
  const title = matchResultsTitle(match);
  const date = new Date(match.timestamp);
  const time = escapeHtml(matchFullTime(match.timestamp));
  const scores = matchHasScores(match);
  const rows = matchPlayers(match).map(player => {
    const id = String(player.player_id ?? "");
    const profile = profiles.get(id);
    const name = escapeHtml(player.display_name || profile?.name || "Player");
    const medal = MEDALS[player.place] || "";
    const score = roundScore(player.stats);
    const elo = Number.isFinite(player.new_elo) ? Math.round(player.new_elo) : null;
    const delta = Number.isFinite(player.delta) ? Math.round(player.delta) : null;
    const direction = delta > 0 ? " gain" : delta < 0 ? " loss" : "";
    const change = delta === null ? "—" : delta === 0 ? "0" : `${delta > 0 ? "▲" : "▼"}${Math.abs(delta)}`;
    const classes = [medal && `is-${medal}`, id === String(playerId) && "is-self"].filter(Boolean).join(" ");
    const key = roundKey(match, player);
    const badge = score !== null && personalBests?.has(key) ? PB_BADGE : "";
    return `<li${classes ? ` class="${classes}"` : ""} data-round="${escapeHtml(key)}">
        <span class="match-result-place">${label("Place")}${Number.isFinite(player.place) ? player.place : "—"}</span>
        <span class="match-result-player" title="${name}"><img ${avatarAttrs("", profile?.avatar, profile?.avatarFallbacks || [], player.avatar_url)} alt="" width="20" height="20" loading="lazy" referrerpolicy="no-referrer"><span>${name}</span>${badge}</span>
        ${scores ? `<span class="match-result-score">${label("Score")}${score === null ? "—" : scoreLabel(score)}</span>` : ""}
        <span class="match-result-elo">${label("Elo")}${elo ?? "—"}</span>
        <span class="match-result-delta${direction}">${label("Change")}${change}</span>
      </li>`;
  }).join("");
  return `<article class="match-result${scores ? " has-scores" : ""}">
    <header><h3>${title}</h3><time datetime="${date.toISOString()}">${time}</time></header>
    <div class="match-result-head" aria-hidden="true"><span>Place</span><span>Player</span>${scores ? "<span>Score</span>" : ""}<span>Elo</span><span>+/−</span></div>
    <ol class="match-result-rows">${rows}</ol>
  </article>`;
}

// Placeholder cards the shape of a match's results while a page loads.
export function matchResultsSkeleton(count = 2) {
  const row = '<li><span class="skeleton"></span><span class="skeleton"></span><span class="skeleton"></span><span class="skeleton"></span><span class="skeleton"></span></li>';
  return Array.from({ length: count }, () => `<article class="match-result has-scores is-loading" aria-hidden="true">
    <header><span class="skeleton match-result-title-skeleton"></span><span class="skeleton match-result-time-skeleton"></span></header>
    <div class="match-result-head"><span>Place</span><span>Player</span><span>Score</span><span>Elo</span><span>+/−</span></div>
    <ol class="match-result-rows">${row.repeat(4)}</ol>
  </article>`).join("");
}

// One page of a player's matches, newest first, with the cursor for the next page (null at the end).
export async function playerMatchPage(league, playerId, cursor = null, request = getJson) {
  const params = { include: "stats", limit: PAGE_SIZE, player: String(playerId) };
  if (cursor) params.cursor = cursor;
  const page = await matchPage(league, params, request);
  return {
    matches: page.matches.filter(match => Number.isFinite(match.timestamp) && match.results?.length).sort((a, b) => b.timestamp - a.timestamp),
    cursor: page.cursor || null,
  };
}

// Fills `scroller` with the player's matches and loads the next page as its bottom comes into view.
// Returns a function that stops loading, for when the modal closes.
// `personalBests` returns the season's personal-best rounds as known when each page arrives.
export function showMatchHistory(scroller, { league, playerId, name = "this player", profiles = new Map(), personalBests = () => null, request = getJson }) {
  scroller.innerHTML = `<ol class="match-results" aria-busy="true"></ol><div class="match-results-pending">${matchResultsSkeleton(3)}</div><div class="match-results-end" role="status"></div><div class="match-results-sentinel" aria-hidden="true"></div>`;
  const list = scroller.querySelector(".match-results");
  const pending = scroller.querySelector(".match-results-pending");
  const end = scroller.querySelector(".match-results-end");
  const sentinel = scroller.querySelector(".match-results-sentinel");
  const seen = new Set();
  const cursors = new Set();
  let cursor = null;
  let done = false;
  let loading = false;
  let stopped = false;

  const nearBottom = () => sentinel.getBoundingClientRect().top <= scroller.getBoundingClientRect().bottom + 240;

  async function load() {
    if (loading || done || stopped) return;
    loading = true;
    end.replaceChildren();
    pending.innerHTML = matchResultsSkeleton(seen.size ? 2 : 3);
    try {
      const page = await playerMatchPage(league, playerId, cursor, request);
      if (stopped) return;
      const fresh = page.matches.filter(match => {
        const key = match.match_id ?? match.timestamp;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      list.insertAdjacentHTML("beforeend", fresh.map(match => `<li>${matchResultsCard(match, playerId, profiles, personalBests())}</li>`).join(""));
      if (!page.cursor || cursors.has(page.cursor)) done = true;
      else { cursors.add(page.cursor); cursor = page.cursor; }
      if (done) end.textContent = seen.size ? `That’s all of ${name}’s matches this season.` : `${name} has no matches this season.`;
    } catch {
      if (stopped) return;
      end.innerHTML = 'Matches could not be loaded. <button type="button" class="league-retry">Try again</button>';
      end.querySelector("button").addEventListener("click", () => { void load(); });
      return;
    } finally {
      if (!stopped) {
        loading = false;
        pending.replaceChildren();
        list.setAttribute("aria-busy", "false");
      }
    }
    // A short page may leave the bottom in view, which the observer will not report again; check once
    // the new cards have been laid out.
    requestAnimationFrame(() => { if (!done && !stopped && nearBottom()) void load(); });
  }

  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) void load();
  }, { root: scroller, rootMargin: "0px 0px 240px 0px" });
  observer.observe(sentinel);
  void load();
  return () => { stopped = true; observer.disconnect(); };
}
