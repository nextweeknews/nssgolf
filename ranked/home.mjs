import { CURRENT_RANKED_LEAGUE_SEASON, NSSR_RANKED_LEAGUE_SEASON } from "../config.js";
import { rankedSeasonInfo } from "../home-leagues-data.mjs?v=7524437d6757";
import { liveStandings, rankedLeague } from "./data.mjs?v=b1a07f7415ea";
import { podium, standingsTable } from "./table.mjs?v=c8e3e06aee57";
import { applyServerAvatars, refreshAvatarImages, serverAvatars } from "./avatars.mjs?v=59d32a52f0ac";

const leagues = [rankedLeague("resort", NSSR_RANKED_LEAGUE_SEASON), rankedLeague("nss", rankedSeasonInfo(CURRENT_RANKED_LEAGUE_SEASON).season)];

async function showPreview(league) {
  const panel = document.querySelector(`[data-preview="${league.game}"]`);
  const body = panel.querySelector(".ranking-preview-body");
  panel.querySelector(".ranking-season").textContent = "Season " + league.season;
  try {
    const players = await liveStandings(league, 25);
    body.innerHTML = players.length ? podium(players.slice(0, 3), league) + standingsTable(players.slice(3), league) : "<p>No ranked players yet this season.</p>";
    // The league server's avatars replace Team Up's general avatars once looked up.
    applyServerAvatars(players, await serverAvatars(league, players.map(player => player.id)));
    refreshAvatarImages(body, new Map(players.map(player => [player.id, player])));
  } catch {
    body.innerHTML = '<p class="league-unavailable">Standings could not be loaded. <button type="button" class="league-retry">Try again</button></p>';
    body.querySelector("button").addEventListener("click", () => showPreview(league));
  }
}

document.querySelector("#ranked-league .teamup-credit").href = leagues[1].url;
for (const league of leagues) void showPreview(league);
