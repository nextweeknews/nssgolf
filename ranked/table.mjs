import { scoreLabel } from "../home-leagues-data.mjs?v=7524437d6757";

export const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);

const fallbackAvatar = "/logos/golf-small.png";

// A player's own image: an https address that is not Discord's default placeholder for members
// without an avatar.
export function usableAvatar(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !/^\/embed\/avatars\//.test(url.pathname)) return url.href;
  } catch { /* Not an address. */ }
  return null;
}

// Avatars in order of preference without repeats: the league server's avatar, then general avatars.
export function avatarChoices(...values) {
  return [...new Set(values.flat().map(usableAvatar).filter(Boolean))];
}

export function avatarUrl(value) {
  return escapeHtml(usableAvatar(value) || fallbackAvatar);
}

// An avatar image's first choice, the others to try if it fails to load, and the player it shows,
// so later server avatars can replace it. The golf logo is the last resort.
export function avatarAttrs(id, ...values) {
  const [first, ...rest] = avatarChoices(...values);
  return `src="${escapeHtml(first || fallbackAvatar)}"${rest.length ? ` data-fallback="${escapeHtml(rest.join(" "))}"` : ""}${id ? ` data-avatar-id="${escapeHtml(id)}"` : ""}`;
}

export function replaceBrokenAvatars(root) {
  root.addEventListener("error", event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    const [next, ...rest] = (image.dataset.fallback || "").split(" ").filter(Boolean);
    if (rest.length) image.dataset.fallback = rest.join(" ");
    else delete image.dataset.fallback;
    if (next) image.src = next;
    else if (image.getAttribute("src") !== fallbackAvatar) image.src = fallbackAvatar;
  }, true);
}

function rateText(rate) {
  return rate === null ? "—" : Math.round(rate) + "%";
}

function rateStyle(rate, redAt = 0, yellowAt = 25, greenAt = 50) {
  if (!Number.isFinite(rate)) return "";
  const low = rate < yellowAt;
  const start = low ? redAt : yellowAt;
  const end = low ? yellowAt : greenAt;
  const mix = Math.round(Math.max(0, Math.min(1, (rate - start) / (end - start))) * 100);
  return `style="color:color-mix(in srgb,${low ? "#f48d90" : "#e7c46b"},${low ? "#e7c46b" : "#6ed6ae"} ${mix}%)"`;
}

function playerName(row) {
  return escapeHtml(row.name || (row.id ? `Player ${row.id}` : "Player"));
}

export function playerProfileHref(id) {
  return /^\d+$/.test(id) ? `href="/player.html?id=${id}"` : "";
}

function qualified(row, league) {
  return row.rank <= (league.qualifierCount || 0);
}

// The place number with its suffix in a smaller size, such as 1 then "st".
function placeLabel(rank) {
  const suffix = ["", "st", "nd", "rd"][rank];
  return suffix ? `${rank}<span class="podium-place-suffix">${suffix}</span>` : String(rank);
}

export function podium(rows, league) {
  return `<div class="ranked-podium" aria-label="${league.name} podium">${rows.map(row => {
    const place = ["", "1st", "2nd", "3rd"][row.rank] || String(row.rank);
    const name = playerName(row);
    return `<a class="podium-player${qualified(row, league) ? " is-qualified" : ""}" data-rank="${row.rank}" ${playerProfileHref(row.id)} aria-label="${place}, ${name}, rating ${row.rating}, win rate ${rateText(row.rate)}">
      <img class="podium-avatar" ${avatarAttrs(row.id, row.avatar, row.avatarFallbacks || [])} alt="" width="44" height="44" referrerpolicy="no-referrer">
      <span class="podium-name" title="${name}">${name}</span>
      <span class="podium-step"><span class="podium-place">${placeLabel(row.rank)}</span><strong class="podium-elo">${row.rating}</strong><span class="podium-rate" ${rateStyle(row.rate)} title="Win rate">${rateText(row.rate)}</span></span>
    </a>`;
  }).join("")}</div>`;
}

const averageFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, useGrouping: false });

function sortValue(value) {
  return Number.isFinite(value) ? ` data-sort-value="${value}"` : "";
}

function column(label, key, title = "", disabled = false) {
  const heading = key
    ? `<button type="button" class="ranking-sort" data-sort="${key}"${disabled ? " disabled" : ""}>${label}</button>`
    : label;
  return `<th scope="col"${title ? ` title="${title}"` : ""}>${heading}</th>`;
}

function roundCells(group) {
  if (!group?.rounds) return "<td>—</td><td>—</td>";
  const average = group.total / group.rounds;
  return `<td${sortValue(average)} title="${group.rounds} recorded round${group.rounds === 1 ? "" : "s"}">${scoreLabel(Number(averageFormat.format(average)))}</td><td${sortValue(group.best)}>${scoreLabel(group.best)}</td>`;
}

// While the season's matches load, their columns hold a placeholder bar the size of a value, so the
// rows keep their height when the numbers arrive.
const skeletonCell = '<td class="is-loading"><span class="skeleton cell-skeleton" aria-hidden="true"></span></td>';

function opponentRateCell(record) {
  const total = record ? record.wins + record.losses + record.ties : 0;
  if (record?.incomplete) return '<td title="Opponent ties await confirmed team rosters">—</td>';
  if (!total) return "<td>—</td>";
  const rate = 100 * record.wins / total;
  return `<td ${rateStyle(rate, 25, 50, 75)}${sortValue(rate)} title="${record.wins}W · ${record.losses}L · ${record.ties}T">${rateText(rate)}</td>`;
}

