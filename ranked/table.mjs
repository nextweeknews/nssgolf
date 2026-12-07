import { scoreLabel } from "../home-leagues-data.mjs?v=7524437d6757";

export const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[char]);

const fallbackAvatar = "/logos/golf.png";

export function avatarUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return escapeHtml(url.href);
  } catch { /* Use the site avatar when no player image is available. */ }
  return fallbackAvatar;
}

export function replaceBrokenAvatars(root) {
  root.addEventListener("error", event => {
    if (event.target instanceof HTMLImageElement && event.target.getAttribute("src") !== fallbackAvatar) event.target.src = fallbackAvatar;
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
      <img class="podium-avatar" src="${avatarUrl(row.avatar)}" alt="" width="44" height="44" referrerpolicy="no-referrer">
      <span class="podium-name" title="${name}">${name}</span>
      <span class="podium-step"><span class="podium-place">${placeLabel(row.rank)}</span><strong class="podium-elo">${row.rating}</strong><span class="podium-rate" ${rateStyle(row.rate)} title="Win rate">${rateText(row.rate)}</span></span>
    </a>`;
  }).join("")}</div>`;
}

const averageFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, useGrouping: false });

function sortValue(value) {
  return Number.isFinite(value) ? ` data-sort-value="${value}"` : "";
}

function column(label, key, title = "") {
  const heading = key
    ? `<button type="button" class="ranking-sort" data-sort="${key}">${label}</button>`
    : label;
  return `<th scope="col"${title ? ` title="${title}"` : ""}>${heading}</th>`;
}

function roundCells(group) {
  if (!group?.rounds) return "<td>—</td><td>—</td>";
  const average = group.total / group.rounds;
  return `<td${sortValue(average)} title="${group.rounds} recorded round${group.rounds === 1 ? "" : "s"}">${scoreLabel(Number(averageFormat.format(average)))}</td><td${sortValue(group.best)}>${scoreLabel(group.best)}</td>`;
}

function opponentRateCell(record) {
  const total = record ? record.wins + record.losses + record.ties : 0;
  if (record?.incomplete) return '<td title="Opponent ties await confirmed team rosters">—</td>';
  if (!total) return "<td>—</td>";
  const rate = 100 * record.wins / total;
  return `<td ${rateStyle(rate, 25, 50, 75)}${sortValue(rate)} title="${record.wins}W · ${record.losses}L · ${record.ties}T">${rateText(rate)}</td>`;
}

export function standingsTable(rows, league, full = false, stats = {}) {
  const resort = full && league.game === "resort";
  return `<table class="ranking-table${resort ? " resort-stats-table" : ""}" aria-label="${league.name} Season ${league.season} rankings">
    <thead><tr>
      ${column("Rank", full && "rank")}<th scope="col">Player</th>${column("Rating", full && "rating")}
      ${column("Win %", full && "win")}
      ${full ? column("Top 3 %", "top-three", "Percentage of matches finished in first, second, or third place.") : ""}
      ${resort ? column("1v1 %", "opponent", "Opponents beaten divided by all opponents faced, including ties.") : ""}
      ${full ? column("Wins", "wins") + column("Matches", "matches") : ""}
      ${resort ? ["18-hole", "9-hole"].map(course => ["avg", "best"].map(stat => column(`${course}<br>${stat}`, `${course}-${stat}`)).join("")).join("") : ""}
    </tr></thead>
    <tbody>${rows.map(row => {
      const name = playerName(row);
      const identity = `<img src="${avatarUrl(row.avatar)}" alt="" width="24" height="24" loading="lazy" referrerpolicy="no-referrer"><span>${name}</span>`;
      const player = `<a class="ranking-player" title="${name}" ${playerProfileHref(row.id)}>${identity}</a>`;
      const scores = stats.scores?.[row.id];
      return `<tr data-rank="${row.rank}"${qualified(row, league) ? ' class="is-qualified"' : ""}>
        <td${full ? sortValue(row.rank) : ""}>${row.rank}</td><td>${player}</td><td${full ? sortValue(row.rating) : ""}>${row.rating}</td><td${full ? sortValue(row.rate) : ""} ${rateStyle(row.rate)}>${rateText(row.rate)}</td>
        ${full ? `<td ${rateStyle(row.topThreeRate, 40, 65, 90)}${sortValue(row.topThreeRate)}>${rateText(row.topThreeRate ?? null)}</td>` : ""}
        ${resort ? opponentRateCell(stats.records?.get(row.id)) : ""}
        ${full ? `<td${sortValue(row.wins)}>${row.wins ?? "—"}</td><td${sortValue(row.matches)}>${row.matches ?? "—"}</td>` : ""}
        ${resort ? roundCells(scores?.["18-hole"]) + roundCells(scores?.["9-hole"]) : ""}
      </tr>`;
    }).join("")}</tbody></table>`;
}
