import { scoreLabel } from "../home-leagues-data.mjs?v=7524437d6757";
import { escapeHtml, playerProfileHref, replaceBrokenAvatars } from "./table.mjs?v=33558aa9a016";
import { matchPopover } from "./matches.mjs?v=90eafe06fef7";

// Finishing places share the site's medal colours, deepened or lifted so gold and bronze stay apart;
// fourth and below take a muted slate that cannot be mistaken for silver.
export const FINISHES = [
  { key: "1", label: "1st", color: "#e6bd3a" },
  { key: "2", label: "2nd", color: "#a9b4c2" },
  { key: "3", label: "3rd", color: "#b0683c" },
  { key: "rest", label: "4th–8th", color: "#56627a" },
];
const COURSES = ["18-hole", "9-hole"];
const COURSE_TITLES = { "18-hole": "18-Hole Scores", "9-hole": "9-Hole Scores" };

export function ordinal(place) {
  const tens = place % 100;
  return place + (tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][place % 10] || "th");
}

function finishGroup(place) {
  return place >= 1 && place <= 3 ? String(place) : "rest";
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : /(s|ch)$/.test(word) ? "es" : "s"}`;
const shortDate = timestamp => new Date(timestamp).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// Elo before the first match, then after each one. Team Up sometimes changes ratings outside matches, so a
// match that starts from a different rating than the last one ended on is preceded by an adjustment step,
// and the season ends on the player's current leaderboard rating when that differs from their last match.
export function eloPoints(history, current = null) {
  const rated = history.filter(match => match.newElo !== null);
  if (!rated.length) return [];
  const start = rated[0].oldElo ?? rated[0].newElo - (rated[0].delta ?? 0);
  const points = [{ elo: start, start: true, timestamp: rated[0].timestamp }];
  const adjust = (elo, timestamp) => {
    const previous = points.at(-1).elo;
    if (Math.round(elo) !== Math.round(previous)) points.push({ elo, adjustment: true, delta: elo - previous, timestamp });
  };
  rated.forEach((match, index) => {
    if (index > 0 && match.oldElo !== null && match.oldElo !== undefined) adjust(match.oldElo, match.timestamp);
    points.push({ ...match, elo: match.newElo, number: index + 1 });
  });
  // A rating of zero is an unranked placeholder, not an adjustment.
  if (Number.isFinite(current) && current > 0) adjust(current, null);
  return points;
}

// Counts for each finishing place, in order, each its own segment.
export function finishCounts(history) {
  const counts = new Map();
  for (const { place } of history) if (place) counts.set(place, (counts.get(place) || 0) + 1);
  return [...counts].sort((a, b) => a[0] - b[0]).map(([place, count]) => ({ place, count }));
}

// Every whole score from best to worst for one course, with the finishes in rounds at that score.
export function scoreBins(history, course) {
  const rounds = history.filter(match => match.course === course && match.score !== null);
  if (!rounds.length) return { rounds: 0, bins: [] };
  const scores = rounds.map(round => round.score);
  const low = Math.min(...scores);
  const high = Math.max(...scores);
  const bins = Array.from({ length: high - low + 1 }, (_, index) => ({
    score: low + index, total: 0, groups: Object.fromEntries(FINISHES.map(finish => [finish.key, 0])),
  }));
  for (const round of rounds) {
    const bin = bins[round.score - low];
    bin.total++;
    bin.groups[finishGroup(round.place)]++;
  }
  return { rounds: rounds.length, bins };
}

// Season highlights. Team Up reports each player's streak after every match (positive for consecutive
// wins); peak rating and per-course scores come from the season's matches.
export function seasonSummary(history, current = null) {
  const points = eloPoints(history, current);
  const peak = points.reduce((best, point) => !best || point.elo > best.elo ? point : best, null);
  let run = 0;
  let longest = 0;
  for (const match of history) {
    if (!match.place) continue;
    run = match.place === 1 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  const streaks = history.map(match => match.streak).filter(streak => streak !== null && streak !== undefined);
  const reported = streaks.length > 0 && streaks.length === history.length;
  const courses = {};
  for (const course of COURSES) {
    const scores = history.filter(match => match.course === course && match.score !== null).map(match => match.score);
    courses[course] = scores.length ? { rounds: scores.length, average: scores.reduce((a, b) => a + b, 0) / scores.length, best: Math.min(...scores) } : null;
  }
  return {
    peak: peak ? Math.round(peak.elo) : null,
    peakAt: peak && !peak.start ? peak.timestamp : null,
    currentStreak: reported ? Math.max(0, history.at(-1).streak) : run,
    longestStreak: reported ? Math.max(0, ...streaks) : longest,
    matches: history.filter(match => match.place).length,
    courses,
  };
}

// Every match two players shared this season, and who finished ahead.
export function headToHead(history, opponentId) {
  const meetings = [];
  for (const match of history) {
    const other = match.roster?.find(player => player.id === opponentId);
    if (!other || !match.place || !other.place) continue;
    meetings.push({
      timestamp: match.timestamp, place: match.place, opponentPlace: other.place,
      course: match.course || other.course, score: match.score, opponentScore: other.score,
    });
  }
  return {
    meetings,
    ahead: meetings.filter(meeting => meeting.place < meeting.opponentPlace).length,
    behind: meetings.filter(meeting => meeting.place > meeting.opponentPlace).length,
    same: meetings.filter(meeting => meeting.place === meeting.opponentPlace).length,
  };
}

function finishBar(history) {
  const finishes = finishCounts(history);
  const total = finishes.reduce((sum, finish) => sum + finish.count, 0);
  if (!total) return '<p class="player-detail-empty">No finishes recorded this season.</p>';
  const summary = finishes.map(({ place, count }) => `${ordinal(place)} ${count}`).join(", ");
  return `<div class="finish-bar" role="img" aria-label="Finishes: ${summary}">${finishes.map(({ place, count }) => {
    const group = finishGroup(place);
    const color = FINISHES.find(finish => finish.key === group).color;
    const share = Math.round(100 * count / total);
    // The place label shows only when its segment is wide enough (a container query in the stylesheet).
    return `<span class="finish-segment is-${group}" style="flex-grow:${count};background:${color}" data-tip="${ordinal(place)} place&#10;${plural(count, "time")} (${share}%)"><span class="finish-label" aria-hidden="true">${ordinal(place)}</span></span>`;
  }).join("")}</div>`;
}

// A win streak beside the Finishes heading: its label, then a flame and the count.
function streak(label, value) {
  return `<span class="finish-streak"><span class="finish-streak-label">${label}</span><strong><span aria-hidden="true">🔥</span>${value ?? "—"}</strong></span>`;
}

// Placeholder silhouettes for the score charts while a player's matches load: the 18-hole course spreads
// over many more whole scores than the 9-hole one. Heights are percentages of the plot.
const SKELETON_BARS = {
  "18-hole": [8, 14, 22, 34, 50, 72, 92, 80, 58, 36, 20, 10],
  "9-hole": [30, 64, 100, 70, 38],
};

function scoreSkeleton(course) {
  return `<div class="skeleton-plot score-skeleton" aria-hidden="true">${SKELETON_BARS[course].map(height => `<span class="skeleton" style="height:${height}%"></span>`).join("")}</div>`;
}

// The detail ends in a row of actions: the head-to-head and recent-matches modals, and the player's page.
// Comparing needs this player's season, so it waits while their matches load.
function detailActions(row, name, { compare = true } = {}) {
  const profile = playerProfileHref(row.id);
  return `<div class="player-detail-actions">
      <button type="button" class="site-button" data-detail-action="compare" aria-haspopup="dialog"${compare ? "" : " disabled"}>Compare players</button>
      <button type="button" class="site-button" data-detail-action="matches" aria-haspopup="dialog">Recent matches</button>
      ${profile ? `<a class="site-button" ${profile} aria-label="View ${name}’s profile">View profile</a>` : ""}
    </div>`;
}

// The loading detail repeats the loaded layout panel for panel, with placeholders the size of the
// charts and values, so nothing moves when the matches arrive.
function detailSkeleton(actions) {
  const value = '<span class="skeleton value-skeleton"></span>';
  return `<div class="player-detail-body is-loading" aria-busy="true">
    <p class="ranking-sr-only">Loading match history…</p>
    <section class="player-detail-panel player-detail-elo" aria-hidden="true">
      <div class="player-chart" data-chart="elo"><div class="skeleton-plot elo-skeleton"><span class="skeleton"></span></div></div>
    </section>
    <section class="player-detail-panel is-plain player-detail-finishes" aria-hidden="true">
      <header><h3>Finishes</h3><div class="finish-streaks">${streak("Current streak", value)}${streak("Longest streak", value)}</div></header>
      <div class="finish-bar skeleton"></div>
    </section>
    <section class="player-detail-panel is-plain player-detail-scores" aria-hidden="true">
      <div class="score-charts">${COURSES.map(course => `<figure><figcaption>${COURSE_TITLES[course]}</figcaption><div class="player-chart" data-chart="scores" data-course="${course}">${scoreSkeleton(course)}</div></figure>`).join("")}</div>
    </section>
    ${actions}
  </div>`;
}

// The head-to-head modal's content: a search for the other player, the comparison, and its tooltip.
export function comparisonPanel(row, listId = "") {
  const name = escapeHtml(row.name || "Player");
  return `<label class="h2h-search"><span class="player-detail-meta">Compare ${name} with</span><input type="search" class="site-input" list="${escapeHtml(listId)}" placeholder="Search players" autocomplete="off" spellcheck="false" aria-label="Compare ${name} with another player"></label>
    <div class="h2h-result" aria-live="polite"><p class="player-detail-empty">Choose a player to see the matches you shared this season and compare season stats.</p></div>
    <div class="chart-tooltip" role="tooltip" hidden></div>`;
}

export function playerDetail(row, history, league) {
  const name = escapeHtml(row.name || "Player");
  if (history === undefined) return detailSkeleton(detailActions(row, name, { compare: false }));
  if (history === null) return `<div class="player-detail-body is-unavailable"><p class="player-detail-empty">Match history is unavailable right now.</p>${detailActions(row, name, { compare: false })}</div>`;
  const summary = seasonSummary(history);
  return `<div class="player-detail-body">
    <section class="player-detail-panel player-detail-elo" aria-label="Elo over Season ${escapeHtml(league.season)}">
      <div class="player-chart" data-chart="elo"></div>
    </section>
    <section class="player-detail-panel is-plain player-detail-finishes">
      <header><h3>Finishes</h3><div class="finish-streaks">${streak("Current streak", summary.currentStreak)}${streak("Longest streak", summary.longestStreak)}</div></header>
      ${finishBar(history)}
    </section>
    <section class="player-detail-panel is-plain player-detail-scores" aria-label="Round scores">
      <div class="score-charts">${COURSES.map(course => `<figure><figcaption>${COURSE_TITLES[course]}</figcaption><div class="player-chart" data-chart="scores" data-course="${course}"></div></figure>`).join("")}</div>
    </section>
    ${detailActions(row, name)}
    <div class="chart-tooltip" role="tooltip" hidden></div>
  </div>`;
}

const rateText = rate => Number.isFinite(rate) ? Math.round(rate) + "%" : "—";
const averageText = value => Number.isFinite(value) ? scoreLabel(Number(value.toFixed(1))) : "—";

// Side-by-side season stats; `better` says which way wins so the stronger value is marked.
function comparisonRows(a, b) {
  const sa = seasonSummary(a.history, a.row.rating);
  const sb = seasonSummary(b.history, b.row.rating);
  const course = (summary, key, field) => summary.courses[key]?.[field];
  return [
    ["Rank", a.row.rank, b.row.rank, "low"],
    ["Rating", a.row.rating, b.row.rating, "high"],
    ["Peak rating", sa.peak, sb.peak, "high"],
    ["Win %", a.row.rate, b.row.rate, "high", rateText],
    ["Top 3 %", a.row.topThreeRate, b.row.topThreeRate, "high", rateText],
    ["Current win streak", sa.currentStreak, sb.currentStreak, "high"],
    ["Longest win streak", sa.longestStreak, sb.longestStreak, "high"],
    ["18-hole average", course(sa, "18-hole", "average"), course(sb, "18-hole", "average"), "low", averageText],
    ["18-hole best", course(sa, "18-hole", "best"), course(sb, "18-hole", "best"), "low", scoreLabel],
    ["9-hole average", course(sa, "9-hole", "average"), course(sb, "9-hole", "average"), "low", averageText],
    ["9-hole best", course(sa, "9-hole", "best"), course(sb, "9-hole", "best"), "low", scoreLabel],
    ["Matches", a.row.matches ?? sa.matches, b.row.matches ?? sb.matches, null],
  ];
}

function placeWithScore(place, score) {
  return `${ordinal(place)}${score !== null && score !== undefined ? ` <span class="h2h-score">${scoreLabel(score)}</span>` : ""}`;
}

export function comparisonHtml(a, b) {
  const nameA = escapeHtml(a.row.name || "Player");
  const nameB = escapeHtml(b.row.name || "Player");
  const record = headToHead(a.history, b.row.id);
  const shared = record.meetings.length;
  const split = shared ? `<div class="h2h-bar" role="img" aria-label="${nameA} ahead ${record.ahead}, same place ${record.same}, ${nameB} ahead ${record.behind}">${[
    [record.ahead, "is-a", `${nameA} finished ahead&#10;${plural(record.ahead, "match")}`],
    [record.same, "is-same", `Same place&#10;${plural(record.same, "match")}`],
    [record.behind, "is-b", `${nameB} finished ahead&#10;${plural(record.behind, "match")}`],
  ].filter(([count]) => count).map(([count, side, tip]) => `<span class="h2h-segment ${side}" style="flex-grow:${count}" data-tip="${tip}"></span>`).join("")}</div>` : "";
  const meetings = record.meetings.slice(-6).reverse();
  const rows = comparisonRows(a, b).map(([label, va, vb, better, format = value => value ?? "—"]) => {
    const both = Number.isFinite(va) && Number.isFinite(vb) && va !== vb && better;
    const aWins = both && (better === "high" ? va > vb : va < vb);
    const bWins = both && !aWins;
    return `<tr><td${aWins ? ' class="is-better is-a"' : ""}>${format(va)}</td><th scope="row">${label}</th><td${bWins ? ' class="is-better is-b"' : ""}>${format(vb)}</td></tr>`;
  }).join("");
  return `<div class="h2h-record">
      <div class="h2h-side is-a"><strong>${record.ahead}</strong><span>${nameA}</span></div>
      <div class="h2h-summary">${split || '<p class="player-detail-empty">No shared matches this season.</p>'}<span class="player-detail-meta">${plural(shared, "shared match")}${record.same ? ` · ${record.same} same place` : ""}</span></div>
      <div class="h2h-side is-b"><strong>${record.behind}</strong><span>${nameB}</span></div>
    </div>
    <div class="h2h-columns">
      <table class="h2h-compare"><caption class="player-detail-meta">Season stats</caption><thead><tr><th scope="col">${nameA}</th><th scope="col"><span class="ranking-sr-only">Stat</span></th><th scope="col">${nameB}</th></tr></thead><tbody>${rows}</tbody></table>
      ${meetings.length ? `<table class="h2h-meetings"><caption class="player-detail-meta">Recent meetings</caption><thead><tr><th scope="col">Date</th><th scope="col">Course</th><th scope="col">${nameA}</th><th scope="col">${nameB}</th></tr></thead><tbody>${meetings.map(meeting => `<tr><td>${shortDate(meeting.timestamp)}</td><td>${meeting.course || "—"}</td><td${meeting.place < meeting.opponentPlace ? ' class="is-better is-a"' : ""}>${placeWithScore(meeting.place, meeting.score)}</td><td${meeting.opponentPlace < meeting.place ? ' class="is-better is-b"' : ""}>${placeWithScore(meeting.opponentPlace, meeting.opponentScore)}</td></tr>`).join("")}</tbody></table>` : ""}
    </div>`;
}

// The comparison search: `resolve` turns typed text into a player id, `lookup` gives that player's row and history.
export function attachHeadToHead(body, { self, history, resolve, lookup, initial, onChange }) {
  const input = body.querySelector(".h2h-search input");
  const result = body.querySelector(".h2h-result");
  if (!input) return;
  const empty = result.innerHTML;
  // A later search supersedes a comparison still waiting for the other player's matches.
  let latest = 0;
  const show = (text, announce) => {
    const request = ++latest;
    const id = resolve(text);
    if (!text.trim()) { result.innerHTML = empty; onChange?.(null); return; }
    if (!id) { if (announce) result.innerHTML = `<p class="player-detail-empty">No ranked player named “${escapeHtml(text.trim())}” this season.</p>`; return; }
    if (id === self.id) { result.innerHTML = '<p class="player-detail-empty">Choose a different player to compare.</p>'; return; }
    const other = lookup(id);
    if (other.pending) {
      result.innerHTML = `<p class="player-detail-empty">Loading ${other.row?.name ? escapeHtml(other.row.name) + "’s " : ""}matches…</p>`;
      onChange?.(id);
      other.pending.then(() => { if (request === latest && input.isConnected) show(input.value, announce); });
      return;
    }
    if (!Array.isArray(other.history)) {
      result.innerHTML = '<p class="player-detail-empty">Opponent match history is unavailable. <button type="button" class="league-retry">Try again</button></p>';
      result.querySelector("button").addEventListener("click", () => {
        other.retry();
        show(input.value, true);
      });
      return;
    }
    result.innerHTML = comparisonHtml({ row: self, history }, { row: other.row, history: other.history });
    onChange?.(id);
  };
  input.addEventListener("input", () => show(input.value, false));
  input.addEventListener("change", () => show(input.value, true));
  if (initial) {
    input.value = initial;
    show(initial, true);
  }
}

const svgText = (x, y, text, anchor = "middle") => `<text x="${x}" y="${y}" text-anchor="${anchor}">${escapeHtml(text)}</text>`;

// A round step that splits a span into about `parts` gridlines: 1, 2, 2.5 or 5 times a power of ten.
export function niceStep(span, parts, multiples = [1, 2, 2.5, 5, 10]) {
  const raw = Math.max(span, 1) / parts;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return multiples.map(multiple => multiple * magnitude).find(step => step >= raw);
}

export function niceRange(values, parts = 4) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const step = niceStep((max - min) * 1.1 || 10, parts);
  const low = Math.floor((min - step * .1) / step) * step;
  const high = Math.ceil((max + step * .1) / step) * step;
  return { low, high, step };
}

// Whether the segment from (ax, ay) to (bx, by) touches the rectangle (Liang–Barsky clipping).
function segmentMeetsBox(ax, ay, bx, by, box) {
  let enter = 0, leave = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - box.x1], [dx, box.x2 - ax], [-dy, ay - box.y1], [dy, box.y2 - ay]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > leave) return false; enter = Math.max(enter, t); } else { if (t < enter) return false; leave = Math.min(leave, t); }
  }
  return true;
}

function segmentsCross([ax, ay], [bx, by], [cx, cy], [dx, dy]) {
  const side = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return side(ax, ay, bx, by, cx, cy) !== side(ax, ay, bx, by, dx, dy) && side(cx, cy, dx, dy, ax, ay) !== side(cx, cy, dx, dy, bx, by);
}

const grow = (box, pad) => ({ x1: box.x1 - pad, y1: box.y1 - pad, x2: box.x2 + pad, y2: box.y2 + pad });
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Finds open space for the peak label near the peak: inside the chart, clear of the rating line, the
// gridlines and the latest point by a margin, with a straight leader to the peak that crosses nothing.
// Nearer spots win, above the peak before below. Returns the label's box and its leader, or null.
export function placePeakLabel({ peak: [px, py], size: [w, h], line, grid, bounds, avoid = [] }) {
  let best = null;
  for (let dy = -72; dy <= 72; dy += 3) {
    for (let dx = -110; dx <= 110; dx += 3) {
      const box = { x1: px + dx - w / 2, y1: py + dy - h / 2, x2: px + dx + w / 2, y2: py + dy + h / 2 };
      if (box.x1 < bounds.x1 || box.x2 > bounds.x2 || box.y1 < bounds.y1 || box.y2 > bounds.y2) continue;
      const near = [clamp(px, box.x1, box.x2), clamp(py, box.y1, box.y2)];
      const distance = Math.hypot(near[0] - px, near[1] - py);
      // Far enough for a visible leader, but not so far that it loses the peak.
      if (distance < 14 || distance > 64) continue;
      if (grid.some(gridY => gridY > box.y1 - 7 && gridY < box.y2 + 7)) continue;
      if (avoid.some(other => !(other.x2 < box.x1 - 8 || other.x1 > box.x2 + 8 || other.y2 < box.y1 - 8 || other.y1 > box.y2 + 8))) continue;
      const clearance = grow(box, 8);
      let open = true;
      for (let index = 1; open && index < line.length; index++) {
        const [ax, ay] = line[index - 1], [bx, by] = line[index];
        if (Math.max(ax, bx) < clearance.x1 || Math.min(ax, bx) > clearance.x2) continue;
        if (segmentMeetsBox(ax, ay, bx, by, clearance)) open = false;
      }
      if (!open) continue;
      // The leader runs from just off the label to just short of the peak.
      const ux = (px - near[0]) / distance, uy = (py - near[1]) / distance;
      const start = [near[0] + ux * 3, near[1] + uy * 3];
      const end = [px - ux * 4, py - uy * 4];
      const reach = [px - ux * 7, py - uy * 7];
      const [low, high] = [Math.min(start[0], reach[0]), Math.max(start[0], reach[0])];
      for (let index = 1; open && index < line.length; index++) {
        const [ax] = line[index - 1], [bx] = line[index];
        if (Math.max(ax, bx) < low || Math.min(ax, bx) > high) continue;
        if (segmentsCross(start, reach, line[index - 1], line[index])) open = false;
      }
      if (!open) continue;
      const score = distance + (dy > 0 ? 30 : 0) + Math.abs(dx) * .12;
      if (!best || score < best.score) best = { score, box, start, end };
    }
  }
  return best;
}

// The rating line follows the OBS player graphic: faint gridlines, a teal line and a coral latest point.
function eloChart(points, width, height) {
  if (points.length < 2) return `<p class="player-detail-empty">No rated matches this season.</p>`;
  // The margins only just hold what sits outside the plot: half a rating label above the top gridline and
  // below the bottom one, the widest rating label (about 6px a digit, 8px from the plot) on the left, and the
  // latest point on the right. The panel's even padding supplies the space around the chart.
  const { low, high, step } = niceRange(points.map(point => point.elo));
  const digits = Math.max(String(Math.round(low)).length, String(Math.round(high)).length);
  const left = 10 + digits * 6, right = width - 3, top = 4, bottom = height - 4;
  const x = index => left + index / (points.length - 1) * (right - left);
  const y = elo => bottom - (elo - low) / (high - low) * (bottom - top);
  let grid = "";
  for (let elo = low; elo <= high + step / 2; elo += step) {
    grid += `<line class="chart-grid" x1="${left}" x2="${right}" y1="${y(elo)}" y2="${y(elo)}"/>${svgText(left - 8, y(elo) + 4, Math.round(elo), "end")}`;
  }
  const line = points.map((point, index) => `${x(index).toFixed(1)},${y(point.elo).toFixed(1)}`).join(" ");
  const last = points.at(-1);
  // The season's highest rating (its first occurrence) is labelled in the nearest open space, with a plain
  // line drawn like the axis pointing to it.
  const peakIndex = points.reduce((best, point, index) => point.elo > points[best].elo ? index : best, 0);
  const px = x(peakIndex), py = y(points[peakIndex].elo);
  const peakText = `Peak: ${Math.round(points[peakIndex].elo)}`;
  const gridYs = [];
  for (let elo = low; elo <= high + step / 2; elo += step) gridYs.push(y(elo));
  const latest = [x(points.length - 1), y(last.elo)];
  // Axis labels are 10px, with a 12px text box; each character is about 6px wide.
  const spot = placePeakLabel({
    peak: [px, py], size: [peakText.length * 6, 12],
    line: points.map((point, index) => [x(index), y(point.elo)]), grid: gridYs,
    bounds: { x1: left + 2, y1: 0, x2: width, y2: bottom },
    avoid: [{ x1: latest[0] - 5, y1: latest[1] - 5, x2: latest[0] + 5, y2: latest[1] + 5 }],
  }) ?? { box: { x1: px - peakText.length * 3, y1: py - 26, x2: px + peakText.length * 3, y2: py - 16 }, start: [px, py - 14], end: [px, py - 4] };
  const point = value => value.toFixed(1);
  const peakMark = `<g class="elo-peak"><line x1="${point(spot.start[0])}" y1="${point(spot.start[1])}" x2="${point(spot.end[0])}" y2="${point(spot.end[1])}"/><text x="${point((spot.box.x1 + spot.box.x2) / 2)}" y="${point((spot.box.y1 + spot.box.y2) / 2)}" text-anchor="middle" dominant-baseline="central">${escapeHtml(peakText)}</text></g>`;
  return `<svg class="elo-chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Elo from ${Math.round(points[0].elo)} to ${Math.round(last.elo)} over ${plural(points.filter(point => point.number).length, "match")}, peak ${Math.round(points[peakIndex].elo)}">
    ${grid}
    <polyline class="elo-line" points="${line}"/>
    ${peakMark}
    <line class="elo-cursor" x1="0" x2="0" y1="${top}" y2="${bottom}" visibility="hidden"/>
    <circle class="elo-hover" r="4" visibility="hidden"/>
    <circle class="elo-latest" cx="${x(points.length - 1)}" cy="${y(last.elo)}" r="4.5"/>
    <rect class="chart-hit" data-elo-hit x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" data-left="${left}" data-right="${right}" data-low="${low}" data-high="${high}" data-top="${top}" data-bottom="${bottom}"/>
  </svg>`;
}

function eloTip(point) {
  if (point.start) return `Season start\nElo ${Math.round(point.elo)}`;
  if (point.adjustment) {
    const change = `${point.delta > 0 ? "▲" : "▼"}${Math.abs(Math.round(point.delta))}`;
    return `Rating adjustment\n${point.timestamp ? "" : "Current "}Elo ${Math.round(point.elo)} (${change})`;
  }
  const delta = point.delta ?? (point.oldElo !== null ? point.newElo - point.oldElo : null);
  const change = delta === null ? "" : ` (${delta > 0 ? "▲" : delta < 0 ? "▼" : ""}${Math.abs(Math.round(delta))})`;
  const finish = point.place ? `${ordinal(point.place)} place · ` : "";
  return `Match ${point.number} · ${shortDate(point.timestamp)}\n${finish}Elo ${Math.round(point.elo)}${change}`;
}

function roundedTop(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

// Score histogram: one column per whole score, stacked by finish from 1st at the baseline up.
function scoreChart(history, course, width) {
  const { rounds, bins } = scoreBins(history, course);
  if (!rounds) return `<p class="player-detail-empty">No ${course} rounds recorded.</p>`;
  const height = 150;
  const left = 26, right = width - 6, top = 8, bottom = height - 20;
  const peak = Math.max(...bins.map(bin => bin.total));
  const step = Math.max(1, niceStep(peak, 4, [1, 2, 5, 10]));
  const yMax = Math.ceil(peak / step) * step;
  const y = count => bottom - count / yMax * (bottom - top);
  const band = (right - left) / bins.length;
  const barWidth = Math.max(2, Math.min(26, band - 2));
  const labelEvery = Math.ceil(bins.length / Math.max(1, Math.floor((right - left) / 30)));
  let marks = "";
  for (let tick = 0; tick <= yMax; tick += step) {
    marks += `<line class="chart-grid" x1="${left}" x2="${right}" y1="${y(tick)}" y2="${y(tick)}"/>${svgText(left - 6, y(tick) + 4, tick, "end")}`;
  }
  bins.forEach((bin, index) => {
    // Golf scores read best-to-the-right: the lowest score takes the last slot.
    const slot = bins.length - 1 - index;
    const center = left + band * (slot + .5);
    const x = center - barWidth / 2;
    if (index % labelEvery === 0 || index === bins.length - 1 && bins.length <= 3) marks += svgText(center, height - 6, scoreLabel(bin.score));
    let base = bottom;
    const filled = FINISHES.filter(finish => bin.groups[finish.key]);
    filled.forEach((finish, layer) => {
      const h = bin.groups[finish.key] / yMax * (bottom - top);
      const topEdge = base - h;
      // A 1px surface gap separates stacked finishes; the top segment carries the rounded end.
      const gap = layer > 0 ? 1 : 0;
      marks += layer === filled.length - 1
        ? `<path d="${roundedTop(x, topEdge, barWidth, Math.max(1, h - gap), 3)}" fill="${finish.color}"/>`
        : `<rect x="${x}" y="${topEdge}" width="${barWidth}" height="${Math.max(1, h - gap)}" fill="${finish.color}"/>`;
      base = topEdge;
    });
    const breakdown = FINISHES.filter(finish => bin.groups[finish.key]).map(finish => `${finish.label}: ${bin.groups[finish.key]}`).join("\n");
    const tip = `${scoreLabel(bin.score)} · ${plural(bin.total, "round")}${breakdown ? "\n" + breakdown : ""}`;
    marks += `<rect class="chart-hit" x="${left + band * slot}" y="${top}" width="${band}" height="${bottom - top}" data-tip="${escapeHtml(tip).replaceAll("\n", "&#10;")}"/>`;
  });
  const best = bins[0].score;
  const average = history.filter(match => match.course === course && match.score !== null).reduce((sum, round) => sum + round.score, 0) / rounds;
  return `<svg class="score-chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${plural(rounds, `${course} round`)}, best ${scoreLabel(best)}, average ${average.toFixed(1)}">${marks}<line class="chart-axis" x1="${left}" x2="${right}" y1="${bottom}" y2="${bottom}"/></svg>`;
}