const chevron = '<svg class="ranking-chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const infoIcon = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 7.25v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="4.9" r="1" fill="currentColor"/></svg>';

// A note row directly beneath the qualification cutoff, its text aligned with the player names.
function qualifierCutoffRow(league, columns) {
  return `<tr class="qualifier-cutoff"><td></td><td colspan="${columns - 1}"><span class="qualifier-cutoff-note">${infoIcon}<span>Top ${league.qualifierCount} qualify for Resort World Trophy</span></span></td></tr>`;
}

const columnCount = (league, full) => 4 + (full ? 3 : 0) + (full && league.game === "resort" ? 5 : 0);

// The header row; `disabled` keeps the sort buttons inert while the standings load.
function tableHead(league, full, disabled = false) {
  const resort = full && league.game === "resort";
  const sort = (label, key, title = "") => column(label, full && key, title, disabled);
  return `<thead><tr>
      ${sort("Rank", "rank")}<th scope="col">Player</th>${sort("Rating", "rating")}
      ${sort("Win %", "win")}
      ${full ? sort("Top 3 %", "top-three", "Percentage of matches finished in first, second, or third place.") : ""}
      ${resort ? sort("1v1 %", "opponent", "Opponents beaten divided by all opponents faced, including ties.") : ""}
      ${full ? sort("Wins", "wins") + sort("Matches", "matches") : ""}
      ${resort ? ["18-hole", "9-hole"].map(course => ["avg", "best"].map(stat => sort(`${course}<br>${stat}`, `${course}-${stat}`)).join("")).join("") : ""}
    </tr></thead>`;
}

// Name placeholders vary in length so the loading table reads as a list of players.
const SKELETON_NAMES = [112, 84, 136, 96, 72, 124, 104, 88, 148, 92];

// The standings table as it will appear, its header in place and each row a set of placeholders the size
// of the values, so the page keeps its shape while the standings load.
export function standingsSkeleton(league, full = true, count = 20) {
  const resort = full && league.game === "resort";
  const columns = columnCount(league, full);
  // A season with qualifiers shows its cutoff bar and note where the standings will, so nothing moves.
  const qualifiers = full && count > (league.qualifierCount || 0) ? league.qualifierCount || 0 : 0;
  const rows = Array.from({ length: count }, (_, index) => `<tr class="is-loading${index < qualifiers ? " is-qualified" : ""}">
      <td><span class="skeleton cell-skeleton rank-skeleton"></span></td>
      <td><span class="ranking-player"><span class="skeleton avatar-skeleton"></span><span class="skeleton name-skeleton" style="width:${SKELETON_NAMES[index % SKELETON_NAMES.length]}px"></span></span></td>
      ${skeletonCell.repeat(columns - 2)}
    </tr>${qualifiers && index === qualifiers - 1 ? qualifierCutoffRow(league, columns) : ""}`).join("");
  return `<p class="ranking-sr-only">Loading standings…</p><table class="ranking-table${resort ? " resort-stats-table" : ""}${qualifiers ? " shows-cutoff" : ""} is-loading" aria-hidden="true">
    ${tableHead(league, full, true)}
    <tbody>${rows}</tbody></table>`;
}

export function standingsTable(rows, league, full = false, stats = {}) {
  const resort = full && league.game === "resort";
  const columns = columnCount(league, full);
  return `<table class="ranking-table${resort ? " resort-stats-table" : ""}" aria-label="${league.name} Season ${league.season} rankings">
    ${tableHead(league, full)}
    <tbody>${rows.map((row, index) => {
      const name = playerName(row);
      const identity = `<img ${avatarAttrs(row.id, row.avatar, row.avatarFallbacks || [])} alt="" width="24" height="24" loading="lazy" referrerpolicy="no-referrer"><span>${name}</span>`;
      // On the full Resort table a row opens the player's season detail instead of their profile.
      const player = resort
        ? `<button type="button" class="ranking-player ranking-toggle" title="${name}" aria-expanded="false" aria-controls="player-detail-${escapeHtml(row.id)}">${identity}${chevron}</button>`
        : `<a class="ranking-player" title="${name}" ${playerProfileHref(row.id)}>${identity}</a>`;
      const scores = stats.scores?.[row.id];
      const cutoff = qualified(row, league) && index + 1 < rows.length && !qualified(rows[index + 1], league);
      return `<tr data-rank="${row.rank}"${resort ? ` data-player="${escapeHtml(row.id)}"` : ""}${qualified(row, league) ? ' class="is-qualified"' : ""}>
        <td${full ? sortValue(row.rank) : ""}>${row.rank}</td><td>${player}</td><td${full ? sortValue(row.rating) : ""}>${row.rating}</td><td${full ? sortValue(row.rate) : ""} ${rateStyle(row.rate)}>${rateText(row.rate)}</td>
        ${full ? `<td ${rateStyle(row.topThreeRate, 40, 65, 90)}${sortValue(row.topThreeRate)}>${rateText(row.topThreeRate ?? null)}</td>` : ""}
        ${resort ? stats.pending ? skeletonCell : opponentRateCell(stats.records?.get(row.id)) : ""}
        ${full ? `<td${sortValue(row.wins)}>${row.wins ?? "—"}</td><td${sortValue(row.matches)}>${row.matches ?? "—"}</td>` : ""}
        ${resort ? stats.pending ? skeletonCell.repeat(4) : roundCells(scores?.["18-hole"]) + roundCells(scores?.["9-hole"]) : ""}
      </tr>${cutoff ? qualifierCutoffRow(league, columns) : ""}`;
    }).join("")}</tbody></table>`;
}
