// The World Cup's group tables and knockout bracket, shared by the World Cup page (worldcup.html) and
// the homepage's World Cup section (home-sections.mjs). Both take the edition as readPublishedWorldCup
// (published-worldcup.mjs) returns it; worldcup-stages.css styles the markup.
import {
  getWorldCupMatchOutcome,
  worldCupFlagForTeam,
  worldCupMatchHasScore,
  worldCupRoundLabel,
  worldCupTeamLabel,
} from "./worldcup-data.js";

export function escapeHtml(value){
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const teamKey = value => String(value || "").trim().toLowerCase();
const scoreText = value => String(value ?? "").trim() || "-";
const isFinalRound = round => /^(F|Final)$/i.test(String(round || "").trim());

// A team's flag and name; an open slot shows the fallback (its label, such as "Wildcard 1", or TBD).
export function worldCupTeamLabelHtml(teamName, fallback = "TBD"){
  const rawName = String(teamName ?? "").trim();
  let label = worldCupTeamLabel(rawName) || rawName || fallback;
  if(rawName && label !== rawName && label.endsWith(rawName)) label = rawName;
  const flagCode = rawName ? worldCupFlagForTeam(rawName) : "";
  const hasSafeFlagCode = /^[a-z0-9-]+$/i.test(flagCode);
  return `<span class="wc-team-label">${hasSafeFlagCode ? `<img class="wc-flag-icon" src="/assets/flag-icons/4x3/${escapeHtml(flagCode.toLowerCase())}.svg" alt="" aria-hidden="true" decoding="async" />` : ""}<span class="wc-team-label-text">${escapeHtml(label)}</span></span>`;
}

// The bracket's rounds in playing order; the final and the third-place match share the last column.
export function worldCupBracketRounds(matches, year){
  const roundGroups = new Map();
  const hasThirdPlace = (matches || []).some(match => String(match.round || "").trim() === "3rd");
  (matches || []).forEach((match) => {
    const rawRound = String(match.round || "").trim();
    const key = rawRound === "F" || rawRound === "Final" || rawRound === "3rd" ? "Medal" : rawRound;
    if(!roundGroups.has(key)){
      roundGroups.set(key, {
        key,
        label: key === "Medal" ? (hasThirdPlace ? "Medal Matches" : "Final") : worldCupRoundLabel(rawRound),
        matches: [],
      });
    }
    roundGroups.get(key).matches.push(match);
  });
  const order = Number(year) === 2024 ? ["R24", "R16", "QF", "SF", "Medal"] : ["R16", "QF", "SF", "Medal"];
  return [...roundGroups.values()]
    .sort((left, right) => order.indexOf(left.key) - order.indexOf(right.key))
    .map(group => ({
      ...group,
      matches: group.matches.slice().sort((left, right) => Number(left.id || 0) - Number(right.id || 0)),
    }));
}

function spacingIndexForRound(groups, index, year, countOverride = null){
  if(Number(year) === 2024 && index < 2) return 0;
  const firstCount = groups[0]?.matches?.length || 1;
  const count = countOverride || groups[index]?.matches?.length || 1;
  const ratio = Math.max(1, firstCount / count);
  return Math.max(0, Math.round(Math.log2(ratio)));
}

// One side of a match: the team (or its slot's label), its score, and whether it won.
function matchRowHtml(match, side, fallback){
  const team = side === "team1" ? match.team1 : match.team2;
  const score = side === "team1" ? match.score1 : match.score2;
  const outcome = getWorldCupMatchOutcome(match, team);
  const isBye = outcome?.outcome === "bye" || /^bye$/i.test(team);
  const isWinner = outcome?.outcome === "win" && !isBye;
  const classes = ["wc-match-row", isWinner && "is-winner", isBye && "is-bye", !team && "is-open"].filter(Boolean).join(" ");
  return `<div class="${classes}"><span class="wc-team-name">${worldCupTeamLabelHtml(team, fallback)}</span><span class="wc-score${score ? "" : " is-empty"}">${escapeHtml(scoreText(score))}</span></div>`;
}

function medalMatchLabel(match){
  const round = String(match?.round || "").trim();
  if(isFinalRound(round)) return "Championship";
  if(round === "3rd") return "3rd Place";
  return "";
}

function bracketMatchHtml(match, label = ""){
  const slotLabel = side => String((side === "team1" ? match.label1 : match.label2) || "").trim() || "TBD";
  return `<div class="wc-bracket-match${label ? " has-label" : ""}"><div class="wc-match-card${label ? " has-label" : ""}" title="${escapeHtml(`${worldCupRoundLabel(match.round)} ${match.id || ""}`.trim())}">${label ? `<div class="wc-match-label">${escapeHtml(label)}</div>` : ""}${matchRowHtml(match, "team1", slotLabel("team1"))}${matchRowHtml(match, "team2", slotLabel("team2"))}</div></div>`;
}

// The knockout bracket, one column per round, with hairline connectors between rounds. The spacing is
// computed from the card height, which the grid carries as --wc-match-height for the stylesheet.
export function worldCupBracketHtml(data, { matchHeight = 64, gap = 8 } = {}){
  const groups = worldCupBracketRounds(data?.bracket, data?.year);
  const baseStep = matchHeight + (gap * 2);
  return `<div class="wc-bracket-scroll"><div class="wc-bracket-grid" data-year="${escapeHtml(data?.year)}" style="--wc-match-height:${matchHeight}px">${groups.map((group, index) => {
    const isMedalRound = group.key === "Medal";
    const spacingIndex = spacingIndexForRound(groups, index, data?.year, isMedalRound ? 1 : null);
    const roundGap = isMedalRound ? gap : Math.round((baseStep * (2 ** spacingIndex) - matchHeight) / 2);
    const topPadding = spacingIndex ? Math.round((baseStep * ((2 ** spacingIndex) - 1)) / 2) : 0;
    return `<div class="wc-round-column" style="--wc-round-gap:${roundGap}px;--wc-round-padding-top:${topPadding}px;"><h3 class="wc-round-title">${escapeHtml(group.label)}</h3><div class="wc-round-stack">${group.matches.map(match => bracketMatchHtml(match, isMedalRound ? medalMatchLabel(match) : "")).join("")}</div></div>`;
  }).join("")}</div></div>`;
}

// The teams that reached the bracket, as lower-case names.
export function worldCupQualifiedTeamKeys(data){
  return new Set((data?.bracket || []).flatMap(match => [teamKey(match.team1), teamKey(match.team2)]).filter(key => key && key !== "bye"));
}

// A group's standings table, in its titled card. tableClass picks the page's table style.
export function worldCupGroupTableHtml(group, qualifiedKeys = new Set(), { tableClass = "site-table", titleTag = "h2" } = {}){
  return `<div class="group-card"><${titleTag} class="group-title">${escapeHtml(group.name)}</${titleTag}><table class="standings-table ${escapeHtml(tableClass)}" aria-label="${escapeHtml(group.name)} standings"><thead><tr><th scope="col">Team</th><th scope="col">Pts</th><th scope="col">Diff</th><th scope="col">${escapeHtml(group.recordHeader)}</th></tr></thead><tbody>${(group.standings || []).map(row => `<tr${qualifiedKeys.has(teamKey(row.team)) ? ' class="is-qualified"' : ""}><td>${worldCupTeamLabelHtml(row.team, "-")}</td><td>${escapeHtml(row.points || "-")}</td><td>${escapeHtml(row.differential || "-")}</td><td>${escapeHtml(row.record || "-")}</td></tr>`).join("")}</tbody></table></div>`;
}

// A group's games, one column per round.
export function worldCupGroupGamesHtml(group){
  const roundColumn = (roundNumber) => {
    const games = (group.games || []).filter(game => Number(game.block) === roundNumber);
    return `<div class="group-game-column"><p class="group-round-label">Round ${roundNumber}</p>${games.map(game => `<div class="group-game">${matchRowHtml(game, "team1", "TBD")}${matchRowHtml(game, "team2", "TBD")}</div>`).join("")}</div>`;
  };
  return `<div class="games-card"><div class="games-grid">${[1, 2, 3].map(roundColumn).join("")}</div></div>`;
}

// The team that won the final, once it has a score; "" before then.
export function worldCupChampion(data){
  const final = (data?.bracket || []).find(match => isFinalRound(match.round));
  if(!final || !worldCupMatchHasScore(final)) return "";
  const teams = [final.team1, final.team2].map(team => String(team || "").trim());
  if(teams.some(team => !team)) return "";
  if(getWorldCupMatchOutcome(final, teams[0])?.outcome === "win") return teams[0];
  if(getWorldCupMatchOutcome(final, teams[1])?.outcome === "win") return teams[1];
  return "";
}