// Charts are drawn at their measured width and redrawn when the section is resized.
export function drawPlayerCharts(body, history, rating = null) {
  if (!history) return;
  const points = eloPoints(history, rating);
  for (const chart of body.querySelectorAll('[data-chart="scores"]')) {
    chart.innerHTML = scoreChart(history, chart.dataset.course, Math.max(160, Math.floor(chart.clientWidth)));
  }
  // The Elo chart fills its panel beside the finishes and scores, so it is measured once they are drawn;
  // its SVG sits out of flow.
  const elo = body.querySelector('[data-chart="elo"]');
  if (elo) elo.innerHTML = eloChart(points, Math.max(160, Math.floor(elo.clientWidth)), Math.max(180, Math.floor(elo.clientHeight)));
  body.eloPoints = points;
}

function showTip(body, text, clientX, clientY) {
  if (matchTip) matchTip.hidden = true;
  const tip = body.querySelector(".chart-tooltip");
  tip.textContent = text;
  tip.hidden = false;
  const area = body.getBoundingClientRect();
  const x = Math.min(clientX - area.left + 12, area.width - tip.offsetWidth - 4);
  const y = clientY - area.top - tip.offsetHeight - 10;
  tip.style.transform = `translate(${Math.max(4, x)}px, ${y < 4 ? clientY - area.top + 16 : y}px)`;
}

