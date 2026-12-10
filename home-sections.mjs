// The homepage's sections in the order an admin set (public.homepage_configuration). The three league
// bands are in the page; each tournament shown gets a band here with a summary of its latest published
// edition: the last rounds of its bracket, its groups before the bracket starts, or the top of its
// leaderboard. The World Cup shows the stage an admin chose, its group tables or its whole bracket, drawn
// as the World Cup page draws them. The full page has everything else.
import { escapeHtml } from "./ranked/table.mjs?v=33558aa9a016";
import { tournamentEditionUrl } from "./tournament-edition-url.mjs";
import { readPublishedEditions, readTournamentEdition } from "./tournament-results.mjs";
import { homepageSection } from "./homepage-sections.mjs";
import { noptationalLeaders, noptationalRows } from "./noptational-results.mjs";
import { loadHomepageConfiguration, loadHomepageSections, readSavedHomepageSections } from "./homepage-configuration.mjs?v=5a5dad953a1b";
// The same specifier as the inline script in index.html, so the page loads one copy of the module.
import { readPublishedWorldCup } from "./published-worldcup.mjs?v=206cbd9712d8";
import { worldCupBracketHtml, worldCupChampion, worldCupGroupTableHtml, worldCupQualifiedTeamKeys, worldCupTeamLabelHtml } from "./worldcup-stages.mjs?v=d480b64599ac";

const LEAGUE_BANDS = { ranked:"ranked-league", proleague:"shotgun-pro-league", superleague:"super-league" };
const bandId = key => LEAGUE_BANDS[key] || `tournament-${key}`;

// ----- Tournament data, as the summary shows it -----

const ROUND_TITLES = {
  R1:"First round", R2:"Second round", R64:"Round of 64", R32:"Round of 32", R16:"Round of 16",
  QF:"Quarter-finals", R8:"Quarter-finals", SF:"Semi-finals", R4:"Semi-finals", F:"Final", FINAL:"Final",
};
const roundTitle = code => ROUND_TITLES[String(code).toUpperCase()] || String(code);
const isPlacementRound = code => /^(3rd|third|3)/i.test(String(code));
const scoreText = (row, side) => String(row?.[`score_${side}_text`] ?? row?.[`score_${side}`] ?? "");

// A bracket's matches, rounds in playing order, with each side's name, score and whether it won.
export function bracketRounds(data) {
  const stage = data?.stages?.find(row => row.stage_key === "bracket") || data?.stages?.find(row => row.stage_key === "finals");
  if (!stage) return [];
  const entrants = new Map((data.entrants ?? []).map(row => [row.id, row]));
  const entryNames = new Map((data.stage_entries ?? []).filter(row => row.stage_id === stage.id && row.entrant_id && row.display_name)
    .map(row => [row.entrant_id, row.display_name]));
  const teams = new Map((data.teams ?? []).map(row => [row.id, row.name]));
  const states = new Map((data.bracket_state ?? []).map(row => [row.match_id, row]));
  const rounds = new Map();
  for (const match of (data.matches ?? []).filter(row => row.stage_id === stage.id).sort((a, b) => a.sort_order - b.sort_order)) {
    const state = states.get(match.id) || match;
    const side = key => {
      const entrantId = state[`${key}_entrant_id`];
      const teamId = state[`${key}_team_id`];
      const name = state[`${key}_is_bye`] ? "BYE"
        : teamId ? teams.get(teamId) || ""
        : entryNames.get(entrantId) || entrants.get(entrantId)?.display_name || "";
      return { name, score: scoreText(match, key), won: state.winner_side === key };
    };
    if (!rounds.has(match.round_code)) rounds.set(match.round_code, { code: match.round_code, title: roundTitle(match.round_code), matches: [], hasParticipants: false });
    const round = rounds.get(match.round_code);
    const top = side("a");
    const bottom = side("b");
    if ((top.name && !state.a_is_bye) || (bottom.name && !state.b_is_bye)) round.hasParticipants = true;
    round.matches.push({ top, bottom });
  }
  return [...rounds.values()];
}

