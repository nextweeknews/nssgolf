import { normalizeSheetStandings, scoreLabel, proLeaguePlayerTeams } from "/home-leagues-data.mjs?v=7524437d6757";
import { escapeHtml, replaceBrokenAvatars } from "/ranked/table.mjs?v=c8e3e06aee57";
import { buildHeadToHeadByDivision, rankSeasonDivision, superLeagueLegendHtml, hasSuperLeaguePlayoffs } from "/superleague/standings.mjs?v=df92d09049c5";
import { readSuperLeagueSeason } from "/superleague/published-results.mjs";
import { readProLeagueRange } from "/proleague/published-results.mjs";
import { getProLeagueTeamStyle, proLeagueTeamLogoSrc } from "/proleague/team-presentation.mjs";
import { SUPER_LEAGUE_SEASON, SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON, SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE } from "/config.js";

const superSeason = Number(SUPER_LEAGUE_SEASON.match(/\d+/)[0]);
const superUrl = `/superleague/index.html?season=${superSeason}&page=season`;
document.getElementById("superPreviewSeason").textContent = `Season ${superSeason}`;
document.querySelector("#super-league .league-more").href = superUrl;

replaceBrokenAvatars(document.querySelector(".league-dashboard"));

function unavailable(target, message, href, retry) {
  target.innerHTML = `<div class="league-unavailable" role="status"><p>${escapeHtml(message)}</p><a href="${escapeHtml(href)}">Open full standings ↗</a>${retry ? ' · <button type="button" class="league-retry">Try again</button>' : ""}</div>`;
  target.querySelector("button")?.addEventListener("click", retry);
}

async function loadProLeague() {
  const season = SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON;
  const stage = SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE;
  const sheet = season < 6 ? `Season ${season}` : `Season ${season}, Stage ${stage}`;
  document.getElementById("proLeaguePreviewSeason").textContent = `Season ${season}${season >= 6 ? ` · Stage ${stage}` : ""}`;
  // Published Pro League results, laid out in the standings tables the Pro League page uses.
  const readRange = range => readProLeagueRange(`'${sheet}'!${range}`);
  const playerTeams = readRange("A3:D63").then(proLeaguePlayerTeams).catch(() => new Map());
  const renderStandings = async (id, range, limit, teams) => {
    const target = document.getElementById(id);
    try {
      const rows = normalizeSheetStandings(await readRange(range)).slice(0, limit);
      if (!rows.length) { unavailable(target, "Standings are not available yet.", "/proleague/index.html"); return; }
      const associations = teams ? null : await playerTeams;
      target.innerHTML = `<div class="pro-preview-columns" aria-hidden="true"><span>Rank</span><span>${teams ? "Team" : "Player"}</span><span>Score</span></div><ol class="pro-preview-list" aria-label="${teams ? "Team" : "Individual"} rankings">${rows.map(row => {
        const team = teams ? row.name : associations.get(row.name.toUpperCase());
        const style = getProLeagueTeamStyle(team);
        const logo = team ? proLeagueTeamLogoSrc(team) : "";
        return `<li class="pro-preview-row"><span class="pro-preview-rank ${!teams && row.rank <= 10 ? "is-top-ten" : ""}" data-rank="${row.rank}">${row.rank}</span><a class="pro-preview-name" href="/proleague/index.html?season=${season}&stage=${stage}" title="${escapeHtml(row.name)}" ${style ? `style="background:${style.bg};color:${style.fg}"` : ""}>${logo ? `<img class="pro-preview-logo" src="${escapeHtml(logo)}" alt="" width="40" height="40" loading="lazy">` : ""}<span class="league-player-name">${escapeHtml(row.name)}</span></a><span class="pro-preview-score">${escapeHtml(scoreLabel(row.score))}</span></li>`;
      }).join("")}</ol>`;
    } catch { unavailable(target, "Shotgun Pro League standings could not be loaded.", "/proleague/index.html", loadProLeague); }
  };
  await Promise.all([renderStandings("proTeamPreview", "U4:X15", 12, true), renderStandings("proPlayerPreview", "AE4:AH101", 10, false)]);
}

async function loadSuperLeague() {
  const grid = document.getElementById("superLeaguePreview");
  try {
    // The same published results and ranking as the Super League page's standings.
    const data = await readSuperLeagueSeason(superSeason);
    const h2h = buildHeadToHeadByDivision(data.schedule);
    const legend = document.getElementById("superLeagueLegend");
    legend.innerHTML = superLeagueLegendHtml({ showD1Playoff: !hasSuperLeaguePlayoffs(data.playoffs) });
    legend.hidden = false;
    grid.innerHTML = data.divisions.map((values, index) => {
      const division = `Division ${index + 1}`;
      const rows = rankSeasonDivision(values, division, h2h, superSeason);
      return `<div class="league-panel super-preview-card division-${index + 1}"><h3 class="super-preview-title">${division}</h3><table class="super-table" aria-label="Super League Season ${superSeason} ${division}"><thead><tr><th class="super-rank" scope="col">Rank</th><th class="super-player" scope="col">Player</th><th class="super-matches" scope="col">W-L</th><th class="super-rounds" scope="col">Rounds</th><th class="super-diff" scope="col">Diff.</th></tr></thead><tbody>${rows.map(row => `<tr class="${row.withdrawn ? "is-withdrawn" : row.highlightClass}"><td class="super-rank"><span class="zone-badge">${escapeHtml(row.rank)}</span></td><td class="super-player"><a href="${superUrl}" title="${escapeHtml(row.player)}">${escapeHtml(row.player)}</a></td><td class="super-matches">${escapeHtml(row.matches)}</td><td class="super-rounds">${escapeHtml(row.games)}</td><td class="super-diff">${escapeHtml(row.diffText)}</td></tr>`).join("") || '<tr><td colspan="5">No standings yet.</td></tr>'}</tbody></table></div>`;
    }).join("");
  } catch { unavailable(grid, "Super League standings could not be loaded.", superUrl, loadSuperLeague); }
}

void loadProLeague();
void loadSuperLeague();