// A match's leaderboard hangs from its top corner beside the hovered point, so it grows and shrinks downward
// with the number of players. It lives on the page rather than in the section so it can extend over the
// rows below; it flips left near the window's edge and moves up only as far as the window requires.
let matchTip = null;
let matchBody = null;
let matchHtml = "";

function matchTipElement() {
  if (matchTip) return matchTip;
  matchTip = document.createElement("div");
  matchTip.className = "chart-tooltip is-match";
  matchTip.setAttribute("role", "tooltip");
  matchTip.hidden = true;
  document.body.append(matchTip);
  replaceBrokenAvatars(matchTip);
  // The popover is placed in the window, so scrolling leaves it behind its point; hide it until the next move.
  addEventListener("scroll", () => { if (matchBody) hideTip(matchBody); }, { capture: true, passive: true });
  return matchTip;
}

function showMatch(body, html, clientX, clientY) {
  body.querySelector(".chart-tooltip").hidden = true;
  const tip = matchTipElement();
  matchBody = body;
  if (matchHtml !== html) {
    matchHtml = html;
    tip.innerHTML = html;
  }
  tip.hidden = false;
  const margin = 8;
  const width = document.documentElement.clientWidth;
  const x = clientX + 16 + tip.offsetWidth <= width - margin ? clientX + 16 : clientX - 16 - tip.offsetWidth;
  const y = Math.min(clientY - 12, innerHeight - tip.offsetHeight - margin);
  tip.style.transform = `translate(${Math.max(margin, x)}px, ${Math.max(margin, y)}px)`;
}