const totalText = (total, rounds) => !rounds ? "—" : total === 0 ? "E" : total > 0 ? `+${total}` : String(total);

// The groups of a round-robin stage: each group's teams in standing order.
export function groupStandings(data) {
  const stage = data?.stages?.find(row => row.format === "round_robin");
  if (!stage) return [];
  const teams = new Map((data.teams ?? []).map(row => [row.id, row.name]));
  const entrants = new Map((data.entrants ?? []).map(row => [row.id, row.display_name]));
  const groups = new Map();
  for (const entry of (data.stage_entries ?? []).filter(row => row.stage_id === stage.id)) {
    const key = entry.group_key || "";
    if (!groups.has(key)) groups.set(key, { name: key ? `Group ${key}` : "Standings", rows: [] });
    groups.get(key).rows.push({
      rank: entry.slot,
      name: teams.get(entry.team_id) || entrants.get(entry.entrant_id) || entry.display_name || "",
      record: entry.typed_record || "",
      points: String(entry.typed_points ?? entry.details?.points_text ?? ""),
    });
  }
  return [...groups.values()].map(group => ({ ...group, rows: group.rows.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99)) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// ----- Markup -----

function matchHtml(match, highlights = {}) {
  const row = (side, other) => {
    const classes = ["match-row"];
    if (side.won) classes.push("winner");
    if (side.won && highlights.winner) classes.push(highlights.winner);
    if (other.won && highlights.loser) classes.push(highlights.loser);
    const name = side.name || "TBD";
    return `<div class="${classes.join(" ")}"><div class="match-player${side.name ? "" : " is-tbd"}" title="${escapeHtml(name)}"><span class="tournament-player-name">${escapeHtml(name)}</span></div><div class="match-stats"><div class="stat games">${escapeHtml(side.score || "–")}</div></div></div>`;
  };
  return `<article class="match-card">${row(match.top, match.bottom)}${row(match.bottom, match.top)}</article>`;
}

// Show up to three populated rounds. Keep the final visible when its third-place match has teams.
function bracketHtml(rounds) {
  const main = rounds.filter(round => !isPlacementRound(round.code));
  const placement = rounds.find(round => isPlacementRound(round.code));
  const final = main.find(round => /^(F|Final)$/i.test(round.code) && round.matches.length === 1);
  const populated = main.filter(round => round.hasParticipants || (round === final && placement?.hasParticipants));
  const shown = (populated.length ? populated : main).slice(-3);
  const champion = final && [final.matches[0].top, final.matches[0].bottom].find(side => side.won)?.name;
  return `${champion ? `<p class="tournament-champion"><span class="tournament-champion-label">Champion</span><span class="tournament-champion-name">${escapeHtml(champion)}</span></p>` : ""}
    <div class="tournament-bracket" style="--round-count:${shown.length}">${shown.map(round => {
      const isFinal = round === final;
      const cards = round.matches.map(match => matchHtml(match, isFinal ? { winner: "highlight-gold", loser: "highlight-silver" } : {})).join("");
      const third = isFinal && placement ? `<p class="match-label">3rd place</p>${placement.matches.map(match => matchHtml(match, { winner: "highlight-bronze" })).join("")}` : "";
      return `<section class="tournament-round" aria-label="${escapeHtml(round.title)}"><h3 class="match-label">${escapeHtml(round.title)}</h3><div class="tournament-round-matches">${cards}${third}</div></section>`;
    }).join("")}</div>`;
}

function leaderboardHtml(leaders, label) {
  return `<div class="league-panel tournament-leaderboard"><table class="super-table" aria-label="${escapeHtml(label)} leaderboard"><thead><tr><th class="super-rank" scope="col">Pos</th><th class="super-player" scope="col">Player</th><th scope="col">Rounds</th><th scope="col">Total</th></tr></thead><tbody>${leaders.map(row => `<tr${row.rank === "Cut" ? ' class="is-cut"' : ""}><td class="super-rank">${escapeHtml(row.rank ?? "")}</td><td class="super-player"><span class="tournament-player-name">${escapeHtml(row.name)}</span></td><td>${escapeHtml(row.rounds)}</td><td class="tournament-total">${escapeHtml(totalText(row.total, row.rounds))}</td></tr>`).join("")}</tbody></table></div>`;
}

function groupsHtml(groups) {
  return `<div class="tournament-groups">${groups.map(group => `<div class="league-panel tournament-group"><h3 class="super-preview-title">${escapeHtml(group.name)}</h3><table class="super-table" aria-label="${escapeHtml(group.name)} standings"><thead><tr><th class="super-rank" scope="col">Rank</th><th class="super-player" scope="col">Team</th><th scope="col">Record</th><th scope="col">Pts</th></tr></thead><tbody>${group.rows.map(row => `<tr><td class="super-rank">${escapeHtml(row.rank ?? "")}</td><td class="super-player"><span class="tournament-player-name">${escapeHtml(row.name)}</span></td><td>${escapeHtml(row.record || "–")}</td><td>${escapeHtml(row.points || "–")}</td></tr>`).join("")}</tbody></table></div>`).join("")}</div>`;
}

// What the band's body shows: the bracket once any match has a player or team in it, otherwise the
// groups, otherwise the leaderboard.
export function tournamentSummaryHtml(data, label, key = "") {
  const rounds = bracketRounds(data);
  if (rounds.some(round => round.hasParticipants)) return bracketHtml(rounds);
  const groups = groupStandings(data);
  if (groups.length) return groupsHtml(groups);
  // The Noptational is the one stroke-play event; its leaders are ranked with its cut rules.
  const leaders = key === "noptational" ? noptationalLeaders(noptationalRows(data)) : [];
  if (leaders.length) return leaderboardHtml(leaders, label);
  if (rounds.length) return bracketHtml(rounds);
  return '<p class="league-unavailable">Results will appear here once play begins.</p>';
}

// ----- The World Cup -----

// The stage the World Cup section shows: the one an admin chose, or the other one when the edition has
// none of it; "" when it has neither.
export function worldCupShownStage(data, stage) {
  const has = { groups: Boolean(data?.groups?.length), bracket: Boolean(data?.bracket?.length) };
  if (has[stage]) return stage;
  return has.groups ? "groups" : has.bracket ? "bracket" : "";
}

// The bracket's cards are shorter than on the World Cup page, so the whole bracket fits the band.
const HOME_BRACKET_SPACING = Object.freeze({ matchHeight: 48, gap: 4 });

// The World Cup section's body: every group's table, or the knockout bracket under its champion.
export function worldCupSummaryHtml(data, stage) {
  const shown = worldCupShownStage(data, stage);
  if (shown === "groups") {
    const qualified = worldCupQualifiedTeamKeys(data);
    const groups = data.groups.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return `<div class="wc-home-groups">${groups.map(group => worldCupGroupTableHtml(group, qualified, { tableClass: "super-table", titleTag: "h3" })).join("")}</div>`;
  }
  if (shown === "bracket") {
    const champion = worldCupChampion(data);
    return `${champion ? `<p class="tournament-champion"><span class="tournament-champion-label">Champion</span><span class="tournament-champion-name">${worldCupTeamLabelHtml(champion)}</span></p>` : ""}<div class="wc-home-bracket">${worldCupBracketHtml(data, HOME_BRACKET_SPACING)}</div>`;
  }
  return '<p class="league-unavailable">Results will appear here once play begins.</p>';
}

const WORLD_CUP_STAGES = { groups: { label: "Group stage", tab: "group" }, bracket: { label: "Bracket stage", tab: "bracket" } };

async function fillWorldCupBand(band, edition, label) {
  const section = homepageSection("worldcup");
  const [data, configuration] = await Promise.all([readPublishedWorldCup(edition), loadHomepageConfiguration()]);
  const stage = WORLD_CUP_STAGES[worldCupShownStage(data, configuration.worldCupStage)];
  band.querySelector(".tournament-edition").textContent = stage ? `${label} · ${stage.label}` : label;
  // Full results opens the World Cup page at the stage shown here.
  if (stage) band.querySelector(".league-more").href = `${tournamentEditionUrl(section.publicPath, edition)}&tab=${stage.tab}`;
  band.querySelector(".tournament-summary").innerHTML = worldCupSummaryHtml(data, configuration.worldCupStage);
}

// ----- Bands -----

function tournamentBand(key) {
  const section = homepageSection(key);
  const band = document.createElement("section");
  band.className = "league-preview tournament-preview";
  band.id = bandId(key);
  band.dataset.homepageSection = key;
  band.style.setProperty("--theme", section.color);
  band.setAttribute("aria-labelledby", `${band.id}-title`);
  // A tournament with its own artwork shows it in place of the text title.
  const title = section.logo
    ? `<img class="league-header-logo" src="${escapeHtml(section.logo.src)}" alt="${escapeHtml(section.label)}" width="${section.logo.width}" height="${section.logo.height}">`
    : escapeHtml(section.label);
  band.innerHTML = `<header class="league-preview-header"><div class="league-preview-title"><h2 class="tournament-title" id="${band.id}-title">${title}</h2><span class="league-season tournament-edition"></span></div><a class="league-more">Full results <span aria-hidden="true">↗</span></a></header><div class="tournament-summary" aria-live="polite"><div class="tournament-loading skeleton" aria-label="Loading ${escapeHtml(section.label)}"></div></div>`;
  void fillTournamentBand(band, key);
  return band;
}

async function fillTournamentBand(band, key) {
  const section = homepageSection(key);
  const summary = band.querySelector(".tournament-summary");
  const more = band.querySelector(".league-more");
  let resultsUrl = section.publicPath;
  try {
    const edition = (await readPublishedEditions(key)).at(-1);
    // Nothing published yet: the tournament has nothing to show, so its band stays out of the page.
    if (!edition) { band.hidden = true; return; }
    resultsUrl = tournamentEditionUrl(section.publicPath, edition);
    more.href = resultsUrl;
    band.querySelector(".tournament-edition").textContent = edition;
    const data = await readTournamentEdition(key, edition);
    band.querySelector(".tournament-edition").textContent = data?.edition?.label || edition;
    if (key === "worldcup") { await fillWorldCupBand(band, edition, data?.edition?.label || edition); return; }
    summary.innerHTML = tournamentSummaryHtml(data, section.label, key);
  } catch {
    more.href = resultsUrl;
    summary.innerHTML = `<div class="league-unavailable" role="status"><p>${escapeHtml(section.label)} results could not be loaded.</p><a href="${escapeHtml(resultsUrl)}">Open full results ↗</a></div>`;
  }
}

// Puts the bands in the saved order: league bands are moved, tournament bands made when first shown,
// and sections left out are hidden (leagues) or removed (tournaments).
export function arrangeHomepage(dashboard, sections) {
  for (const key of sections) {
    let band = document.getElementById(bandId(key));
    if (!band && homepageSection(key)?.kind === "tournament") band = tournamentBand(key);
    if (!band) continue;
    if (homepageSection(key)?.kind === "league") band.hidden = false;
    dashboard.append(band);
  }
  for (const band of dashboard.querySelectorAll(":scope > [data-homepage-section]")) {
    if (sections.includes(band.dataset.homepageSection)) continue;
    if (band.classList.contains("tournament-preview")) band.remove();
    else band.hidden = true;
  }
}

const dashboard = globalThis.document?.querySelector(".league-dashboard");
if (dashboard) {
  // The inline script in index.html has already applied the saved order; this applies it again (to make
  // any tournament bands) and then the current one.
  arrangeHomepage(dashboard, readSavedHomepageSections() || ["ranked", "proleague", "superleague"]);
  loadHomepageSections().then(sections => arrangeHomepage(dashboard, sections));
}
