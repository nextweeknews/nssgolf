import { DEFAULT_SEASON_CONFIGURATION, normalizeSeasonConfiguration } from "./season-configuration-core.mjs";

import { SEASON_CONFIGURATION_URL, SEASON_CONFIGURATION_KEY } from "./supabase-public-config.mjs";

const CONFIG_PROMISE_KEY = Symbol.for("nssgolf.seasonConfiguration");

async function loadSeasonConfiguration(){
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 2500);
  try{
    const response = await fetch(
      `${SEASON_CONFIGURATION_URL}/rest/v1/season_configuration?id=eq.current&select=ranked_league_season,shotgun_pro_league_season,shotgun_pro_league_stage,super_league_season`,
      {
        headers:{ apikey:SEASON_CONFIGURATION_KEY },
        cache:"no-store",
        signal:controller.signal,
      },
    );
    if(!response.ok) throw new Error(`Season configuration request failed (${response.status}).`);
    const [row] = await response.json();
    return normalizeSeasonConfiguration(row);
  }catch(error){
    console.warn("Unable to load season configuration; using bundled defaults.", error);
    return DEFAULT_SEASON_CONFIGURATION;
  }finally{
    globalThis.clearTimeout(timeout);
  }
}

const configuration = await (globalThis[CONFIG_PROMISE_KEY] ||= loadSeasonConfiguration());

export const CURRENT_RANKED_LEAGUE_SEASON = `Season_${configuration.rankedLeagueSeason}`;
export const TEAMUP_API_BASE_URL = "https://api.teamupgg.com";
export const RANKED_LEAGUE_TEAMUP_CLIENT_ID = "DISCORD|1069003073311211601";
export const RANKED_LEAGUE_TEAMUP_URL = "https://teamupgg.com/leaderboard/DISCORD%7C1069003073311211601";

export const SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON = configuration.shotgunProLeagueSeason;
export const SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE = configuration.shotgunProLeagueStage;
export const SHOTGUN_PRO_LEAGUE_MAX_SEASON_TO_CHECK = configuration.shotgunProLeagueSeason;

export const SUPER_LEAGUE_SEASON = `Season ${configuration.superLeagueSeason}`;