function hideTip(body) {
  const tip = body.querySelector(".chart-tooltip");
  if (tip) tip.hidden = true;
  if (matchTip && matchBody === body) matchTip.hidden = true;
  for (const svg of body.querySelectorAll(".elo-chart")) {
    svg.querySelector(".elo-cursor").setAttribute("visibility", "hidden");
    svg.querySelector(".elo-hover").setAttribute("visibility", "hidden");
  }
}

// One tooltip per section: finish segments and score columns carry their text; the Elo chart snaps
// a crosshair to the nearest match.
// Hovering a match on the Elo chart shows that match's full leaderboard; `profiles` supplies avatars.
export function attachTooltips(body, { profiles = new Map(), self = null, personalBests = () => null } = {}) {
  if (!body.querySelector(".chart-tooltip")) return;
  body.addEventListener("pointermove", event => {
    const hit = event.target.closest("[data-tip], [data-elo-hit]");
    if (!hit) return hideTip(body);
    if (!hit.hasAttribute("data-elo-hit")) return showTip(body, hit.dataset.tip, event.clientX, event.clientY);
    const points = body.eloPoints;
    const svg = hit.ownerSVGElement;
    const { left, right, low, high, top, bottom } = Object.fromEntries(Object.entries(hit.dataset).map(([key, value]) => [key, Number(value)]));
    const box = svg.getBoundingClientRect();
    const ratio = (event.clientX - box.left - left) / (right - left);
    const index = Math.max(0, Math.min(points.length - 1, Math.round(ratio * (points.length - 1))));
    const point = points[index];
    const cx = left + index / (points.length - 1) * (right - left);
    const cy = bottom - (point.elo - low) / (high - low) * (bottom - top);
    const cursor = svg.querySelector(".elo-cursor");
    cursor.setAttribute("x1", cx); cursor.setAttribute("x2", cx); cursor.setAttribute("visibility", "visible");
    const dot = svg.querySelector(".elo-hover");
    dot.setAttribute("cx", cx); dot.setAttribute("cy", cy); dot.setAttribute("visibility", "visible");
    if (point.match) showMatch(body, matchPopover(point.match, profiles, self, personalBests()), box.left + cx, box.top + cy);
    else showTip(body, eloTip(point), box.left + cx, box.top + cy);
  });
  body.addEventListener("pointerleave", () => hideTip(body));
}
