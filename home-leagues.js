import { normalizeSheetStandings, scoreLabel, proLeaguePlayerTeams } from "/home-leagues-data.mjs?v=7524437d6757";
import { escapeHtml, replaceBrokenAvatars } from "/ranked/table.mjs?v=33558aa9a016";
import { buildHeadToHeadByDivision, rankSeasonDivision, superLeagueLegendHtml, hasSuperLeaguePlayoffs } from "/superleague/standings.mjs?v=e9a9a1428dc6";
import { readSuperLeagueSeason } from "/superleague/published-results.mjs";
import { loadSuperLeaguePlayers, superLeaguePlayerHtml, superLeaguePlayerName } from "/superleague/player-identities.mjs";
import { parsePlayoffRows, playoffsLayoutHtml, positionPlayoffConnector } from "/superleague/playoffs.mjs";
import { loadProLeaguePlayers, proLeaguePlayer, proLeaguePlayerHtml } from "/proleague/player-identities.mjs";
import { readProLeagueRange } from "/proleague/published-results.mjs";
import { getProLeagueTeamStyle, proLeagueTeamLogoSrc } from "/proleague/team-presentation.mjs";
import { smallTeamLogoSrc } from "/proleague/small-logos.mjs?v=20a96f58c6d9";
import { SUPER_LEAGUE_SEASON, SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON, SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE } from "/config.js";
import { loadHomepageConfiguration } from "/homepage-configuration.mjs?v=5a5dad953a1b";

const superSeason = Number(SUPER_LEAGUE_SEASON.match(/\d+/)[0]);
const superUrl = `/superleague/index.html?season=${superSeason}&page=season`;
document.getElementById("superPreviewSeason").textContent = `Season ${superSeason}`;
document.querySelector("#super-league .league-more").href = superUrl;

replaceBrokenAvatars(document.querySelector(".league-dashboard"));

// index.html draws loading placeholders in each table's layout. Keep them, so "Try again" can show them again.
const placeholders = new Map(["proTeamPreview", "proPlayerPreview", "superLeaguePreview"]
  .map(id => [id, document.getElementById(id).innerHTML]));
function showPlaceholder(target) {
  if (target.getAttribute("aria-busy") === "true") return;
  target.innerHTML = placeholders.get(target.id) ?? "";
  target.setAttribute("aria-busy", "true");
}
function settle(target, html) {
  target.innerHTML = html;
  target.removeAttribute("aria-busy");
}

function unavailable(target, message, href, retry) {
  target.removeAttribute("aria-busy");
  target.innerHTML = `<div class="league-unavailable" role="status"><p>${escapeHtml(message)}</p><a href="${escapeHtml(href)}">Open full standings ↗</a>${retry ? ' · <button type="button" class="league-retry">Try again</button>' : ""}</div>`;
  target.querySelector("button")?.addEventListener("click", retry);
}

async function loadProLeague() {
  const season = SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON;
  const stage = SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE;
  const sheet = season < 6 ? `Season ${season}` : `Season ${season}, Stage ${stage}`;
  document.getElementById("proLeaguePreviewSeason").textContent = `Season ${season}${season >= 6 ? `, Stage ${stage}` : ""}`;
  // Published Pro League results, laid out in the standings tables the Pro League page uses.
  const readRange = range => readProLeagueRange(`'${sheet}'!${range}`);
  const playerTeams = readRange("A3:D63").then(proLeaguePlayerTeams).catch(() => new Map());
  const renderStandings = async (id, range, limit, teams) => {
    const target = document.getElementById(id);
    showPlaceholder(target);
    try {
      const rows = normalizeSheetStandings(await readRange(range)).slice(0, limit);
      if (!rows.length) { unavailable(target, "Standings are not available yet.", "/proleague/index.html"); return; }
      const associations = teams ? null : await playerTeams;
      // Players show their Discord server avatar and name; only the logo square keeps the team's colours.
      const players = teams ? null : await loadProLeaguePlayers(rows.map(row => row.name));
      settle(target, `<div class="pro-preview-columns" aria-hidden="true"><span>Rank</span><span>${teams ? "Team" : "Player"}</span><span>Score</span></div><ol class="pro-preview-list" aria-label="${teams ? "Team" : "Individual"} rankings">${rows.map(row => {
        const team = teams ? row.name : associations.get(row.name.toUpperCase());
        const style = getProLeagueTeamStyle(team);
        const logo = team ? smallTeamLogoSrc(proLeagueTeamLogoSrc(team)) : "";
        const href = `/proleague/index.html?season=${season}&stage=${stage}&page=${teams ? "teams" : "individual"}`;
        const rank = `<span class="pro-preview-rank ${!teams && row.rank <= 10 ? "is-top-ten" : ""}" data-rank="${row.rank}">${row.rank}</span>`;
        const score = `<span class="pro-preview-score">${escapeHtml(scoreLabel(row.score))}</span>`;
        if (!teams) {
          const slot = `<span class="pro-preview-logo-slot"${style ? ` style="background:${style.bg}"` : ""}>${logo ? `<img class="pro-preview-logo" src="${escapeHtml(logo)}" alt="" width="40" height="40" loading="lazy">` : ""}</span>`;
          return `<li class="pro-preview-row">${rank}<a class="pro-preview-name is-player" href="${href}" title="${escapeHtml(proLeaguePlayer(row.name, players).name)}">${slot}${proLeaguePlayerHtml(row.name, players)}</a>${score}</li>`;
        }
        return `<li class="pro-preview-row">${rank}<a class="pro-preview-name" href="${href}" title="${escapeHtml(row.name)}" ${style ? `style="background:${style.bg};color:${style.fg}"` : ""}>${logo ? `<img class="pro-preview-logo" src="${escapeHtml(logo)}" alt="" width="40" height="40" loading="lazy">` : ""}<span class="league-player-name">${escapeHtml(row.name)}</span></a>${score}</li>`;
      }).join("")}</ol>`);
    } catch { unavailable(target, "Shotgun Pro League standings could not be loaded.", "/proleague/index.html", loadProLeague); }
  };
  await Promise.all([renderStandings("proTeamPreview", "U4:X15", 12, true), renderStandings("proPlayerPreview", "AE4:AH101", 10, false)]);
}

