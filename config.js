import { loadSeasonConfiguration } from "./season-configuration-loader.mjs";

// Resolves at once from the visitor's saved copy; only a first or day-old visit waits for the network.
const configuration = await loadSeasonConfiguration();

export const CURRENT_RANKED_LEAGUE_SEASON = `Season_${configuration.rankedLeagueSeason}`;
export const NSSR_RANKED_LEAGUE_SEASON = configuration.nssrRankedLeagueSeason;
export const TEAMUP_API_BASE_URL = "https://api.teamupgg.com";
export const RANKED_LEAGUE_TEAMUP_CLIENT_ID = "DISCORD|1069003073311211601";
export const RANKED_LEAGUE_TEAMUP_URL = "https://teamupgg.com/leaderboard/DISCORD%7C1069003073311211601";

export const SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON = configuration.shotgunProLeagueSeason;
export const SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE = configuration.shotgunProLeagueStage;
export const SHOTGUN_PRO_LEAGUE_MAX_SEASON_TO_CHECK = configuration.shotgunProLeagueSeason;

export const SUPER_LEAGUE_SEASON = `Season ${configuration.superLeagueSeason}`;