async function loadSuperLeague() {
  const grid = document.getElementById("superLeaguePreview");
  showPlaceholder(grid);
  try {
    // The same published results and ranking as the Super League page's standings.
    const [data, configuration] = await Promise.all([readSuperLeagueSeason(superSeason), loadHomepageConfiguration()]);
    // The homepage layout chooses whether the playoffs show beneath the standings here; the Super League
    // page always shows them.
    const playoffs = configuration.superLeaguePlayoffsVisible ? data.playoffs : [];
    // Mapped players show their Discord server name and avatar in place of their league alias.
    const players = await loadSuperLeaguePlayers(data.identities, data.playerNames);
    const h2h = buildHeadToHeadByDivision(data.schedule);
    const legend = document.getElementById("superLeagueLegend");
    legend.innerHTML = superLeagueLegendHtml({ showD1Playoff: !hasSuperLeaguePlayoffs(playoffs) });
    legend.hidden = false;
    settle(grid, data.divisions.map((values, index) => {
      const division = `Division ${index + 1}`;
      const rows = rankSeasonDivision(values, division, h2h, superSeason);
      return `<div class="league-panel super-preview-card division-${index + 1}"><h3 class="super-preview-title">${division}</h3><table class="super-table" aria-label="Super League Season ${superSeason} ${division}"><thead><tr><th class="super-rank" scope="col">Rank</th><th class="super-player" scope="col">Player</th><th class="super-matches" scope="col">W-L</th><th class="super-rounds" scope="col">Rounds</th><th class="super-diff" scope="col">Diff.</th></tr></thead><tbody>${rows.map(row => `<tr class="${row.withdrawn ? "is-withdrawn" : row.highlightClass}"><td class="super-rank"><span class="zone-badge">${escapeHtml(row.rank)}</span></td><td class="super-player"><a class="super-player-link" href="${superUrl}" title="${escapeHtml(superLeaguePlayerName(row.player, players))}">${superLeaguePlayerHtml(row.player, players)}</a></td><td class="super-matches">${escapeHtml(row.matches)}</td><td class="super-rounds">${escapeHtml(row.games)}</td><td class="super-diff">${escapeHtml(row.diffText)}</td></tr>`).join("") || '<tr><td colspan="5">No standings yet.</td></tr>'}</tbody></table></div>`;
    }).join(""));
    renderSuperLeaguePlayoffs(playoffs, players);
  } catch { unavailable(grid, "Super League standings could not be loaded.", superUrl, loadSuperLeague); }
}

// The playoffs under the standings, as the Super League page lays them out; each name links to that page.
function renderSuperLeaguePlayoffs(rows, players) {
  const target = document.getElementById("superLeaguePlayoffs");
  const playerLabel = name => `<a class="super-player-link" href="${superUrl}" title="${escapeHtml(superLeaguePlayerName(name, players))}">${superLeaguePlayerHtml(name, players)}</a>`;
  target.innerHTML = playoffsLayoutHtml(parsePlayoffRows(rows), playerLabel);
  target.hidden = !target.innerHTML;
  if (target.hidden) return;
  replaceBrokenAvatars(target);
  requestAnimationFrame(positionSuperLeaguePlayoffs);
}
const positionSuperLeaguePlayoffs = () => positionPlayoffConnector(document.querySelector("#superLeaguePlayoffs .playoff-bracket-row"));
window.addEventListener("resize", positionSuperLeaguePlayoffs);

void loadProLeague();
void loadSuperLeague();
