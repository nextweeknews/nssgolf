import { createBrowserSupabaseClient, createPublicReadSupabaseClient } from "/auth/supabase-auth.js";
import { groupNssrPersonalBests, loadNssrPersonalBests } from "/nssr-personal-bests.mjs";
import { liveStandings, rankedLeague, RESORT_SEASON } from "/ranked/data.mjs?v=b1a07f7415ea";
import { setAdminVisibility } from "/admin/admin-visibility.mjs?v=20260818-audited-hide";
import {
  CURRENT_RANKED_LEAGUE_SEASON,
  RANKED_LEAGUE_TEAMUP_CLIENT_ID,
  RANKED_LEAGUE_TEAMUP_URL,
  SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON,
  SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE,
  SUPER_LEAGUE_SEASON,
  TEAMUP_API_BASE_URL,
} from "/config.js?v=20260818-season-configuration";
import {
  ADMIN_ROLE_ID,
  countryFlagCodeFor,
  countryNameFor,
  GLOBAL_RANK_FIELD_KEYS,
  GLOBAL_RANK_FIELD_LABELS,
  isReservedPlayerUrlSlug,
  normalizePlayerUrlSlug,
  playerUrlPathForSlug,
  timeZoneOffsetLabel,
} from "/settings-data.js?v=20260609-flags3";
import {
  buildBracketContext as buildLightningCupBracketContext,
  buildMatchPageUrl as buildLightningCupMatchPageUrl,
  buildResolvedMatchMap as buildLightningCupResolvedMatchMap,
  formatRoundLabel as formatLightningCupRoundLabel,
} from "/lightningcup/match-feature.js";
import {
  WORLD_CUP_YEARS,
  findWorldCupTeamNamesForDiscordId,
  getWorldCupMatchOutcome,
  worldCupMatchesForTeam,
  worldCupFlagForTeam,
  worldCupTeamLabel,
} from "/worldcup-data.js?v=20260818-no-store";
// Every tournament and league result below comes from the published Supabase
// results, through the same adapters the public pages use.
import { readTournamentEdition } from "/tournament-results.mjs";
import { readProLeagueRange } from "/proleague/published-results.mjs";
import { readSuperLeagueSeason } from "/superleague/published-results.mjs";
import { buildHeadToHeadByDivision, rankSeasonDivision } from "/superleague/standings.mjs?v=df92d09049c5";
import { readNoptationalRows } from "/noptational-results.mjs";
import { readLightningCup } from "/lightningcup/published-results.mjs";
import { worldOpenResults } from "/worldopen/published-results.mjs";
import { readPublishedWorldCup } from "/published-worldcup.mjs";
import { archivedRankedSeasons } from "/ranked/archived-rankings.mjs";

const RECORD_GROUPS = [
  {
    title: "18-hole",
    roleIds: [
      "1466897504334516257",
      "1279498515776540796",
      "1279498415444856864",
      "1279498113886982225",
      "1279497781454569563",
      "1279497671815725137",
      "1279496346960789597",
    ],
  },
  {
    title: "9-hole",
    roleIds: [
      "1279496097328398438",
      "1279495906089111573",
      "1279495694578614455",
      "1279495547727909005",
    ],
  },
  {
    title: "Global",
    roleIds: [
      "1247012004028354620",
      "1095534496570425354",
      "1077315124613890139",
      "1279487297246462064",
    ],
  },
];

const TRACKED_ROLE_IDS = RECORD_GROUPS.flatMap(group => group.roleIds);
const VERIFIED_ROLE_ID = "1463770823277154569";
const PLAYER_PROFILE_ROLE_IDS = [...new Set([...TRACKED_ROLE_IDS, VERIFIED_ROLE_ID])];
const supabase = createBrowserSupabaseClient();
let profileData = supabase;
const rootEl = document.getElementById("player-root");
const statusEl = document.getElementById("player-status");
const RANKED_LEAGUE_RANKINGS_PAGE_LIMIT = 500;
const SUPERLEAGUE_SHEET_NAME = SUPER_LEAGUE_SEASON;
const NOPTATIONAL_EDITION = "2026";
// Ranked Seasons 1-6 are archived snapshots; later seasons are read from the ranked table.
const ARCHIVED_RANKED_LEAGUE_LAST_SEASON = 6;
const LIGHTNING_CUP_EDITION = "2026";
const WORLD_OPEN_EDITION = "2026";
const PROLEAGUE_MANUAL_INITIAL_PERIOD = {
  enabled: true,
  season: SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON,
  stage: SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE,
};
const PROLEAGUE_PLAYER_STANDINGS_A1 = "AE4:AH101";
const PROLEAGUE_LOOKUP_RANGE_A1 = "A3:S250";
const PROLEAGUE_CH_ROSTER = "B3:H23";
const PROLEAGUE_CH_SEMIS_BLOCK = "O3:P9";
const PROLEAGUE_CH_FINALS_TOP = "R4:S4";
const PROLEAGUE_CH_FINALS_BOTTOM = "R8:S8";
const PROLEAGUE_CH_CHAMPION_CELL = "U6:U6";
const SUPERLEAGUE_DIVISION_TITLES = ["Division 1", "Division 2", "Division 3"];
const SUPERLEAGUE_SEASON_LAYOUTS = {
  7: {
    regularSeasonWeeks: 9,
  },
  default: {
    regularSeasonWeeks: 7,
  },
};
const PROLEAGUE_LEGACY_SEASON_CONFIG = {
  5: { sheet: "Season 5", rosters: "A3:S63", teamRank: "U4:X15" },
  4: { sheet: "Season 4", rosters: "A3:S53", teamRank: "U4:X13" },
  3: { sheet: "Season 3", rosters: "A3:S48", teamRank: "U4:X12" },
  2: { sheet: "Season 2", rosters: "A3:S43", teamRank: "U4:X11" },
  1: { sheet: "Season 1", rosters: "A3:S38", teamRank: "U4:X10" },
};
const PROLEAGUE_STAGED_FORMAT = { rosters: "A3:S63", teamRank: "U4:X15" };
const PROLEAGUE_TEAM_STYLES = {
  "ANIMALS": { bg: "#2b2020", fg: "#ffffff" },
  "TERRIFIC TIGERS": { bg: "#fe6d01", fg: "#000000" },
  "BREAKERS": { bg: "#f1c232", fg: "#1c4487" },
  "DAGGERS": { bg: "#ea9999", fg: "#1d2244" },
  "SNIPERS": { bg: "#275318", fg: "#ffe6cd" },
  "MCSTROKERS": { bg: "#4d94d8", fg: "#ffffff" },
  "INFERNIX": { bg: "#f6b26b", fg: "#000000" },
  "INFERNIX*": { bg: "#f6b26b", fg: "#000000" },
  "DOUBLE-EAGLES": { bg: "#1c4487", fg: "#ffffff" },
  "PHANTOM TROUPE": { bg: "#674ea7", fg: "#ffffff" },
  "ASTERISM": { bg: "#ba2636", fg: "#ffffff" },
  "CARROTS": { bg: "#ff9966", fg: "#000000" },
  "SPOCCO COWS": { bg: "#78206e", fg: "#ffffff" },
  "BURGERS": { bg: "#7e5444", fg: "#ffffff" },
  "TREEMEISTERS": { bg: "#2d6316", fg: "#ffffff" },
  "FLAG SMOKERS": { bg: "#03384B", fg: "#ffffff" },
  "REVERIE": { bg: "#d9d2e9", fg: "#00367a" },
  "DELIRIUM": { bg: "#86c7f5", fg: "#052741" },
};
const NOPTATIONAL_COURSES = [
  { key: "classic", name: "Classic", minimum: -12, columns: [1, 2] },
  { key: "resort", name: "Resort", minimum: -10, columns: [3, 4] },
  { key: "specials", name: "Specials", minimum: -3, columns: [5, 6, 7] },
  { key: "eighteen", name: "18 Holes", minimum: -22, columns: [8, 9] },
];
const NOPTATIONAL_SCORE_COLUMNS = [
  { course: "classic", title: "Classic R1", column: 1 },
  { course: "classic", title: "Classic R2", column: 2 },
  { course: "resort", title: "Resort R1", column: 3 },
  { course: "resort", title: "Resort R2", column: 4 },
  { course: "specials", title: "Specials R1", column: 5 },
  { course: "specials", title: "Specials R2", column: 6 },
  { course: "specials", title: "Specials R3", column: 7 },
  { course: "eighteen", title: "18 Holes R1", column: 8 },
  { course: "eighteen", title: "18 Holes R2", column: 9 },
];
const LIGHTNING_CUP_ROUND_ORDER = ["R64", "R32", "R16", "R8", "R4", "Final", "final"];
const LIGHTNING_CUP_REGION_NAME_BY_ID = {
  1: "Wii Plaza",
  2: "Wedge Island",
  3: "Spocco Square",
  4: "Wuhu Island",
};
const LIGHTNING_CUP_REGION_ACCENT_RGB_BY_NAME = {
  "Wii Plaza": "250,204,21",
  "Spocco Square": "249,115,22",
  "Wedge Island": "125,211,252",
  "Wuhu Island": "168,85,247",
};
const LIGHTNING_CUP_REGION_QUERY_VALUE_BY_NAME = {
  "Wii Plaza": "wii-plaza",
  "Wuhu Island": "wuhu-island",
  "Wedge Island": "wedge-island",
  "Spocco Square": "spocco-square",
};
const WORLD_OPEN_ROUNDS = [
  { key: "r1", title: "First Round" },
  { key: "r2", title: "Second Round" },
  { key: "r3", title: "Round of 32" },
  { key: "r4", title: "Round of 16" },
  { key: "r5", title: "Quarterfinals" },
  { key: "r6", title: "Semi-finals" },
  { key: "r7", title: "Finals" },
];
const proLeaguePeriodCache = new Map();
const proLeagueChampCache = new Map();
let superLeagueSeasonPromise = null;
let superLeagueDiscordIdMapPromise = null;
let worldOpenResultsPromise = null;
const worldCupDataPromises = new Map();
const discordMemberCache = new Map();
let proLeagueCurrentSeason = SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON;
let proLeagueCurrentStage = SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE;
let proLeagueAvailableSeasons = [1, 2, 3, 4, 5];
let proLeagueStageDataBySeason = new Map();
let activePlayerDiscordId = "";

function cleanRoleName(name){
  const clean = String(name || "")
    .replace(/^[^A-Za-z0-9\-−–—]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean || "Record title unavailable";
}

function getDiscordIdFromLocation(){
  const pathSegment = String(window.location.pathname || "")
    .split("/")
    .filter(Boolean)[0] || "";
  if(/^\d+$/.test(pathSegment)) return pathSegment;

  const queryId = new URLSearchParams(window.location.search).get("id") || "";
  if(/^\d+$/.test(queryId)) return queryId;

  if(activePlayerDiscordId) return activePlayerDiscordId;

  return "";
}

function setActivePlayerDiscordId(discordId){
  activePlayerDiscordId = normalizeDiscordPlayerId(discordId);
  if(rootEl){
    rootEl.dataset.playerDiscordId = activePlayerDiscordId;
  }
  if(document.body){
    document.body.dataset.playerDiscordId = activePlayerDiscordId;
  }
}

function getSlugFromLocation(){
  const pathSegment = String(window.location.pathname || "")
    .split("/")
    .filter(Boolean)[0] || "";
  if(!pathSegment || pathSegment.includes(".")) return "";
  if(/^\d+$/.test(pathSegment)) return "";

  const slug = normalizePlayerUrlSlug(pathSegment);
  if(!slug || slug !== pathSegment.toLowerCase()) return "";
  if(isReservedPlayerUrlSlug(slug)) return "";
  return slug;
}

async function loadApprovedCustomUrlByDiscordId(discordId){
  const cleanDiscordId = normalizeDiscordPlayerId(discordId);
  if(!cleanDiscordId) return null;

  try{
    const { data, error } = await profileData
      .from("player_custom_urls")
      .select("slug,discord_user_id,status")
      .eq("discord_user_id", cleanDiscordId)
      .eq("status", "approved")
      .maybeSingle();
    if(error) return null;
    return data ? { ...data, discord_user_id: cleanDiscordId } : null;
  }catch{
    return null;
  }
}

async function loadApprovedCustomUrlBySlug(slug){
  const cleanSlug = normalizePlayerUrlSlug(slug);
  if(!cleanSlug) return null;

  try{
    const { data, error } = await profileData
      .from("player_custom_urls")
      .select("slug,discord_user_id,status")
      .eq("slug", cleanSlug)
      .eq("status", "approved")
      .maybeSingle();
    if(error) return null;
    return data || null;
  }catch{
    return null;
  }
}

async function profileReadClient(){
  if(globalThis.NSSGOLF_SUPABASE_CONFIG?.publicReads !== "production") return supabase;
  // Synthetic profiles stay local even when the preview displays live standings.
  const slug = getSlugFromLocation();
  const id = getDiscordIdFromLocation();
  if(!slug && !id) return supabase;
  const query = slug
    ? supabase.from("player_custom_urls").select("discord_user_id").eq("slug", slug).eq("status", "approved")
    : supabase.from("discord_guild_members").select("discord_user_id").eq("discord_user_id", id);
  const { data } = await query.limit(1);
  if(data?.length) return supabase;
  if(id && !slug){
    const { data: nssrRows } = await supabase.from("nssr_qualified_personal_bests")
      .select("discord_user_id").eq("discord_user_id", id).limit(1);
    if(nssrRows?.length) return supabase;
  }
  return createPublicReadSupabaseClient();
}

async function resolvePlayerRoute(){
  const slug = getSlugFromLocation();
  if(slug){
    const claim = await loadApprovedCustomUrlBySlug(slug);
    return {
      discordId: normalizeDiscordPlayerId(claim?.discord_user_id),
      slug,
      shouldRedirect: false,
    };
  }

  const discordId = getDiscordIdFromLocation();
  if(!discordId) return { discordId: "", slug: "", shouldRedirect: false };

  const claim = await loadApprovedCustomUrlByDiscordId(discordId);
  const path = playerUrlPathForSlug(claim?.slug);
  const isQueryPlayerPage = /\/player\.html$/i.test(String(window.location.pathname || ""));
  if(path && isQueryPlayerPage){
    window.location.replace(path);
    return { discordId: "", slug: claim.slug, shouldRedirect: true };
  }

  return { discordId, slug: claim?.slug || "", shouldRedirect: false };
}

function normalizeDiscordPlayerId(value){
  return String(value || "").trim().replace(/[^\d]/g, "");
}

function getDiscordIdentity(user){
  const identities = Array.isArray(user?.identities) ? user.identities : [];
  return identities.find((identity) => normalizeSettingText(identity?.provider).toLowerCase() === "discord") || null;
}

function getDiscordIdFromUser(user){
  const identity = getDiscordIdentity(user);
  return normalizeDiscordPlayerId(
    identity?.provider_id ||
    identity?.identity_data?.provider_id ||
    identity?.identity_data?.sub ||
    identity?.identity_data?.id ||
    user?.user_metadata?.provider_id ||
    user?.user_metadata?.sub
  );
}

async function loadPlayerProfileViewerContext(viewedDiscordId){
  const cleanViewedDiscordId = normalizeDiscordPlayerId(viewedDiscordId);
  const emptyContext = { isAdmin: false, isOwner: false };
  if(profileData !== supabase) return emptyContext;
  try{
    const { data: sessionData } = await supabase.auth.getSession();
    if(!sessionData?.session?.user) return emptyContext;

    let user = sessionData.session.user;
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if(!userError && userData?.user?.id === user.id) user = userData.user;

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("username,discord_user_id")
      .eq("user_id", user.id)
      .maybeSingle();
    if(profileError) return emptyContext;

    const discordId = normalizeDiscordPlayerId(profile?.discord_user_id) || getDiscordIdFromUser(user);
    if(!discordId) return emptyContext;
    const isOwner = !!cleanViewedDiscordId && discordId === cleanViewedDiscordId;

    const { data: role, error: roleError } = await supabase
      .from("discord_member_roles")
      .select("role_id")
      .eq("discord_user_id", discordId)
      .eq("role_id", ADMIN_ROLE_ID)
      .maybeSingle();
    const username = normalizeSettingText(profile?.username) || getMetadataName(user) || discordId;
    if(roleError || !role) return { isAdmin: false, isOwner, userId: user.id, username };
    return { isAdmin: true, isOwner, userId: user.id, username };
  }catch{
    return emptyContext;
  }
}

function parseCurrentRankedLeagueSeasonNumber(){
  const match = String(CURRENT_RANKED_LEAGUE_SEASON || "").trim().match(/^Season_(\d+)$/);
  if(!match) return null;
  const season = Number(match[1]);
  return Number.isInteger(season) && season > 0 ? season : null;
}

function currentRankedLeagueLeaderboardName(){
  const season = parseCurrentRankedLeagueSeasonNumber();
  return season ? rankedLeague("nss", season).leaderboard : "";
}

function rankedSeasonLabel(season){
  const number = Number(season);
  return Number.isInteger(number) && number > 0 ? String(number) : "";
}

function avatarUrlFor(member){
  return member?.server_avatar_url || member?.avatar_url || "/logos/golf.png";
}

function displayNameFor(member){
  return member?.display_name || member?.username || member?.discord_user_id || "Player";
}

function normalizeSettingText(value){
  return String(value || "").trim();
}

function hasAnyPlayerSetting(settings){
  return !!settings && [
    settings.country_1,
    settings.country_2,
    settings.time_zone,
    settings.current_global_rank,
    settings.max_global_rank_no_cs,
    settings.max_global_rank_cs,
  ].some(normalizeSettingText);
}

function renderFlagIcon(flagCode){
  const cleanCode = String(flagCode || "").trim().toLowerCase();
  if(!/^[a-z0-9-]+$/.test(cleanCode)) return "";
  return `<img class="wc-flag-icon" src="/assets/flag-icons/4x3/${escapeHtml(cleanCode)}.svg" alt="" aria-hidden="true" decoding="async" />`;
}

function renderCountrySettingLabel(code){
  const cleanCode = String(code || "").trim().toUpperCase();
  if(!cleanCode) return "";
  const flagCode = countryFlagCodeFor(cleanCode);
  const name = countryNameFor(cleanCode);
  return `
    <span class="player-settings-country wc-team-label">
      ${renderFlagIcon(flagCode)}
      <span class="wc-team-label-text">${escapeHtml(name)}</span>
    </span>
  `;
}

function playerSettingsLineHtml(settings){
  if(!hasAnyPlayerSetting(settings)) return "";
  const countries = [settings.country_1, settings.country_2]
    .map(renderCountrySettingLabel)
    .filter(Boolean)
    .join('<span class="player-settings-separator">/</span>');
  const timeZone = settings.time_zone ? timeZoneOffsetLabel(settings.time_zone) : "";
  const parts = [];
  if(countries) parts.push(countries);
  if(timeZone) parts.push(`<span class="player-settings-timezone">${escapeHtml(timeZone)}</span>`);
  return `<span class="player-settings-location">${parts.join('<span class="player-settings-separator">·</span>')}</span>`;
}

function moderationKey(discordId, rankKey){
  return `${normalizeDiscordPlayerId(discordId)}:${rankKey}`;
}

function isGlobalRankHidden(moderationSet, discordId, rankKey){
  return moderationSet?.has(moderationKey(discordId, rankKey));
}

const PLAYER_GLOBAL_RANK_LABELS = {
  current_global_rank: "Current",
  max_global_rank_no_cs: "Max (no CS)",
  max_global_rank_cs: "Max (CS)",
};

function getUnofficialRankItems(settings, moderationSet = new Set(), viewerContext = { isAdmin: false, isOwner: false }){
  if(!settings) return [];
  return [
    { groupTitle: PLAYER_GLOBAL_RANK_LABELS.current_global_rank, key: "current_global_rank", value: settings.current_global_rank },
    { groupTitle: PLAYER_GLOBAL_RANK_LABELS.max_global_rank_no_cs, key: "max_global_rank_no_cs", value: settings.max_global_rank_no_cs },
    { groupTitle: PLAYER_GLOBAL_RANK_LABELS.max_global_rank_cs, key: "max_global_rank_cs", value: settings.max_global_rank_cs },
  ].map(item => ({
    ...item,
    hidden: isGlobalRankHidden(moderationSet, settings.discord_user_id, item.key),
  })).filter(item => normalizeSettingText(item.value) && (viewerContext?.isAdmin || viewerContext?.isOwner || !item.hidden));
}

async function loadPlayerSettings(discordId){
  const cleanDiscordId = normalizeDiscordPlayerId(discordId);
  if(!cleanDiscordId) return null;

  try{
    const { data, error } = await profileData
      .from("player_settings")
      .select("discord_user_id,country_1,country_2,time_zone,current_global_rank,max_global_rank_no_cs,max_global_rank_cs")
      .eq("discord_user_id", cleanDiscordId)
      .maybeSingle();

    if(error){
      console.warn("Unable to load player settings", error);
      return null;
    }

    return data ? { ...data, discord_user_id: normalizeDiscordPlayerId(data.discord_user_id) || cleanDiscordId } : null;
  }catch(error){
    console.warn("Unable to load player settings", error);
    return null;
  }
}

async function loadGlobalRankModerationForPlayer(discordId){
  const cleanDiscordId = normalizeDiscordPlayerId(discordId);
  if(!cleanDiscordId) return new Set();

  try{
    const { data, error } = await profileData
      .from("player_global_rank_moderation")
      .select("discord_user_id,rank_key")
      .eq("discord_user_id", cleanDiscordId);
    if(error) throw error;
    return new Set((data || [])
      .filter(row => GLOBAL_RANK_FIELD_KEYS.includes(row.rank_key))
      .map(row => moderationKey(row.discord_user_id, row.rank_key)));
  }catch(error){
    console.warn("Unable to load global rank moderation", error);
    return new Set();
  }
}

function formatLongDate(value){
  if(!value) return "";
  const date = new Date(value);
  if(Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function isRecordRole(name){
  return /record|\bWR\b/i.test(String(name || ""));
}

function normalizeUnderParValue(value){
  const matches = String(value || "").match(/[-−–—]\s*\d+/g);
  if(!matches?.length) return "";
  const score = matches[matches.length - 1];
  return `-${score.replace(/[-−–—\s]/g, "")}`;
}

function normalizePointValue(value){
  const source = String(value || "");
  const pointMatch = source.match(/(\d+)\s*(?:\+)?\s*(?:points?|pts?|game)/i);
  const fallbackMatch = source.match(/\d+/);
  const points = pointMatch?.[1] || fallbackMatch?.[0] || "";
  return points ? `${points}pts` : "";
}

function displayRecordValue(role){
  if(Number.isInteger(role.score)){
    return role.groupTitle === "Global" ? `${role.score}pts` : String(role.score);
  }
  if(role.groupTitle === "18-hole" || role.groupTitle === "9-hole"){
    return normalizeUnderParValue(role.name) || role.name;
  }

  if(role.groupTitle === "Global"){
    return normalizePointValue(role.name) || role.name;
  }

  return role.name;
}

function asFiniteNumber(value){
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function asWholeNumber(value){
  const number = asFiniteNumber(value);
  return number == null ? null : Math.max(0, Math.trunc(number));
}

function isRankedEntryLike(value){
  return !!value && typeof value === "object" && (
    value.player_id != null ||
    value.playerId != null ||
    value.discord_id != null ||
    value.discordId != null
  );
}

function parseRankedPayload(payload){
  if(typeof payload !== "string") return payload;
  try{
    return JSON.parse(payload);
  }catch{
    return null;
  }
}

function extractRankedEntriesFromPayload(payload){
  const parsedPayload = parseRankedPayload(payload);

  if(Array.isArray(parsedPayload)){
    if(parsedPayload.some(isRankedEntryLike)) return parsedPayload;
  }
  if(!parsedPayload || typeof parsedPayload !== "object"){
    return [];
  }

  const prioritized = [
    parsedPayload.entries,
    parsedPayload.leaderboard,
    parsedPayload.rankings,
    parsedPayload.rows,
    parsedPayload.players,
    parsedPayload.data,
  ];
  for(const candidate of prioritized){
    if(Array.isArray(candidate) && candidate.some(isRankedEntryLike)){
      return candidate;
    }
  }

  const queue = [parsedPayload];
  const visited = new Set();
  while(queue.length){
    const node = queue.shift();
    if(!node || typeof node !== "object") continue;
    if(visited.has(node)) continue;
    visited.add(node);

    if(Array.isArray(node)){
      if(node.some(isRankedEntryLike)) return node;
      node.forEach((child) => {
        if(child && typeof child === "object") queue.push(child);
      });
      continue;
    }

    Object.values(node).forEach((child) => {
      if(Array.isArray(child) || (child && typeof child === "object")){
        queue.push(child);
      }
    });
  }
  return [];
}

function normalizeRankedPlayerEntry(row, season){
  const matches = asWholeNumber(row?.matches) ?? 0;
  const placementWins = asWholeNumber(row?.count_placement_1) ?? 0;
  const rawWins = asWholeNumber(row?.wins);
  const wins = rawWins != null && rawWins !== 0 ? rawWins : placementWins;
  const rawWinRate = asFiniteNumber(row?.win_rate ?? row?.winRate);
  let winRate = rawWinRate != null && rawWinRate !== 0 ? rawWinRate : 0;

  if((rawWinRate == null || rawWinRate === 0) && placementWins > 0 && matches > 0){
    winRate = (placementWins / matches) * 100;
  }

  return {
    season,
    seasonLabel: rankedSeasonLabel(season),
    playerName: row?.display_name || "",
    rank: asWholeNumber(row?.rank),
    elo: asWholeNumber(row?.elo),
    wins,
    matches,
    winRate,
  };
}

function getRankedEntryForPlayer(payload, discordId, season){
  const normalizedDiscordId = normalizeDiscordPlayerId(discordId);
  if(!normalizedDiscordId) return null;

  const entries = extractRankedEntriesFromPayload(payload);
  const row = entries.find((entry) => {
    const playerId = normalizeDiscordPlayerId(
      entry?.player_id ?? entry?.playerId ?? entry?.discord_id ?? entry?.discordId
    );
    return playerId === normalizedDiscordId;
  });

  return row ? normalizeRankedPlayerEntry(row, season) : null;
}

function rankedLeagueRankingsUrl(leaderboardName, cursor = ""){
  const url = new URL(
    `/v1/client/${encodeURIComponent(RANKED_LEAGUE_TEAMUP_CLIENT_ID)}/rankings`,
    TEAMUP_API_BASE_URL
  );
  url.searchParams.set("leaderboard", leaderboardName);
  url.searchParams.set("include", "profiles");
  url.searchParams.set("format", "");
  url.searchParams.set("limit", String(RANKED_LEAGUE_RANKINGS_PAGE_LIMIT));
  if(cursor) url.searchParams.set("cursor", cursor);
  return url;
}

async function fetchCurrentRankedLeaguePayload(){
  const leaderboardName = currentRankedLeagueLeaderboardName();
  if(!leaderboardName) return { entries: [] };

  const entries = [];
  let cursor = "";
  const seenCursors = new Set();

  do{
    if(cursor){
      if(seenCursors.has(cursor)){
        throw new Error(`Ranked League ${leaderboardName} rankings returned a repeated cursor.`);
      }
      seenCursors.add(cursor);
    }

    const response = await fetch(rankedLeagueRankingsUrl(leaderboardName, cursor), {
      cache: "no-store",
    });

    if(!response.ok){
      throw new Error(`Ranked League rankings request failed (${response.status})`);
    }

    const payload = await response.json();
    entries.push(...extractRankedEntriesFromPayload(payload));
    cursor = String(payload?.cursor || "");
  }while(cursor);

  return { entries };
}

// The archived snapshots record rank and Elo only, so wins, matches and win rate stay blank.
function parseArchivedRankedLeagueRows(seasons, discordId){
  const normalizedDiscordId = normalizeDiscordPlayerId(discordId);
  if(!normalizedDiscordId) return [];

  return (Array.isArray(seasons) ? seasons : []).map(({ season, payload }) => {
    const seasonNumber = Number(season);
    if(!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > ARCHIVED_RANKED_LEAGUE_LAST_SEASON) return null;
    const entry = (payload?.entries || [])
      .find(row => normalizeDiscordPlayerId(row?.player_id) === normalizedDiscordId);
    if(!entry) return null;
    return {
      season: seasonNumber,
      seasonLabel: rankedSeasonLabel(seasonNumber),
      rank: asWholeNumber(entry.rank),
      elo: asWholeNumber(entry.elo),
      wins: null,
      matches: null,
      winRate: null,
      playerName: String(entry.display_name ?? "").trim(),
    };
  }).filter(Boolean);
}

async function loadArchivedRankedLeagueRows(discordId){
  return parseArchivedRankedLeagueRows(await archivedRankedSeasons(), discordId);
}

async function loadStandardArchivedRankedLeagueRows(discordId){
  const currentSeasonNumber = parseCurrentRankedLeagueSeasonNumber();
  if(!currentSeasonNumber || currentSeasonNumber <= 7) return [];

  const { data, error } = await profileData
    .from("ranked")
    .select("season,payload")
    .gte("season", 7)
    .lt("season", currentSeasonNumber)
    .order("season", { ascending: true });

  if(error) throw error;

  return (data || [])
    .map((row) => {
      const season = Number(row?.season);
      if(!Number.isInteger(season) || season < 1 || season >= currentSeasonNumber) return null;
      return getRankedEntryForPlayer(row?.payload, discordId, season);
    })
    .filter(Boolean);
}

async function loadCurrentRankedLeagueRow(discordId){
  const currentSeasonNumber = parseCurrentRankedLeagueSeasonNumber();
  if(!currentSeasonNumber) return null;

  const payload = await fetchCurrentRankedLeaguePayload();
  return getRankedEntryForPlayer(payload, discordId, currentSeasonNumber);
}

async function loadRankedLeagueRows(discordId){
  const [snapshotArchivedResult, standardArchivedResult, currentResult] = await Promise.allSettled([
    loadArchivedRankedLeagueRows(discordId),
    loadStandardArchivedRankedLeagueRows(discordId),
    loadCurrentRankedLeagueRow(discordId),
  ]);

  // Seasons 1-6 are optional: without them the table still lists every later season.
  if(snapshotArchivedResult.status === "rejected"){
    console.warn("Archived Ranked League seasons 1-6 are unavailable", snapshotArchivedResult.reason);
  }
  if(standardArchivedResult.status === "rejected"){
    console.error("Unable to load standard archived Ranked League data", standardArchivedResult.reason);
  }
  if(currentResult.status === "rejected"){
    console.error("Unable to load current Ranked League data", currentResult.reason);
  }

  const snapshotArchivedRows = snapshotArchivedResult.status === "fulfilled" ? snapshotArchivedResult.value : [];
  const standardArchivedRows = standardArchivedResult.status === "fulfilled" ? standardArchivedResult.value : [];
  const currentRow = currentResult.status === "fulfilled" ? currentResult.value : null;
  return [...snapshotArchivedRows, ...standardArchivedRows, currentRow]
    .filter(Boolean)
    .sort((left, right) => left.season - right.season);
}

function formatRankedInteger(value){
  return Number.isFinite(value) ? new Intl.NumberFormat("en-US").format(value) : "—";
}

function formatRankedPlainInteger(value){
  return Number.isFinite(value) ? String(Math.trunc(value)) : "—";
}

function formatRankedPercent(value){
  return Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";
}

function rankedFallbackName(rankedRows){
  const rows = Array.isArray(rankedRows) ? rankedRows : [];
  return rows
    .slice()
    .sort((left, right) => Number(right?.season || 0) - Number(left?.season || 0))
    .map(row => String(row?.playerName || "").trim())
    .find(Boolean) || "";
}

function renderRankedLeagueSection(rankedRows){
  if(!rankedRows.length) return null;

  const section = document.createElement("section");
  section.className = "profile-section site-panel profile-league-panel ranked-league-section";
  section.setAttribute("aria-labelledby", "ranked-league-title");

  const title = document.createElement("h2");
  title.className = "profile-section-title site-panel-heading ranked-league-title";
  title.id = "ranked-league-title";
  title.textContent = "Ranked League";

  const tableWrap = document.createElement("div");
  tableWrap.className = "ranked-table-wrap site-table-scroll";

  const table = document.createElement("table");
  table.className = "ranked-table site-table";

  const colgroup = document.createElement("colgroup");
  [
    "ranked-col-season",
    "ranked-col-rank",
    "ranked-col-elo",
    "ranked-col-wins",
    "ranked-col-matches",
    "ranked-col-win-rate",
  ].forEach((className) => {
    const col = document.createElement("col");
    col.className = className;
    colgroup.appendChild(col);
  });

  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");
  ["Season", "Rank", "Elo", "Wins", "Matches", "Win %"].forEach((label) => {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);

  const tbody = document.createElement("tbody");
  rankedRows.forEach((row) => {
    const tr = document.createElement("tr");

    const season = document.createElement("th");
    season.scope = "row";
    season.textContent = row.seasonLabel;
    tr.appendChild(season);

    [
      { value: formatRankedPlainInteger(row.rank) },
      { value: formatRankedPlainInteger(row.elo), className: "ranked-cell-elo" },
      { value: formatRankedInteger(row.wins) },
      { value: formatRankedInteger(row.matches) },
      { value: formatRankedPercent(row.winRate) },
    ].forEach(({ value, className }) => {
      const td = document.createElement("td");
      if(className) td.className = className;
      td.textContent = value;
      tr.appendChild(td);
    });

    tbody.appendChild(tr);
  });

  table.append(colgroup, thead, tbody);
  tableWrap.appendChild(table);

  const link = document.createElement("a");
  link.className = "ranked-teamup-link";
  link.href = RANKED_LEAGUE_TEAMUP_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Detailed data available at TeamUp →";

  const footer = document.createElement("div");
  footer.className = "site-panel-footer ranked-teamup-footer";
  footer.appendChild(link);

  section.append(title, tableWrap, footer);
  return section;
}

function escapeHtml(value){
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderWorldCupTeamLabel(teamName, fallback = "TBD"){
  const rawName = String(teamName ?? "").trim();
  let label = worldCupTeamLabel(rawName) || rawName || fallback;
  if(rawName && label !== rawName && label.endsWith(rawName)) label = rawName;
  const flagCode = rawName ? worldCupFlagForTeam(rawName) : "";
  const hasSafeFlagCode = /^[a-z0-9-]+$/i.test(flagCode);
  return `
    <span class="wc-team-label">
      ${hasSafeFlagCode ? renderFlagIcon(flagCode) : ""}
      <span class="wc-team-label-text">${escapeHtml(label)}</span>
    </span>
  `;
}

function proLeagueAliasKey(value){
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function proLeagueTeamStyle(name){
  const key = String(name || "").trim().toUpperCase();
  return PROLEAGUE_TEAM_STYLES[key] || null;
}

function normalizeSuperLeagueNameKey(value){
  return String(value ?? "").trim().toUpperCase();
}

function superLeagueNumOrZero(value){
  const number = Number(String(value ?? "").trim());
  return Number.isFinite(number) ? number : 0;
}

function superLeagueSeasonLabel(){
  const label = String(SUPERLEAGUE_SHEET_NAME || "").trim();
  const match = label.match(/Season\s+\d+/i);
  return match ? match[0].replace(/^season/i, "Season") : label || "Season";
}

function superLeagueSeasonNumber(){
  return Number(String(SUPERLEAGUE_SHEET_NAME || "").match(/\d+/)?.[0] || 0);
}

function getSuperLeagueSeasonLayout(){
  return SUPERLEAGUE_SEASON_LAYOUTS[superLeagueSeasonNumber()] || SUPERLEAGUE_SEASON_LAYOUTS.default;
}

function superLeagueDivisionClassFromLabel(label){
  const normalized = String(label ?? "").toLowerCase();
  if(normalized.includes("1")) return "division-1";
  if(normalized.includes("2")) return "division-2";
  if(normalized.includes("3")) return "division-3";
  return "";
}

// The profile lists the player's own playoff matches; the division rank comes
// from the regular-season standings, exactly as the Super League page ranks them.
function deriveSuperLeaguePlayoffMetadata(matchups){
  if(!Array.isArray(matchups) || matchups.length < 6) return null;
  return {
    championship: matchups[2],
    thirdPlace: matchups[3],
    oneOffs: [
      { matchup: matchups[4], label: "Division 1/2 Playoff" },
      { matchup: matchups[5], label: "Division 2/3 Playoff" },
    ],
  };
}

function parseSuperLeaguePlayoffRows(values){
  return (values || []).map((row = []) => ({
    p1: {
      seed: String(row[2] ?? "").trim(),
      name: String(row[3] ?? "").trim(),
      rounds: [row[4], row[5], row[6]],
      gamesWon: row[7],
      result: String(row[10] ?? "").trim().toUpperCase(),
    },
    p2: {
      seed: String(row[11] ?? "").trim(),
      name: String(row[12] ?? "").trim(),
      rounds: [row[13], row[14], row[15]],
      gamesWon: row[16],
      result: String(row[19] ?? "").trim().toUpperCase(),
    },
  }));
}

function parseSuperLeagueScheduleRows(values){
  const byWeek = new Map();
  (values || []).forEach((row = []) => {
    const week = String(row[0] ?? "").trim();
    const division = String(row[1] ?? "").trim();
    const p1Name = String(row[3] ?? "").trim();
    const p2Name = String(row[12] ?? "").trim();
    if(!week || !division || (!p1Name && !p2Name)) return;

    const matchup = {
      division,
      // Published results void a match when a player withdraws.
      isVoid: row[20] === true,
      p1: {
        name: p1Name,
        rounds: [row[4], row[5], row[6]],
        gamesWon: row[7],
        result: String(row[10] ?? "").trim().toUpperCase(),
      },
      p2: {
        name: p2Name,
        rounds: [row[13], row[14], row[15]],
        gamesWon: row[16],
        result: String(row[19] ?? "").trim().toUpperCase(),
      },
    };

    if(!byWeek.has(week)) byWeek.set(week, []);
    byWeek.get(week).push(matchup);
  });

  const weekSort = (a, b) => {
    const aNumber = Number(a);
    const bNumber = Number(b);
    if(Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber - bNumber;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  };

  return Array.from(byWeek.keys())
    .sort(weekSort)
    .map((week) => ({ week, matchups: byWeek.get(week) || [] }));
}

function superLeagueNumericScore(value){
  const text = String(value ?? "").trim();
  if(text === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function isSuperLeagueRoundWinner(roundA, roundB){
  const a = superLeagueNumericScore(roundA);
  const b = superLeagueNumericScore(roundB);
  if(a === null || b === null) return { a: false, b: false };
  if(a < b) return { a: true, b: false };
  if(b < a) return { a: false, b: true };
  return { a: true, b: true };
}

function formatSuperLeagueStatValue(value, placeholder = "-"){
  const text = String(value ?? "").trim();
  return text === "" ? placeholder : escapeHtml(text);
}

function isSuperLeagueQfPlayerName(name){
  return /^QF\b/i.test(String(name ?? "").trim());
}

function formatSuperLeagueResultChip(value, isWin){
  return `<span class="superleague-result-pill is-${isWin ? "win" : "loss"}">${escapeHtml(value)}</span>`;
}

function getSuperLeagueRoundCellHtml(playerScore, opponentScore, side){
  const score = side === "player" ? playerScore : opponentScore;
  const safeScore = formatSuperLeagueStatValue(score, "-");
  if(side !== "player") return `<span>${safeScore}</span>`;

  const winners = isSuperLeagueRoundWinner(playerScore, opponentScore);
  if(winners.a && !winners.b) return `<span class="score-win">${safeScore}</span>`;
  if(!winners.a && winners.b) return `<span class="score-loss">${safeScore}</span>`;
  return `<span>${safeScore}</span>`;
}

function formatSuperLeagueRoundPair(roundCell){
  return `<span class="round-pair">${roundCell.player}<span class="round-sep">|</span>${roundCell.opponent}</span>`;
}

function getSuperLeaguePlayerWeekResult(playerName, weekData){
  const playerKey = normalizeSuperLeagueNameKey(playerName);
  const matchup = (weekData?.matchups || []).find((match) => (
    normalizeSuperLeagueNameKey(match.p1.name) === playerKey ||
    normalizeSuperLeagueNameKey(match.p2.name) === playerKey
  ));
  if(!matchup) return null;

  const isP1 = normalizeSuperLeagueNameKey(matchup.p1.name) === playerKey;
  const playerSide = isP1 ? matchup.p1 : matchup.p2;
  const opponentSide = isP1 ? matchup.p2 : matchup.p1;
  const isWin = playerSide.result === "W";
  const hasRecordedResult = [
    playerSide.result,
    playerSide.gamesWon,
    opponentSide.gamesWon,
    ...playerSide.rounds,
    ...opponentSide.rounds,
  ].some((value) => String(value ?? "").trim() !== "");

  const round3NotPlayed =
    String(playerSide.rounds[2] ?? "").trim() === "" &&
    String(opponentSide.rounds[2] ?? "").trim() === "" &&
    (superLeagueNumOrZero(playerSide.gamesWon) === 2 || superLeagueNumOrZero(opponentSide.gamesWon) === 2);

  const gamesRecord = `${formatSuperLeagueStatValue(playerSide.gamesWon, "-")}-${formatSuperLeagueStatValue(opponentSide.gamesWon, "-")}`;
  const resultHtml = matchup.isVoid
    ? '<span class="superleague-result-pill is-pending">Void</span>'
    : hasRecordedResult
    ? formatSuperLeagueResultChip(formatMatchResultChipText(isWin ? "win" : "loss", isWin ? "W" : "L", gamesRecord), isWin)
    : '<span class="superleague-result-pill is-pending">-</span>';

  return {
    opponent: opponentSide.name || "TBD",
    resultHtml,
    roundCells: [0, 1, 2].map((index) => {
      if(index === 2 && round3NotPlayed){
        return { player: '<span class="score-dash">-</span>', opponent: '<span class="score-dash">-</span>' };
      }
      return {
        player: getSuperLeagueRoundCellHtml(playerSide.rounds[index], opponentSide.rounds[index], "player"),
        opponent: getSuperLeagueRoundCellHtml(playerSide.rounds[index], opponentSide.rounds[index], "opponent"),
      };
    }),
  };
}

function loadSuperLeagueSeason(){
  if(!superLeagueSeasonPromise){
    superLeagueSeasonPromise = readSuperLeagueSeason(superLeagueSeasonNumber()).catch((error) => {
      superLeagueSeasonPromise = null;
      throw error;
    });
  }
  return superLeagueSeasonPromise;
}

// The season's published entrants replace the sheet's "Discord IDs" tab. A player
// can appear under more than one name, so every name maps back to the same ID.
async function loadSuperLeagueDiscordIdMaps(){
  if(superLeagueDiscordIdMapPromise) return superLeagueDiscordIdMapPromise;

  superLeagueDiscordIdMapPromise = loadSuperLeagueSeason().then(({ identities }) => {
    const nameByDiscordId = new Map();
    const namesByDiscordId = new Map();
    const discordIdByName = new Map();
    (identities || []).forEach(([id, name] = []) => {
      const discordId = normalizeDiscordPlayerId(id);
      const playerName = String(name ?? "").trim();
      if(!discordId || !playerName) return;
      if(!nameByDiscordId.has(discordId)) nameByDiscordId.set(discordId, playerName);
      if(!namesByDiscordId.has(discordId)) namesByDiscordId.set(discordId, new Set());
      namesByDiscordId.get(discordId).add(normalizeSuperLeagueNameKey(playerName));
      discordIdByName.set(normalizeSuperLeagueNameKey(playerName), discordId);
    });
    return { nameByDiscordId, namesByDiscordId, discordIdByName };
  }).catch((error) => {
    superLeagueDiscordIdMapPromise = null;
    throw error;
  });

  return superLeagueDiscordIdMapPromise;
}

async function loadSuperLeaguePlayerName(discordId){
  try{
    const maps = await loadSuperLeagueDiscordIdMaps();
    return maps.nameByDiscordId.get(normalizeDiscordPlayerId(discordId)) || "";
  }catch(error){
    console.error("Unable to load Super League player identities", error);
    return "";
  }
}

async function loadSuperLeaguePlayerData(requestedPlayerName){
  const seasonLayout = getSuperLeagueSeasonLayout();
  const [season, idMaps] = await Promise.all([loadSuperLeagueSeason(), loadSuperLeagueDiscordIdMaps()]);
  const scheduleRows = season.schedule || [];
  const headToHeadByDivision = buildHeadToHeadByDivision(scheduleRows);
  const playoffMatchups = parseSuperLeaguePlayoffRows(season.playoffs || []);
  const playoffMetadata = deriveSuperLeaguePlayoffMetadata(playoffMatchups);
  const requestedKey = normalizeSuperLeagueNameKey(requestedPlayerName);
  const requestedDiscordId = idMaps.discordIdByName.get(requestedKey);
  const targetKeys = new Set([requestedKey, ...(idMaps.namesByDiscordId.get(requestedDiscordId) || [])]);
  const withdrawnKeys = new Set();

  let profile = null;
  SUPERLEAGUE_DIVISION_TITLES.forEach((divisionTitle, index) => {
    const rows = rankSeasonDivision(season.divisions?.[index] || [], divisionTitle, headToHeadByDivision, superLeagueSeasonNumber());
    rows.filter(row => row.withdrawn).forEach(row => withdrawnKeys.add(normalizeSuperLeagueNameKey(row.player)));
    const row = profile ? null : rows.find((candidate) => targetKeys.has(normalizeSuperLeagueNameKey(candidate.player)));
    if(!row) return;
    profile = {
      name: row.player,
      divisionTitle,
      divisionClass: superLeagueDivisionClassFromLabel(divisionTitle),
      stats: {
        rank: row.rank || "-",
        matches: row.matches || "-",
        games: row.games || "-",
        diff: row.diffText || "-",
      },
    };
  });

  if(!profile) return null;

  const playerName = profile.name;
  const scheduleWeeks = parseSuperLeagueScheduleRows(scheduleRows);
  // As on the Super League page, matches against a withdrawn player do not count.
  scheduleWeeks.forEach(({ matchups }) => matchups.forEach((matchup) => {
    if([matchup.p1.name, matchup.p2.name].some(name => withdrawnKeys.has(normalizeSuperLeagueNameKey(name)))){
      matchup.isVoid = true;
    }
  }));
  const rows = [];
  for(let week = 1; week <= seasonLayout.regularSeasonWeeks; week += 1){
    const weekData = scheduleWeeks.find((entry) => Number(entry.week) === week);
    rows.push({ label: String(week), result: weekData ? getSuperLeaguePlayerWeekResult(playerName, weekData) : null });
  }

  if(playoffMetadata){
    const playoffEntries = [
      { label: "Division 1 Championship", matchup: playoffMetadata.championship },
      { label: "Division 1 3rd Place", matchup: playoffMetadata.thirdPlace },
      ...playoffMetadata.oneOffs.map((entry) => ({ label: entry.label, matchup: entry.matchup })),
    ];
    playoffEntries.forEach((entry) => {
      const result = entry.matchup ? getSuperLeaguePlayerWeekResult(playerName, { matchups: [entry.matchup] }) : null;
      if(!result) return;
      rows.push({ section: entry.label });
      rows.push({ label: "-", result });
    });
  }

  const discordIdByName = idMaps.discordIdByName || new Map();
  const opponentIds = rows
    .map(row => row.result?.opponent)
    .map(opponent => discordIdByName.get(normalizeSuperLeagueNameKey(opponent)))
    .filter(Boolean);
  let memberByDiscordId = new Map();
  if(opponentIds.length){
    try{
      const membersById = await loadDiscordMembersByIds(opponentIds);
      memberByDiscordId = new Map([...new Set(opponentIds)]
        .map(id => normalizeDiscordPlayerId(id))
        .filter(Boolean)
        .map(id => [id, membersById.get(id) || null]));
    }catch(error){
      console.error("Unable to load Super League opponent member data", error);
    }
  }

  return { ...profile, rows, discordIdByName, memberByDiscordId };
}

function proLeagueRowHasAnyValue(row){
  return Array.isArray(row) && row.some(cell => String(cell ?? "").trim() !== "");
}

function proLeagueToNum(value){
  const text = String(value ?? "").trim();
  if(!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function proLeagueFmtScore(value){
  if(value === null || value === undefined) return "-";
  const text = String(value).trim();
  if(!text) return "-";
  const number = Number(text);
  if(!Number.isFinite(number)) return text;
  if(number === 0 || Object.is(number, -0)) return "E";
  return number > 0 ? `+${number}` : String(number);
}

function proLeagueRankClass(rank){
  return rank === 1 ? "gold" : rank === 2 ? "silver" : rank === 3 ? "bronze" : "";
}

function parseNoptationalScore(value){
  const raw = String(value ?? "").trim();
  if(!raw) return null;
  if(/^e$/i.test(raw)) return 0;
  const cleaned = raw.replace(/[^\d.+-]/g, "");
  if(!cleaned || cleaned === "+" || cleaned === "-") return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function formatNoptationalScore(value){
  if(value === null || value === undefined || value === "") return "-";
  const number = typeof value === "number" ? value : parseNoptationalScore(value);
  if(number === null) return String(value);
  if(number === 0 || Object.is(number, -0)) return "E";
  return number > 0 ? `+${number}` : String(number);
}

function parseNoptationalPlayerCell(value){
  const lines = String(value ?? "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  return {
    display: lines[0] || "",
    username: lines[1] || "",
  };
}

function normalizeNoptationalUsername(value){
  return String(value ?? "").trim().replace(/^@+/, "").toLowerCase();
}

function scoreNoptationalCourse(row, course){
  const attempts = course.columns.map((column) => ({
    column,
    value: row?.[column] ?? "",
    score: parseNoptationalScore(row?.[column]),
  }));
  const numeric = attempts.filter(attempt => attempt.score !== null);
  if(!numeric.length){
    return { attempts, best: null, roundTotal: 0, roundCount: 0, hasScore: false, madeCut: null };
  }
  const best = Math.min(...numeric.map(attempt => attempt.score));
  return {
    attempts,
    best,
    roundTotal: numeric.reduce((sum, attempt) => sum + attempt.score, 0),
    roundCount: numeric.length,
    hasScore: true,
    madeCut: best <= course.minimum,
  };
}

function buildNoptationalPlayers(values){
  return (values || []).slice(1).map((row, index) => {
    const { display, username } = parseNoptationalPlayerCell(row?.[0]);
    if(!display) return null;

    const courseResults = {};
    let cutCourse = null;
    let total = 0;
    let countedCount = 0;

    NOPTATIONAL_COURSES.forEach((course) => {
      const result = scoreNoptationalCourse(row, course);
      courseResults[course.key] = result;
      total += result.roundTotal;
      countedCount += result.roundCount;

      if(!cutCourse && result.hasScore && !result.madeCut){
        cutCourse = course;
      }
    });

    return {
      id: `noptational-${index}`,
      display,
      username,
      usernameKey: normalizeNoptationalUsername(username),
      row,
      courseResults,
      cutCourse,
      total,
      countedCount,
      rank: null,
    };
  }).filter(Boolean);
}

function compareNoptationalPlayers(a, b){
  if(a.total !== b.total) return a.total - b.total;
  if(a.countedCount !== b.countedCount) return b.countedCount - a.countedCount;
  return a.display.localeCompare(b.display, undefined, { sensitivity: "base" });
}

function rankNoptationalContenders(players){
  const sorted = [...players].sort(compareNoptationalPlayers);
  let previousTotal = null;
  let previousRank = 0;
  sorted.forEach((player, index) => {
    if(index === 0 || player.total !== previousTotal){
      previousRank = index + 1;
      previousTotal = player.total;
    }
    player.rank = previousRank;
  });
  return sorted;
}

async function loadNoptationalPlayer(member){
  const values = await readNoptationalRows(NOPTATIONAL_EDITION);
  const players = buildNoptationalPlayers(values);
  const playersWithScores = players.filter(player => player.countedCount > 0);
  rankNoptationalContenders(playersWithScores.filter(player => !player.cutCourse));

  const usernameKey = normalizeNoptationalUsername(member?.username);
  const displayKey = String(displayNameFor(member)).trim().toLowerCase();
  return players.find(player => usernameKey && player.usernameKey === usernameKey)
    || players.find(player => String(player.display || "").trim().toLowerCase() === displayKey)
    || null;
}

function normalizeLightningCupPlayerName(value){
  return String(value || "").trim().toLowerCase();
}

function getLightningCupDiscordIdForPlayerName(seedMaps, name){
  const cleanName = String(name || "").trim();
  if(!cleanName) return "";
  return normalizeDiscordPlayerId(seedMaps?.exact?.get(cleanName))
    || normalizeDiscordPlayerId(seedMaps?.lower?.get(cleanName.toLowerCase()));
}

function isLightningCupPlayerSlot(slot, seedMaps, discordId){
  const cleanDiscordId = normalizeDiscordPlayerId(discordId);
  if(!cleanDiscordId) return false;
  return getLightningCupDiscordIdForPlayerName(seedMaps, slot?.name) === cleanDiscordId;
}

function lightningCupRegionPageUrl(regionName){
  const regionValue = LIGHTNING_CUP_REGION_QUERY_VALUE_BY_NAME[regionName] || "";
  const url = new URL(tournamentPageUrl("lightningcup"), window.location.origin);
  url.searchParams.set("view", "results");
  url.searchParams.set("year", "2026");
  if(regionValue) url.searchParams.set("region", regionValue);
  return `${url.pathname}${url.search}`;
}

function buildLightningCupPlayerSummary(actualMatches, seedMaps, discordId){
  const cleanDiscordId = normalizeDiscordPlayerId(discordId);
  if(!cleanDiscordId) return null;

  const openingMatch = (Array.isArray(actualMatches) ? actualMatches : [])
    .filter(match => String(match?.round || "") === "R64")
    .find(match => isLightningCupPlayerSlot(match.top, seedMaps, cleanDiscordId)
      || isLightningCupPlayerSlot(match.bottom, seedMaps, cleanDiscordId));
  if(!openingMatch) return null;

  const playerSlot = isLightningCupPlayerSlot(openingMatch.top, seedMaps, cleanDiscordId)
    ? openingMatch.top
    : openingMatch.bottom;
  const regionName = LIGHTNING_CUP_REGION_NAME_BY_ID[Number(openingMatch.region)] || "";
  const seed = Number(playerSlot?.seed);

  return {
    regionName,
    regionAccentRgb: LIGHTNING_CUP_REGION_ACCENT_RGB_BY_NAME[regionName] || "125,211,252",
    regionUrl: regionName ? lightningCupRegionPageUrl(regionName) : tournamentPageUrl("lightningcup"),
    seed: Number.isFinite(seed) ? seed : null,
  };
}

function parseLightningCupSetCount(value){
  const text = String(value ?? "").trim();
  if(!text) return null;
  const match = text.match(/-?\d+/);
  if(!match) return null;
  const count = Number(match[0]);
  return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : null;
}

function deriveLightningCupSetCounts(match){
  const topScore = parseLightningCupSetCount(match?.top?.score);
  const bottomScore = parseLightningCupSetCount(match?.bottom?.score);
  if(topScore !== null || bottomScore !== null){
    return {
      top: topScore ?? 0,
      bottom: bottomScore ?? 0,
    };
  }

  let top = 0;
  let bottom = 0;
  const topSetScores = Array.isArray(match?.top?.setScores) ? match.top.setScores : [];
  const bottomSetScores = Array.isArray(match?.bottom?.setScores) ? match.bottom.setScores : [];
  for(let index = 0; index < Math.max(topSetScores.length, bottomSetScores.length); index += 1){
    const topSet = parseLightningCupSetCount(topSetScores[index]);
    const bottomSet = parseLightningCupSetCount(bottomSetScores[index]);
    if(topSet === null || bottomSet === null || topSet === bottomSet) continue;
    if(topSet > bottomSet) top += 1;
    if(bottomSet > topSet) bottom += 1;
  }

  return { top, bottom };
}

function lightningCupSeedPlayerParts(slot){
  const seed = slot?.seed == null ? "" : String(slot.seed);
  const name = String(slot?.name || "TBD").trim() || "TBD";
  return { seed, name };
}

function buildLightningCupResultLine(match, playerDiscordId, seedMaps){
  const winnerName = String(match?.winner || "").trim();
  if(!winnerName) return "";

  const topName = String(match?.top?.name || "").trim();
  const bottomName = String(match?.bottom?.name || "").trim();
  const winnerIsTop = topName && normalizeLightningCupPlayerName(winnerName) === normalizeLightningCupPlayerName(topName);
  const winnerIsBottom = bottomName && normalizeLightningCupPlayerName(winnerName) === normalizeLightningCupPlayerName(bottomName);
  if(!winnerIsTop && !winnerIsBottom) return "";

  const playerIsTop = isLightningCupPlayerSlot(match.top, seedMaps, playerDiscordId);
  const playerIsBottom = isLightningCupPlayerSlot(match.bottom, seedMaps, playerDiscordId);
  if(!playerIsTop && !playerIsBottom) return "";

  const opponentSlot = playerIsTop ? match.bottom : match.top;
  const opponentParts = lightningCupSeedPlayerParts(opponentSlot);
  const setCounts = deriveLightningCupSetCounts(match);
  const playerSets = playerIsTop ? setCounts.top : setCounts.bottom;
  const opponentSets = playerIsTop ? setCounts.bottom : setCounts.top;
  const outcome = (playerIsTop && winnerIsTop) || (playerIsBottom && winnerIsBottom) ? "W" : "L";
  const score = `${playerSets}-${opponentSets}`;

  return {
    opponent: opponentParts.name,
    opponentSeed: opponentParts.seed,
    opponentDiscordId: getLightningCupDiscordIdForPlayerName(seedMaps, opponentParts.name),
    result: `${outcome}, ${score}`,
    score,
    resultLabel: outcome,
    outcome: outcome === "W" ? "win" : "loss",
  };
}

function compareLightningCupMatches(left, right){
  const leftRound = LIGHTNING_CUP_ROUND_ORDER.indexOf(String(left?.round || ""));
  const rightRound = LIGHTNING_CUP_ROUND_ORDER.indexOf(String(right?.round || ""));
  const safeLeftRound = leftRound >= 0 ? leftRound : LIGHTNING_CUP_ROUND_ORDER.length;
  const safeRightRound = rightRound >= 0 ? rightRound : LIGHTNING_CUP_ROUND_ORDER.length;
  if(safeLeftRound !== safeRightRound) return safeLeftRound - safeRightRound;
  return Number(left?.id || 0) - Number(right?.id || 0);
}

async function loadLightningCupPlayerResults(member){
  const discordId = normalizeDiscordPlayerId(member?.discord_user_id);
  if(!discordId) return [];

  const published = await readLightningCup(LIGHTNING_CUP_EDITION);
  const actualMatches = published.actualMatches;
  const seedMaps = { exact: published.seedDiscordMap, lower: published.seedDiscordMapLower };
  const playerSummary = buildLightningCupPlayerSummary(actualMatches, seedMaps, discordId);
  const context = buildLightningCupBracketContext(actualMatches);
  const resolvedMatches = buildLightningCupResolvedMatchMap(actualMatches, context);

  const results = [...resolvedMatches.values()]
    .filter((match) => {
      if(!String(match?.winner || "").trim()) return false;
      return isLightningCupPlayerSlot(match.top, seedMaps, discordId)
        || isLightningCupPlayerSlot(match.bottom, seedMaps, discordId);
    })
    .sort(compareLightningCupMatches)
    .map((match) => ({
      id: match.id,
      matchUrl: buildLightningCupMatchPageUrl(match.id),
      round: formatLightningCupRoundLabel(match.round),
      result: buildLightningCupResultLine(match, discordId, seedMaps),
    }))
    .filter(result => result.result);

  try{
    const membersById = await loadDiscordMembersByIds(results.map(result => result.result.opponentDiscordId).filter(Boolean));
    const hydratedResults = results.map(result => ({
      ...result,
      result: {
        ...result.result,
        opponentMember: membersById.get(normalizeDiscordPlayerId(result.result.opponentDiscordId)) || null,
      },
    }));
    hydratedResults.lightningCupSummary = playerSummary;
    return hydratedResults;
  }catch(error){
    console.error("Unable to load Lightning Cup opponent member data", error);
    results.lightningCupSummary = playerSummary;
    return results;
  }
}

function normalizeWorldOpenName(value){
  return String(value ?? "").trim().toLowerCase();
}

function isWorldOpenByeName(value){
  return /^bye$/i.test(String(value ?? "").trim());
}

function parseWorldOpenScore(value){
  const text = String(value ?? "").trim();
  if(!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function formatWorldOpenScore(playerScore, opponentScore){
  if(playerScore === null || opponentScore === null) return "-";
  return `${playerScore}-${opponentScore}`;
}

// The published World Open edition: its bracket rounds, plus every name a
// player appears under, mapped to their Discord ID (in place of the sheet's
// "Discord IDs" tab).
function loadWorldOpenResults(){
  if(worldOpenResultsPromise) return worldOpenResultsPromise;

  worldOpenResultsPromise = readTournamentEdition("worldopen", WORLD_OPEN_EDITION)
    .then((data) => {
      if(!data) return { rounds: [], namesByDiscordId: new Map(), discordIdByName: new Map() };
      const discordIdByEntrantId = new Map();
      const namesByDiscordId = new Map();
      const discordIdByName = new Map();
      const addName = (discordId, name) => {
        const key = normalizeWorldOpenName(name);
        if(!discordId || !key) return;
        if(!namesByDiscordId.has(discordId)) namesByDiscordId.set(discordId, new Set());
        namesByDiscordId.get(discordId).add(key);
        discordIdByName.set(key, discordId);
      };
      (data.entrants || []).forEach((entrant) => {
        const discordId = normalizeDiscordPlayerId(entrant?.discord_user_id);
        if(!discordId) return;
        discordIdByEntrantId.set(entrant.id, discordId);
        addName(discordId, entrant.display_name);
      });
      (data.stage_entries || []).forEach((entry) => {
        addName(discordIdByEntrantId.get(entry?.entrant_id), entry?.display_name);
      });
      return { rounds: worldOpenResults(data).rounds, namesByDiscordId, discordIdByName };
    })
    .catch((error) => {
      worldOpenResultsPromise = null;
      throw error;
    });

  return worldOpenResultsPromise;
}

function buildWorldOpenPlayerResult(round, matchup, playerKeys, discordIdByName){
  const p1Key = normalizeWorldOpenName(matchup?.p1);
  const p2Key = normalizeWorldOpenName(matchup?.p2);
  const playerIsP1 = Boolean(p1Key) && playerKeys.has(p1Key);
  const playerIsP2 = !playerIsP1 && Boolean(p2Key) && playerKeys.has(p2Key);
  if(!playerIsP1 && !playerIsP2) return null;

  const opponentName = playerIsP1 ? matchup.p2 : matchup.p1;
  const opponentDiscordId = discordIdByName.get(normalizeWorldOpenName(opponentName)) || "";
  const playerScore = parseWorldOpenScore(playerIsP1 ? matchup.s1 : matchup.s2);
  const opponentScore = parseWorldOpenScore(playerIsP1 ? matchup.s2 : matchup.s1);

  let outcome = "pending";
  let resultLabel = "Pending";
  if(isWorldOpenByeName(opponentName)){
    outcome = "bye";
    resultLabel = "BYE";
  }else if(playerScore !== null && opponentScore !== null){
    if(playerScore > opponentScore){
      outcome = "win";
      resultLabel = "Win";
    }else if(playerScore < opponentScore){
      outcome = "loss";
      resultLabel = "Loss";
    }else{
      outcome = "tie";
      resultLabel = "Tie";
    }
  }

  return {
    round: round.title,
    roundKey: round.key,
    matchIndex: Number(matchup?.index || 0),
    opponent: String(opponentName || "TBD").trim() || "TBD",
    opponentDiscordId,
    score: formatWorldOpenScore(playerScore, opponentScore),
    outcome,
    resultLabel,
  };
}

async function loadWorldOpenPlayerResults(member){
  const discordId = normalizeDiscordPlayerId(member?.discord_user_id);
  if(!discordId) return [];

  const published = await loadWorldOpenResults();
  const playerKeys = published.namesByDiscordId.get(discordId);
  if(!playerKeys?.size) return [];

  // Rounds whose draw has not been released yet (allowMatchups) stay hidden.
  const roundResults = WORLD_OPEN_ROUNDS.map((round, roundIndex) => {
    const publishedRound = published.rounds.find(entry => entry.round.key === round.key);
    if(!publishedRound?.allowMatchups) return [];
    return publishedRound.matchups
      .map((matchup, index) => buildWorldOpenPlayerResult(round, { ...matchup, index }, playerKeys, published.discordIdByName))
      .filter(Boolean)
      .map(result => ({ ...result, roundIndex }));
  });

  const results = roundResults
    .flat()
    .sort((left, right) => {
      if(left.roundIndex !== right.roundIndex) return left.roundIndex - right.roundIndex;
      return left.matchIndex - right.matchIndex;
    });

  try{
    const membersById = await loadDiscordMembersByIds(results.map(result => result.opponentDiscordId).filter(Boolean));
    return results.map(result => ({
      ...result,
      opponentMember: membersById.get(normalizeDiscordPlayerId(result.opponentDiscordId)) || null,
    }));
  }catch(error){
    console.error("Unable to load World Open opponent member data", error);
    return results;
  }
}

async function loadWorldCupData(year){
  const normalizedYear = Number(year);
  if(worldCupDataPromises.has(normalizedYear)) return worldCupDataPromises.get(normalizedYear);
  const promise = readPublishedWorldCup(normalizedYear).catch((error) => {
    worldCupDataPromises.delete(normalizedYear);
    throw error;
  });
  worldCupDataPromises.set(normalizedYear, promise);
  return promise;
}

async function loadDiscordMembersByIds(discordIds){
  const ids = [...new Set((discordIds || []).map(normalizeDiscordPlayerId).filter(Boolean))];
  const missing = ids.filter(id => !discordMemberCache.has(id));
  for(let index = 0; index < missing.length; index += 100){
    const chunk = missing.slice(index, index + 100);
    const { data, error } = await profileData
      .from("discord_guild_members")
      .select("discord_user_id,username,display_name,avatar_url,server_avatar_url")
      .in("discord_user_id", chunk);
    if(error) throw error;
    chunk.forEach(id => discordMemberCache.set(id, null));
    (data || []).forEach(member => {
      const id = normalizeDiscordPlayerId(member?.discord_user_id);
      if(id) discordMemberCache.set(id, { ...member, discord_user_id: id });
    });
  }
  return discordMemberCache;
}

function buildWorldCupPerspectiveResult(match, teamName, stageLabel){
  const perspective = getWorldCupMatchOutcome(match, teamName);
  if(!perspective) return null;
  const resultLabel = perspective.outcome === "win"
    ? "Win"
    : perspective.outcome === "loss"
      ? "Loss"
      : perspective.outcome === "bye"
        ? "Bye"
        : perspective.outcome === "tie"
          ? "Tie"
          : "Pending";
  return {
    stage: stageLabel,
    round: match.round || "",
    opponent: perspective.opponent || "TBD",
    score: perspective.score || "-",
    outcome: perspective.outcome,
    resultLabel,
  };
}

function formatMatchResultChipText(outcome, resultLabel, score){
  const normalizedOutcome = String(outcome || "").toLowerCase();
  const normalizedScore = String(score || "").trim();
  const shortLabel = normalizedOutcome === "win"
    ? "W"
    : normalizedOutcome === "loss"
      ? "L"
      : String(resultLabel || "").trim();
  return normalizedScore && normalizedScore !== "-"
    ? `${shortLabel}, ${normalizedScore}`
    : shortLabel;
}

function worldCupPageUrl(year, tab = ""){
  const url = new URL("/worldcup.html", window.location.origin);
  if(year) url.searchParams.set("year", String(year));
  if(tab) url.searchParams.set("tab", tab);
  return `${url.pathname}${url.search}`;
}

function tournamentPageUrl(key){
  const urls = {
    noptational: "/noptational.html",
    lightningcup: "/lightningcup/index.html",
    worldopen: "/worldopen/index.html",
  };
  return urls[key] || "";
}

function proLeaguePageUrl(season, stage = null){
  const url = new URL("/proleague/index.html", window.location.origin);
  const seasonNumber = Number(season);
  if(Number.isInteger(seasonNumber) && seasonNumber > 0) url.searchParams.set("season", String(seasonNumber));
  if(stage != null && isProLeagueStagedSeason(seasonNumber)){
    url.searchParams.set("stage", stage === "championship" ? "championship" : String(Number(stage)));
  }
  return `${url.pathname}${url.search}`;
}

function worldCupTeamKey(value){
  return String(value || "").trim().toLowerCase();
}

function orderedWorldCupMatchTeams(match){
  return [match?.team1, match?.team2].map(team => String(team || "").trim()).filter(Boolean);
}

function getWorldCupMatchWinnerLoser(match, fallbackToSheetOrder = false){
  const teams = orderedWorldCupMatchTeams(match);
  if(teams.length < 2) return { winner:"", loser:"" };
  const first = getWorldCupMatchOutcome(match, teams[0]);
  const second = getWorldCupMatchOutcome(match, teams[1]);
  if(first?.outcome === "win") return { winner:teams[0], loser:teams[1] };
  if(second?.outcome === "win") return { winner:teams[1], loser:teams[0] };
  if(fallbackToSheetOrder) return { winner:teams[0], loser:teams[1] };
  return { winner:"", loser:"" };
}

function ordinal(value){
  const number = Number(value);
  if(!Number.isInteger(number) || number <= 0) return "";
  const suffix = [11, 12, 13].includes(number % 100) ? "th" : ({ 1:"st", 2:"nd", 3:"rd" }[number % 10] || "th");
  return `${number}${suffix}`;
}

function numericText(value, fallback = 0){
  const match = String(value ?? "").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : fallback;
}

function buildWorldCupTeamPlacement(data, teamName){
  const targetKey = worldCupTeamKey(teamName);
  if(!targetKey || /^bye$/i.test(teamName)) return null;

  let bestPlacement = null;
  const setPlacement = (team, placement) => {
    const key = worldCupTeamKey(team);
    if(key !== targetKey || /^bye$/i.test(team)) return;
    const next = {
      rank: placement.rank ?? 9999,
      sourceIndex: placement.sourceIndex ?? 0,
      sectionKey: placement.sectionKey || "other",
      sectionLabel: placement.sectionLabel || "Other Teams",
      badge: placement.badge || "",
    };
    if(bestPlacement && bestPlacement.rank <= next.rank) return;
    bestPlacement = next;
  };

  const bracketMatches = (data?.bracket || []).slice().sort((left, right) => Number(left.id || 0) - Number(right.id || 0));
  const finalMatch = bracketMatches.find(match => {
    const round = String(match.round || "").trim();
    return round === "F" || /^final$/i.test(round);
  });
  const thirdPlaceMatch = bracketMatches.find(match => String(match.round || "").trim() === "3rd");

  if(finalMatch){
    const { winner, loser } = getWorldCupMatchWinnerLoser(finalMatch, true);
    setPlacement(winner, { rank:0, sourceIndex:0, sectionKey:"podium", sectionLabel:"Champion", badge:"1st" });
    setPlacement(loser, { rank:1, sourceIndex:0, sectionKey:"podium", sectionLabel:"Runner-up", badge:"2nd" });
  }
  if(thirdPlaceMatch){
    const { winner, loser } = getWorldCupMatchWinnerLoser(thirdPlaceMatch, true);
    setPlacement(winner, { rank:2, sourceIndex:0, sectionKey:"podium", sectionLabel:"3rd Place", badge:"3rd" });
    setPlacement(loser, { rank:3, sourceIndex:0, sectionKey:"fourth", sectionLabel:"4th Place", badge:"4th" });
  }

  const roundPlacement = {
    SF:{ rank:4, sectionKey:"semifinalists", sectionLabel:"Semifinalists" },
    QF:{ rank:5, sectionKey:"quarterfinalists", sectionLabel:"Quarterfinalists" },
    R16:{ rank:6, sectionKey:"round-of-16", sectionLabel:"Round of 16" },
    R24:{ rank:7, sectionKey:"round-of-24", sectionLabel:"Round of 24" },
  };
  const bracketTeamKeys = new Set();
  bracketMatches.forEach((match) => {
    orderedWorldCupMatchTeams(match).forEach((team) => {
      if(!/^bye$/i.test(team)) bracketTeamKeys.add(worldCupTeamKey(team));
    });
    const placement = roundPlacement[String(match.round || "").trim()];
    if(!placement) return;
    const matchOrder = Number(match.id || 0);
    orderedWorldCupMatchTeams(match).forEach((team, teamIndex) => {
      setPlacement(team, { ...placement, sourceIndex:(matchOrder * 10) + teamIndex });
    });
  });

  (data?.groups || []).forEach((group, groupIndex) => {
    (group.standings || []).forEach((standing) => {
      const key = worldCupTeamKey(standing.team);
      if(key !== targetKey || bracketTeamKeys.has(key)) return;
      const standingRank = Number(standing.rank || 99);
      const points = numericText(standing.points, 0);
      const differential = numericText(standing.differential, 0);
      setPlacement(standing.team, {
        rank:100 + standingRank,
        sourceIndex:(-points * 1000) + (-differential * 10) + groupIndex,
        sectionKey:`group-rank-${standingRank}`,
        sectionLabel:`Group Stage - ${ordinal(standingRank)} in Group`,
        badge:`${group.name} #${standingRank}`,
      });
    });
  });

  return bestPlacement || {
    rank:9999,
    sourceIndex:0,
    sectionKey:"group-stage",
    sectionLabel:"Group Stage",
    badge:"",
  };
}

async function loadWorldCupPlayerResults(member){
  const discordId = normalizeDiscordPlayerId(member?.discord_user_id);
  if(!discordId) return [];

  const loadedYears = await Promise.allSettled(WORLD_CUP_YEARS.map(async (year) => {
    const data = await loadWorldCupData(year);
    const teamNames = findWorldCupTeamNamesForDiscordId(data, discordId);
    return teamNames.map((teamName) => {
      const teamData = worldCupMatchesForTeam(data, teamName);
      const partner = (data.rosterTeamMap?.get(teamName)?.players || [])
        .find(player => normalizeDiscordPlayerId(player?.discordId) !== discordId) || null;
      return {
        year,
        teamName,
        partnerName: partner?.playerName || "",
        partnerDiscordId: normalizeDiscordPlayerId(partner?.discordId),
        groupName: teamData.groupEntry?.group?.name || "",
        standing: teamData.groupEntry?.standing || null,
        placement: buildWorldCupTeamPlacement(data, teamName),
        groupMatches: teamData.groupMatches
          .map(match => buildWorldCupPerspectiveResult(match, teamName, "Group Stage"))
          .filter(Boolean),
        bracketMatches: teamData.bracketMatches
          .map(match => buildWorldCupPerspectiveResult(match, teamName, "Bracket Stage"))
          .filter(Boolean),
      };
    });
  }));

  const entries = loadedYears.flatMap((result) => result.status === "fulfilled" ? result.value : [])
    .sort((left, right) => Number(right.year) - Number(left.year));

  const partnerIds = entries.map(entry => entry.partnerDiscordId).filter(Boolean);
  try{
    const membersById = await loadDiscordMembersByIds(partnerIds);
    return entries.map(entry => ({
      ...entry,
      partnerMember: membersById.get(normalizeDiscordPlayerId(entry.partnerDiscordId)) || null,
    }));
  }catch(error){
    console.error("Unable to load World Cup partner member data", error);
    return entries;
  }
}

function renderNoptationalPlayerTable(player){
  const state = player.cutCourse ? "cut" : player.countedCount ? "active" : "no-scores";
  const rankText = state === "cut" ? "Cut" : state === "no-scores" ? "-" : String(player.rank ?? "-");
  const totalText = player.countedCount ? formatNoptationalScore(player.total) : "-";
  const scoreCells = NOPTATIONAL_SCORE_COLUMNS.map((scoreColumn) => {
    const value = player.row?.[scoreColumn.column] ?? "";
    return `<td title="${escapeHtml(scoreColumn.title)}">${escapeHtml(formatNoptationalScore(value))}</td>`;
  }).join("");

  const table = document.createElement("div");
  table.className = "tournament-history";
  table.innerHTML = `
    <h3 class="tournament-title"><a href="${escapeHtml(tournamentPageUrl("noptational"))}">Noptational <span class="tournament-date">(JUN 2026)</span></a></h3>
    <div class="tournament-table-wrap">
      <table class="tournament-table site-table noptational-player-table">
        <thead>
          <tr>
            <th rowspan="2">Rank</th>
            <th rowspan="2">Total</th>
            ${NOPTATIONAL_COURSES.map(course => `<th colspan="${course.columns.length}">${escapeHtml(course.name)}</th>`).join("")}
          </tr>
          <tr>
            ${NOPTATIONAL_COURSES.map(course => course.columns.map((column, index) => `<th>${index + 1}</th>`).join("")).join("")}
          </tr>
        </thead>
        <tbody>
          <tr class="${state === "cut" ? "is-cut" : state === "no-scores" ? "is-no-scores" : ""}">
            <td>${escapeHtml(rankText)}</td>
            <td>${escapeHtml(totalText)}</td>
            ${scoreCells}
          </tr>
        </tbody>
      </table>
    </div>
  `;
  return table;
}

function renderTournamentOpponentLink({ name, discordId, member = null, seed = "" } = {}){
  const fallbackName = String(name || "TBD").trim() || "TBD";
  const displayName = member ? displayNameFor(member) : fallbackName;
  const avatarUrl = member ? avatarUrlFor(member) : "/logos/golf.png";
  const safeDisplayName = escapeHtml(displayName);
  const inner = `
    ${seed ? `<span class="tournament-opponent-seed">${escapeHtml(seed)}</span>` : ""}
    <img class="tournament-opponent-avatar" src="${escapeHtml(avatarUrl)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
    <span class="tournament-opponent-name">${safeDisplayName}</span>
  `;
  if(discordId){
    return `<a class="tournament-opponent-link" href="/player.html?id=${encodeURIComponent(discordId)}" aria-label="View ${safeDisplayName}'s player page">${inner}</a>`;
  }
  return `<span class="tournament-opponent-link">${inner}</span>`;
}

function renderLightningCupMetaChips(summary){
  if(!summary?.regionName && summary?.seed == null) return null;

  const row = document.createElement("div");
  row.className = "lightningcup-card-head lightningcup-meta-chips";

  if(summary.regionName){
    const regionChip = document.createElement("a");
    regionChip.className = "lightningcup-region-chip";
    regionChip.href = summary.regionUrl || tournamentPageUrl("lightningcup");
    regionChip.textContent = `${summary.regionName} Region`;
    regionChip.setAttribute("aria-label", `View ${summary.regionName} Region results`);
    regionChip.style.setProperty("--lightningcup-region-rgb", summary.regionAccentRgb || "125,211,252");
    row.appendChild(regionChip);
  }

  if(summary.seed != null){
    const seedChip = document.createElement("span");
    seedChip.className = "lightningcup-seed-chip";
    seedChip.textContent = `${summary.seed} Seed`;
    row.appendChild(seedChip);
  }

  return row;
}

function renderLightningCupResults(results){
  const container = document.createElement("div");
  container.className = "tournament-history lightningcup-history";

  const title = document.createElement("h3");
  title.className = "tournament-title";
  const titleText = document.createElement("a");
  titleText.href = tournamentPageUrl("lightningcup");
  titleText.append(document.createTextNode("Lightning Cup "));
  const titleDate = document.createElement("span");
  titleDate.className = "tournament-date";
  titleDate.textContent = "(APR 2026)";
  titleText.appendChild(titleDate);
  title.appendChild(titleText);

  const metaChips = renderLightningCupMetaChips(results?.lightningCupSummary || null);

  const tableWrap = document.createElement("div");
  tableWrap.className = "lightningcup-results-wrap";

  const tableScroll = document.createElement("div");
  tableScroll.className = "lightningcup-table-scroll";

  const table = document.createElement("table");
  table.className = "worldopen-results-table site-table lightningcup-results-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  ["Round", "Opponent", "Result"].forEach((label) => {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  const tbody = document.createElement("tbody");
  results.forEach((result) => {
    const row = document.createElement("tr");
    row.className = `is-${result.result.outcome}`;

    const roundCell = document.createElement("td");
    roundCell.className = "worldopen-round-cell lightningcup-result-round";
    roundCell.textContent = result.round;

    const opponentCell = document.createElement("td");
    opponentCell.className = "worldopen-opponent-cell";

    opponentCell.innerHTML = renderTournamentOpponentLink({
      name: result.result.opponent,
      discordId: result.result.opponentDiscordId,
      member: result.result.opponentMember,
      seed: result.result.opponentSeed,
    });

    const resultCell = document.createElement("td");
    resultCell.className = "worldopen-result-cell";
    const resultPill = document.createElement("a");
    resultPill.className = `worldopen-result-pill lightningcup-result-score is-${result.result.outcome}`;
    resultPill.href = result.matchUrl || "/lightningcup/match/";
    resultPill.setAttribute("aria-label", `View Lightning Cup ${result.round} match`);
    resultPill.textContent = result.result.result;
    resultCell.appendChild(resultPill);

    row.append(roundCell, opponentCell, resultCell);
    tbody.appendChild(row);
  });

  table.append(thead, tbody);
  tableScroll.appendChild(table);
  if(metaChips) tableWrap.appendChild(metaChips);
  tableWrap.appendChild(tableScroll);
  container.append(title);
  container.appendChild(tableWrap);
  return container;
}

function renderWorldOpenResults(results){
  const container = document.createElement("div");
  container.className = "tournament-history worldopen-history";

  const title = document.createElement("h3");
  title.className = "tournament-title";
  const titleText = document.createElement("a");
  titleText.href = tournamentPageUrl("worldopen");
  titleText.append(document.createTextNode("World Open "));
  const titleDate = document.createElement("span");
  titleDate.className = "tournament-date";
  titleDate.textContent = "(JAN 2026)";
  titleText.appendChild(titleDate);
  title.appendChild(titleText);

  const tableWrap = document.createElement("div");
  tableWrap.className = "worldopen-results-wrap";

  const table = document.createElement("table");
  table.className = "worldopen-results-table site-table";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  ["Round", "Opponent", "Result"].forEach((label) => {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  const tbody = document.createElement("tbody");
  results.forEach((result) => {
    const row = document.createElement("tr");
    row.className = `is-${result.outcome}`;

    const roundCell = document.createElement("td");
    roundCell.className = "worldopen-round-cell";
    roundCell.textContent = result.round;

    const opponentCell = document.createElement("td");
    opponentCell.className = "worldopen-opponent-cell";
    opponentCell.innerHTML = renderTournamentOpponentLink({
      name: result.opponent,
      discordId: result.opponentDiscordId,
      member: result.opponentMember,
    });

    const resultCell = document.createElement("td");
    resultCell.className = "worldopen-result-cell";
    const resultPill = document.createElement("span");
    resultPill.className = `worldopen-result-pill is-${result.outcome}`;
    resultPill.textContent = formatMatchResultChipText(result.outcome, result.resultLabel, result.score);
    resultCell.appendChild(resultPill);

    row.append(roundCell, opponentCell, resultCell);
    tbody.appendChild(row);
  });

  table.append(thead, tbody);
  tableWrap.appendChild(table);
  container.append(title, tableWrap);
  return container;
}

function renderWorldCupRows(matches){
  if(!matches.length){
    return `
      <tr class="is-pending">
        <td colspan="3" class="worldcup-empty-cell">No matches found.</td>
      </tr>
    `;
  }

  return matches.map((result) => {
    const outcome = String(result.outcome || "").toLowerCase();
    const resultCellHtml = outcome === "bye"
      ? ""
      : `<span class="worldcup-result-pill is-${escapeHtml(result.outcome)}">${escapeHtml(formatMatchResultChipText(result.outcome, result.resultLabel, result.score))}</span>`;
    return `
    <tr class="is-${escapeHtml(result.outcome)}">
      <td class="worldcup-round-cell">${escapeHtml(result.round || result.stage || "-")}</td>
      <td class="worldcup-opponent-cell">${renderWorldCupTeamLabel(result.opponent)}</td>
      <td class="worldcup-result-cell">${resultCellHtml}</td>
    </tr>
  `;
  }).join("");
}

function renderWorldCupPartnerChip(entry){
  const partnerName = String(entry?.partnerName || "").trim();
  if(!partnerName) return "";
  const member = entry?.partnerMember || null;
  const displayName = displayNameFor(member || { display_name: partnerName });
  const avatarUrl = avatarUrlFor(member);
  const inner = `
    <span class="worldcup-partner-label">Partner</span>
    <img class="worldcup-partner-avatar" src="${escapeHtml(avatarUrl)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
    <span class="worldcup-partner-name">${escapeHtml(displayName)}</span>
  `;
  if(entry?.partnerDiscordId){
    return `<a class="worldcup-partner-chip" href="/player.html?id=${encodeURIComponent(entry.partnerDiscordId)}" aria-label="View ${escapeHtml(displayName)}'s player page">${inner}</a>`;
  }
  return `<span class="worldcup-partner-chip">${inner}</span>`;
}

function renderWorldCupResults(entries){
  const container = document.createElement("div");
  container.className = "tournament-history worldcup-history";

  entries.forEach((entry) => {
    const block = document.createElement("section");
    block.className = "worldcup-entry";
    const standingText = entry.standing
      ? `${entry.groupName || "Group"}: #${entry.standing.rank}, ${entry.standing.points || "-"} pts, ${entry.standing.record || "-"}`
      : entry.groupName || "";
    const placementText = entry.placement?.sectionLabel || "";
    const placementRank = Number(entry.placement?.rank);
    const placementClass = placementRank === 0
      ? " is-gold"
      : placementRank === 1
        ? " is-silver"
        : placementRank === 2
          ? " is-bronze"
          : "";
    const partnerChip = renderWorldCupPartnerChip(entry);
    block.innerHTML = `
      <div class="worldcup-results-wrap">
        <div class="worldcup-card-head">
          <a class="worldcup-year-chip" href="${escapeHtml(worldCupPageUrl(entry.year))}" aria-label="View World Cup ${escapeHtml(entry.year)}">${escapeHtml(entry.year)}</a>
          <span class="worldcup-team-chip">${renderWorldCupTeamLabel(entry.teamName, "-")}</span>
          ${partnerChip}
        </div>
        <div class="worldcup-stage-label">
          <span>Group Stage</span>
          ${standingText ? `<span class="worldcup-standing-chip">${escapeHtml(standingText)}</span>` : ""}
        </div>
        <table class="worldcup-results-table site-table">
          <thead>
            <tr><th>Round</th><th>Opponent</th><th>Result</th></tr>
          </thead>
          <tbody>${renderWorldCupRows(entry.groupMatches || [])}</tbody>
        </table>
        <div class="worldcup-stage-label">
          <span>Bracket Stage</span>
          ${placementText ? `<span class="worldcup-standing-chip${placementClass}">${escapeHtml(placementText)}</span>` : ""}
        </div>
        <table class="worldcup-results-table site-table">
          <thead>
            <tr><th>Round</th><th>Opponent</th><th>Result</th></tr>
          </thead>
          <tbody>${renderWorldCupRows(entry.bracketMatches || [])}</tbody>
        </table>
      </div>
    `;
    container.appendChild(block);
  });

  return container;
}

function renderSuperLeagueOpponent(result, discordIdByName, memberByDiscordId){
  const opponent = String(result?.opponent || "TBD").trim();
  const qfClass = isSuperLeagueQfPlayerName(opponent) ? " qf-player" : "";
  const discordId = discordIdByName?.get(normalizeSuperLeagueNameKey(opponent)) || "";
  const member = discordId ? memberByDiscordId?.get(normalizeDiscordPlayerId(discordId)) : null;
  const displayName = member ? displayNameFor(member) : opponent || "TBD";
  const avatarUrl = member ? avatarUrlFor(member) : "/logos/golf.png";
  const inner = `
    <img class="superleague-opponent-avatar" src="${escapeHtml(avatarUrl)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
    <span class="superleague-opponent-name">${escapeHtml(displayName)}</span>
  `;
  if(discordId && !/^TBD$/i.test(opponent) && !isSuperLeagueQfPlayerName(opponent)){
    return `<a class="superleague-opponent-link${qfClass}" href="/player.html?id=${encodeURIComponent(discordId)}" aria-label="View ${escapeHtml(displayName)}'s player page">${inner}</a>`;
  }
  return `<span class="superleague-opponent-link${qfClass}">${inner}</span>`;
}

function renderSuperLeagueWeeklyRow(row, discordIdByName, memberByDiscordId){
  if(row.section){
    return `<tr class="weekly-section-row"><td colspan="6">${escapeHtml(row.section)}</td></tr>`;
  }

  if(!row.result){
    return `
      <tr>
        <td class="weekly-col-week">${escapeHtml(row.label)}</td>
        <td class="weekly-col-opponent"><span class="superleague-opponent-link"><span class="superleague-opponent-name">-</span></span></td>
        <td class="weekly-col-result"><span class="superleague-result-pill is-pending">-</span></td>
        <td class="weekly-col-round"><span class="score-dash">-</span></td>
        <td class="weekly-col-round"><span class="score-dash">-</span></td>
        <td class="weekly-col-round"><span class="score-dash">-</span></td>
      </tr>
    `;
  }

  return `
    <tr>
      <td class="weekly-col-week">${escapeHtml(row.label)}</td>
      <td class="weekly-col-opponent">${renderSuperLeagueOpponent(row.result, discordIdByName, memberByDiscordId)}</td>
      <td class="weekly-col-result">${row.result.resultHtml}</td>
      <td class="weekly-col-round">${formatSuperLeagueRoundPair(row.result.roundCells[0])}</td>
      <td class="weekly-col-round">${formatSuperLeagueRoundPair(row.result.roundCells[1])}</td>
      <td class="weekly-col-round">${formatSuperLeagueRoundPair(row.result.roundCells[2])}</td>
    </tr>
  `;
}

function renderSuperLeaguePlayerPanel(data){
  const panel = document.createElement("div");
  panel.className = "superleague-history";
  panel.innerHTML = `
    <div class="superleague-player-panel">
      <div class="superleague-player-head">
        <h3 class="superleague-player-name">${escapeHtml(superLeagueSeasonLabel())}</h3>
        <span class="superleague-player-divider" aria-hidden="true">|</span>
        <p class="superleague-player-division ${escapeHtml(data.divisionClass)}">${escapeHtml(data.divisionTitle)}</p>
      </div>
      <div class="superleague-player-meta">
        <div class="superleague-player-meta-cell">
          <p class="superleague-player-meta-label">Rank</p>
          <p class="superleague-player-meta-value">${escapeHtml(data.stats?.rank || "-")}</p>
        </div>
        <div class="superleague-player-meta-cell">
          <p class="superleague-player-meta-label">W-L</p>
          <p class="superleague-player-meta-value">${escapeHtml(data.stats?.matches || "-")}</p>
        </div>
        <div class="superleague-player-meta-cell">
          <p class="superleague-player-meta-label">Rounds</p>
          <p class="superleague-player-meta-value">${escapeHtml(data.stats?.games || "-")}</p>
        </div>
        <div class="superleague-player-meta-cell">
          <p class="superleague-player-meta-label">Diff.</p>
          <p class="superleague-player-meta-value">${escapeHtml(data.stats?.diff || "-")}</p>
        </div>
      </div>
      <div class="superleague-weekly-wrap">
        <table class="superleague-weekly site-table">
          <thead>
            <tr>
              <th class="weekly-col-week">Week</th>
              <th class="weekly-col-opponent">Opponent</th>
              <th class="weekly-col-result">Result</th>
              <th class="weekly-col-round">R1</th>
              <th class="weekly-col-round">R2</th>
              <th class="weekly-col-round">R3</th>
            </tr>
          </thead>
          <tbody>
            ${(data.rows || []).map((row) => renderSuperLeagueWeeklyRow(row, data.discordIdByName, data.memberByDiscordId)).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
  return panel;
}

function createProfileSummary(label){
  const summary = document.createElement("summary");
  summary.className = "proleague-summary site-panel-heading is-split";
  summary.innerHTML = `
    <span class="proleague-summary-title">
      <span>${escapeHtml(label)}</span>
      <span class="proleague-summary-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" focusable="false">
          <path d="m6 9 6 6 6-6"></path>
        </svg>
      </span>
    </span>
  `;
  return summary;
}

function isProLeagueStagedSeason(season){
  return Number(season) >= 6;
}

function proLeagueSheetNameForPeriod(season, stage){
  const seasonNumber = Number(season);
  if(!isProLeagueStagedSeason(seasonNumber)) return `Season ${seasonNumber}`;
  if(stage === "championship") return `Season ${seasonNumber}, Championship`;
  return `Season ${seasonNumber}, Stage ${Number(stage)}`;
}

function proLeaguePeriodConfig(season, stage){
  const seasonNumber = Number(season);
  if(!isProLeagueStagedSeason(seasonNumber)){
    const legacy = PROLEAGUE_LEGACY_SEASON_CONFIG[seasonNumber];
    return legacy ? { sheet: legacy.sheet, rosters: legacy.rosters, teamRank: legacy.teamRank } : null;
  }
  if(stage === "championship"){
    return { sheet: proLeagueSheetNameForPeriod(seasonNumber, "championship") };
  }
  return {
    sheet: proLeagueSheetNameForPeriod(seasonNumber, stage),
    rosters: PROLEAGUE_STAGED_FORMAT.rosters,
    teamRank: PROLEAGUE_STAGED_FORMAT.teamRank,
  };
}

function proLeagueNormalizeStandings(rows){
  return (rows || [])
    .filter(proLeagueRowHasAnyValue)
    .map((row) => {
      const arr = Array.isArray(row) ? row : [];
      const rank = arr[0];
      const name = arr.length >= 2 ? arr[arr.length - 2] : "";
      const score = arr.length >= 1 ? arr[arr.length - 1] : "";
      if(!rank || !name) return null;
      return {
        rank: Number(rank),
        name: String(name).trim(),
        score: String(score ?? "").trim() !== "" ? Number(score) : null,
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.rank - right.rank);
}

function pickProLeagueTop3RoundIndices(rounds){
  const played = (rounds || [])
    .map((value, index) => ({ value, index }))
    .filter(item => item.value !== null && item.value !== undefined && Number.isFinite(item.value));
  if(!played.length) return new Set();

  const chosen = played.map(item => item.value).slice().sort((a, b) => a - b).slice(0, Math.min(3, played.length));
  const needed = new Map();
  for(const value of chosen) needed.set(value, (needed.get(value) || 0) + 1);

  const picked = new Set();
  for(const item of played){
    const remaining = needed.get(item.value) || 0;
    if(remaining > 0){
      picked.add(item.index);
      needed.set(item.value, remaining - 1);
    }
    if(picked.size >= chosen.length) break;
  }
  return picked;
}

function parseProLeagueTeamRosters(values){
  const cleaned = (values || []).filter(proLeagueRowHasAnyValue);
  const byPlayer = new Map();
  const playerTeamByName = new Map();
  if(!cleaned.length) return { byPlayer, playerTeamByName };

  const rows = cleaned.slice(1);
  for(let i = 0; i < rows.length; i += 5){
    const teamName = String(rows[i]?.[2] ?? "").trim();
    if(!teamName) continue;

    const playerRows = [rows[i + 1], rows[i + 2], rows[i + 3], rows[i + 4]].filter(Boolean);
    for(const playerRow of playerRows){
      const name = String(playerRow?.[2] ?? "").trim();
      if(!name) continue;
      const stat = {
        name,
        stageScore: proLeagueToNum(playerRow?.[3]),
        best: [proLeagueToNum(playerRow?.[4]), proLeagueToNum(playerRow?.[5]), proLeagueToNum(playerRow?.[6])],
        weekTotals: [proLeagueToNum(playerRow?.[7]), proLeagueToNum(playerRow?.[8]), proLeagueToNum(playerRow?.[9]), proLeagueToNum(playerRow?.[10])],
        rounds: Array.from({ length: 8 }, (_, index) => proLeagueToNum(playerRow?.[11 + index])),
      };
      byPlayer.set(name, stat);
      playerTeamByName.set(name, teamName);
    }
  }
  return { byPlayer, playerTeamByName };
}

function parseProLeagueLookupStats(values){
  const cleaned = (values || []).filter(proLeagueRowHasAnyValue);
  const byPlayer = new Map();
  if(!cleaned.length) return byPlayer;

  for(const row of cleaned.slice(1)){
    const name = String(row?.[2] ?? "").trim();
    if(!name) continue;
    const overallRank = proLeagueToNum(row?.[0]);
    if(overallRank === null) continue;
    byPlayer.set(name, {
      name,
      stageScore: proLeagueToNum(row?.[3]),
      best: [proLeagueToNum(row?.[4]), proLeagueToNum(row?.[5]), proLeagueToNum(row?.[6])],
      weekTotals: [proLeagueToNum(row?.[7]), proLeagueToNum(row?.[8]), proLeagueToNum(row?.[9]), proLeagueToNum(row?.[10])],
      rounds: Array.from({ length: 8 }, (_, index) => proLeagueToNum(row?.[11 + index])),
    });
  }
  return byPlayer;
}

function parseProLeagueChampionshipRoster(values){
  const cleaned = values || [];
  const teams = [];
  const rows = cleaned.slice(1);
  for(let i = 0; i < rows.length; i += 5){
    const teamName = String(rows[i]?.[0] ?? "").trim();
    const players = [];
    for(let k = 1; k <= 4; k += 1){
      players.push({ name: String(rows[i + k]?.[0] ?? "").trim() });
    }
    if(teamName) teams.push({ name: teamName, players });
  }
  return teams;
}

function parseProLeagueManualFinals(block){
  const pick = (index) => {
    const row = block?.[index] || [];
    return { team: String(row?.[0] ?? "").trim(), score: proLeagueToNum(row?.[1]) };
  };
  const top = pick(0);
  const bottom = pick(1);
  return { t1: top.team, s1: top.score, t2: bottom.team, s2: bottom.score };
}

function parseProLeagueManualSemis(block){
  const pick = (index) => String(block?.[index]?.[0] ?? "").trim();
  return { s1: pick(0), s2: pick(4), s3: pick(6), s4: pick(2) };
}

function proLeaguePeriodKey(season, stage){
  if(!isProLeagueStagedSeason(season)) return `S${season}`;
  return `S${season}-${stage === "championship" ? "championship" : `stage${stage}`}`;
}

async function getProLeaguePeriodHistoryData(season, stage){
  const key = proLeaguePeriodKey(season, stage);
  if(proLeaguePeriodCache.has(key)) return proLeaguePeriodCache.get(key);

  const config = proLeaguePeriodConfig(season, stage);
  if(!config || !config.rosters || !config.teamRank) throw new Error("Unknown Pro League season/stage.");
  const sheet = config.sheet;

  const [teamRows, rosterRows, lookupRows, playerRows] = await Promise.all([
    readProLeagueRange(`'${sheet}'!${config.teamRank}`),
    readProLeagueRange(`'${sheet}'!${config.rosters}`),
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_LOOKUP_RANGE_A1}`),
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_PLAYER_STANDINGS_A1}`),
  ]);

  const teamList = proLeagueNormalizeStandings(teamRows);
  const playerList = proLeagueNormalizeStandings(playerRows);
  const parsed = parseProLeagueTeamRosters(rosterRows);
  const lookupMap = parseProLeagueLookupStats(lookupRows);
  const playerStatsMap = new Map();
  for(const [name, stat] of lookupMap.entries()) playerStatsMap.set(name, stat);
  for(const [name, stat] of parsed.byPlayer.entries()) playerStatsMap.set(name, stat);

  const data = {
    teamMap: new Map(teamList.map(team => [team.name, team])),
    playerMap: new Map(playerList.map(player => [player.name, player])),
    playerToTeam: parsed.playerTeamByName,
    playerStatsMap,
  };
  proLeaguePeriodCache.set(key, data);
  return data;
}

async function getProLeagueChampionshipData(season){
  const seasonNumber = Number(season);
  const key = `S${seasonNumber}-championship`;
  if(proLeagueChampCache.has(key)) return proLeagueChampCache.get(key);

  const sheet = proLeagueSheetNameForPeriod(seasonNumber, "championship");
  const [rosterRows, semisBlock, finalsTopRows, finalsBottomRows, championCell] = await Promise.all([
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_CH_ROSTER}`).catch(() => []),
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_CH_SEMIS_BLOCK}`).catch(() => []),
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_CH_FINALS_TOP}`).catch(() => []),
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_CH_FINALS_BOTTOM}`).catch(() => []),
    readProLeagueRange(`'${sheet}'!${PROLEAGUE_CH_CHAMPION_CELL}`).catch(() => []),
  ]);

  const data = {
    rosterTeams: parseProLeagueChampionshipRoster(rosterRows),
    semis: parseProLeagueManualSemis(semisBlock),
    finals: parseProLeagueManualFinals([...(finalsTopRows || []), ...(finalsBottomRows || [])]),
    championName: String(championCell?.[0]?.[0] ?? "").trim(),
  };
  proLeagueChampCache.set(key, data);
  return data;
}

function configuredProLeagueStageLimit(stage){
  const cleanStage = String(stage ?? "").trim().toLowerCase();
  if(cleanStage === "championship") return 3;
  const numericStage = Number(stage);
  if(!Number.isFinite(numericStage)) return 1;
  return Math.max(1, Math.min(3, numericStage));
}

function initializeProLeaguePeriodsFromConfig(){
  proLeagueStageDataBySeason = new Map();

  const configuredSeason = Number(SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON);
  const configuredStage = SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE;

  if(Number.isFinite(configuredSeason) && configuredSeason >= 6){
    proLeagueCurrentSeason = configuredSeason;
    proLeagueCurrentStage = configuredStage;
  }else if(Number.isFinite(configuredSeason) && configuredSeason >= 1){
    proLeagueCurrentSeason = configuredSeason;
    proLeagueCurrentStage = 1;
  }else{
    proLeagueCurrentSeason = 5;
    proLeagueCurrentStage = 1;
  }

  const manualSeason = PROLEAGUE_MANUAL_INITIAL_PERIOD?.enabled ? Number(PROLEAGUE_MANUAL_INITIAL_PERIOD.season) : NaN;
  const maxSeason = Math.max(proLeagueCurrentSeason, 5, Number.isFinite(manualSeason) ? manualSeason : 0);
  proLeagueAvailableSeasons = Array.from({ length: maxSeason }, (_, index) => index + 1);

  for(let season = 6; season <= maxSeason; season += 1){
    const stageLimit = season === proLeagueCurrentSeason
      ? configuredProLeagueStageLimit(proLeagueCurrentStage)
      : 3;
    proLeagueStageDataBySeason.set(season, stageLimit);
  }
}

function configuredProLeaguePeriodsForProfile(){
  initializeProLeaguePeriodsFromConfig();
  const periods = [];
  const currentSeason = Number(proLeagueCurrentSeason);
  const currentStage = String(proLeagueCurrentStage ?? "").trim().toLowerCase();

  proLeagueAvailableSeasons
    .filter(season => Number(season) <= currentSeason)
    .forEach((season) => {
      if(!isProLeagueStagedSeason(season)){
        periods.push({ season, stage: null });
        return;
      }

      const stageLimit = proLeagueStageDataBySeason.get(season) || 1;
      for(let stage = 1; stage <= stageLimit; stage += 1){
        periods.push({ season, stage });
      }

      if(season < currentSeason || currentStage === "championship"){
        periods.push({ season, stage: "championship" });
      }
    });

  return periods;
}

function findProLeagueMapValueByAlias(map, aliasKeys){
  for(const [name, value] of map.entries()){
    if(aliasKeys.has(proLeagueAliasKey(name))) return value;
  }
  return null;
}

function findProLeagueChampionshipRosterTeam(championshipData, aliasKeys){
  return (championshipData.rosterTeams || []).find(team =>
    (team.players || []).some(player => aliasKeys.has(proLeagueAliasKey(player?.name)))
  ) || null;
}

async function loadProLeagueAliases(discordId){
  const { data, error } = await profileData
    .from("player_league_aliases")
    .select("league_player_name")
    .eq("league_key", "shotgun_pro_league")
    .eq("discord_user_id", discordId)
    .eq("active", true)
    .order("league_player_name", { ascending: true });

  if(error){
    console.error("Unable to load Pro League aliases", error);
    return [];
  }
  return [...new Set((data || []).map(row => String(row?.league_player_name || "").trim()).filter(Boolean))];
}

async function loadProLeagueSummariesForAliases(aliasNames){
  const aliases = (aliasNames || []).map(name => String(name || "").trim()).filter(Boolean);
  if(!aliases.length) return [];
  const aliasKeys = new Set(aliases.map(proLeagueAliasKey).filter(Boolean));

  const periods = configuredProLeaguePeriodsForProfile();

  const summaries = [];
  const loadErrors = [];
  for(const period of periods){
    const isChampionship = period.stage === "championship";
    if(isChampionship && isProLeagueStagedSeason(period.season)){
      const championshipData = await getProLeagueChampionshipData(period.season).catch((error) => {
        loadErrors.push(error);
        return null;
      });
      if(!championshipData?.championName) continue;
      const rosterTeam = findProLeagueChampionshipRosterTeam(championshipData, aliasKeys);
      if(!rosterTeam) continue;

      const finalsTeams = new Set([championshipData.finals?.t1, championshipData.finals?.t2].filter(Boolean));
      const rosterName = String(rosterTeam.name || "").trim();
      const championName = String(championshipData.championName || "").trim();
      let champResult = "semi-finalist";
      if(finalsTeams.has(rosterName)) champResult = "runner-up";
      if(rosterName && championName && rosterName === championName) champResult = "champion";

      summaries.push({
        season: period.season,
        stage: "championship",
        teamName: rosterTeam.name || null,
        teamRank: null,
        teamScore: null,
        playerRank: null,
        playerScore: null,
        stats: null,
        isChampionship: true,
        champResult,
      });
      continue;
    }

    const data = await getProLeaguePeriodHistoryData(period.season, period.stage).catch((error) => {
      loadErrors.push(error);
      return null;
    });
    if(!data) continue;

    const teamName = findProLeagueMapValueByAlias(data.playerToTeam, aliasKeys) || null;
    const teamStanding = teamName ? (data.teamMap.get(teamName) || null) : null;
    const playerStanding = findProLeagueMapValueByAlias(data.playerMap, aliasKeys);
    const stats = findProLeagueMapValueByAlias(data.playerStatsMap, aliasKeys);
    if(!teamName && !playerStanding && !stats) continue;

    summaries.push({
      season: period.season,
      stage: period.stage,
      teamName,
      teamRank: teamStanding?.rank ?? null,
      teamScore: teamStanding?.score ?? null,
      playerRank: playerStanding?.rank ?? null,
      playerScore: (playerStanding?.score ?? stats?.stageScore) ?? null,
      stats: stats || null,
      isChampionship: false,
    });
  }
  if(!summaries.length && loadErrors.length){
    throw loadErrors[0];
  }
  return summaries;
}

function proLeagueStageWeight(stage){
  if(stage === "championship") return 4;
  if(stage === null || stage === undefined) return 4;
  const number = Number(stage);
  return Number.isFinite(number) ? number : 0;
}

function proLeagueStageHeaderText(season, stage){
  const seasonNumber = Number(season);
  if(!isProLeagueStagedSeason(seasonNumber)) return "Season";
  if(stage === "championship") return "Championship";
  return `Stage ${Number(stage)}`;
}

function renderProLeagueRoundsTable(stats){
  const rounds = stats?.rounds || [];
  const highlightIdx = pickProLeagueTop3RoundIndices(rounds);
  const table = document.createElement("table");
  table.className = "stage-rounds site-table";
  table.innerHTML = `
    <thead>
      <tr>
        <th>1-1</th><th class="sep-right">1-2</th>
        <th>2-1</th><th class="sep-right">2-2</th>
        <th>3-1</th><th class="sep-right">3-2</th>
        <th>4-1</th><th>4-2</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        ${Array.from({ length: 8 }, (_, index) => {
          const isSep = index === 1 || index === 3 || index === 5;
          const className = `${highlightIdx.has(index) ? "counted" : ""} ${isSep ? "sep-right" : ""}`.trim();
          return `<td class="${className}">${escapeHtml(proLeagueFmtScore(rounds[index] ?? null))}</td>`;
        }).join("")}
      </tr>
    </tbody>
  `;
  return table;
}

function renderProLeagueSeasonPerformance(summaries){
  const container = document.createElement("div");
  container.className = "proleague-history";
  container.innerHTML = `<div class="season-title">Season Performance</div>`;

  const bySeason = new Map();
  for(const summary of summaries || []){
    if(!bySeason.has(summary.season)) bySeason.set(summary.season, []);
    bySeason.get(summary.season).push(summary);
  }

  const seasons = [...bySeason.keys()].sort((a, b) => b - a);
  for(const season of seasons){
    const box = document.createElement("div");
    box.className = "season-entry";

    const head = document.createElement("div");
    head.className = "season-entry-head";
    head.innerHTML = `<div class="season-entry-name"><a href="${escapeHtml(proLeaguePageUrl(season))}">${escapeHtml(`Season ${season}`)}</a></div>`;
    box.appendChild(head);

    const entries = bySeason.get(season).slice().sort((a, b) => proLeagueStageWeight(b.stage) - proLeagueStageWeight(a.stage));
    for(const entry of entries){
      const stageBlock = document.createElement("div");
      stageBlock.className = "stage-block";

      if(isProLeagueStagedSeason(season)){
        const stageHeader = document.createElement("div");
        stageHeader.className = "stage-header";
        const stageLink = document.createElement("a");
        stageLink.href = proLeaguePageUrl(season, entry.stage);
        stageLink.textContent = proLeagueStageHeaderText(season, entry.stage);
        stageHeader.appendChild(stageLink);
        stageBlock.appendChild(stageHeader);
      }

      const teamRow = document.createElement("div");
      teamRow.className = "btn-row";

      if(entry.teamName){
        const style = proLeagueTeamStyle(entry.teamName) || {};
        const teamChip = document.createElement("div");
        teamChip.className = "chip team";
        teamChip.style.setProperty("--team-bg", style.bg || "rgba(255,255,255,0.06)");
        teamChip.style.setProperty("--team-fg", style.fg || "rgba(255,255,255,0.92)");
        teamChip.textContent = String(entry.teamName).toUpperCase();
        teamRow.appendChild(teamChip);
      }else{
        const soloChip = document.createElement("div");
        soloChip.className = "chip solo";
        soloChip.textContent = "SOLO PLAYER";
        teamRow.appendChild(soloChip);
      }

      if(!entry.isChampionship){
        if(entry.teamRank != null){
          const rankChip = document.createElement("div");
          rankChip.className = `chip rank ${proLeagueRankClass(entry.teamRank)}`.trim();
          rankChip.textContent = `#${entry.teamRank} TEAM`;
          teamRow.appendChild(rankChip);
        }
        if(entry.teamScore != null){
          const scoreChip = document.createElement("div");
          scoreChip.className = "chip score";
          scoreChip.textContent = proLeagueFmtScore(entry.teamScore);
          teamRow.appendChild(scoreChip);
        }
      }else if(entry.champResult){
        const champChip = document.createElement("div");
        const champClass = entry.champResult === "champion" ? "gold" : entry.champResult === "runner-up" ? "silver" : "blue";
        champChip.className = `chip rank ${champClass}`.trim();
        champChip.textContent = String(entry.champResult).toUpperCase();
        teamRow.appendChild(champChip);
      }
      stageBlock.appendChild(teamRow);

      if(!entry.isChampionship){
        const playerRow = document.createElement("div");
        playerRow.className = "btn-row";
        if(entry.playerRank != null){
          const rankChip = document.createElement("div");
          rankChip.className = `chip rank ${proLeagueRankClass(entry.playerRank)}`.trim();
          rankChip.textContent = `#${entry.playerRank} OVERALL`;
          playerRow.appendChild(rankChip);
        }
        if(entry.playerScore != null){
          const scoreChip = document.createElement("div");
          scoreChip.className = "chip score";
          scoreChip.textContent = proLeagueFmtScore(entry.playerScore);
          playerRow.appendChild(scoreChip);
        }
        if(playerRow.children.length) stageBlock.appendChild(playerRow);
      }

      if(!entry.isChampionship && entry.stats && Array.isArray(entry.stats.rounds)){
        stageBlock.appendChild(renderProLeagueRoundsTable(entry.stats));
      }

      box.appendChild(stageBlock);
    }

    container.appendChild(box);
  }
  return container;
}

function renderProLeagueSection(aliasNames){
  if(!aliasNames.length) return null;

  const section = document.createElement("section");
  section.className = "profile-section site-panel profile-league-panel proleague-section";

  const details = document.createElement("details");
  details.className = "proleague-details";

  const summary = createProfileSummary("Shotgun Pro League");

  const content = document.createElement("div");
  content.className = "proleague-content";
  content.innerHTML = `<div class="proleague-loading">Loading Shotgun Pro League data...</div>`;

  details.append(summary, content);
  section.appendChild(details);

  let loaded = false;
  details.addEventListener("toggle", async () => {
    if(!details.open || loaded) return;
    loaded = true;
    try{
      const summaries = await loadProLeagueSummariesForAliases(aliasNames);
      content.innerHTML = "";
      if(!summaries.length){
        content.innerHTML = `<p class="profile-muted proleague-empty">No Shotgun Pro League history found.</p>`;
        return;
      }
      content.appendChild(renderProLeagueSeasonPerformance(summaries));
    }catch(error){
      console.error("Unable to load Pro League player history", error);
      content.innerHTML = `<div class="proleague-error">Unable to load Shotgun Pro League data.</div>`;
    }
  });

  return section;
}

function renderSuperLeagueSection(playerName){
  if(!playerName) return null;

  const section = document.createElement("section");
  section.className = "profile-section site-panel profile-league-panel proleague-section superleague-section";

  const details = document.createElement("details");
  details.className = "proleague-details";

  const summary = createProfileSummary("Super League");

  const content = document.createElement("div");
  content.className = "proleague-content";
  content.innerHTML = `<div class="proleague-loading">Loading Super League data...</div>`;

  details.append(summary, content);
  section.appendChild(details);

  let loaded = false;
  details.addEventListener("toggle", async () => {
    if(!details.open || loaded) return;
    loaded = true;
    try{
      const data = await loadSuperLeaguePlayerData(playerName);
      content.innerHTML = "";
      if(!data){
        content.innerHTML = `<p class="profile-muted proleague-empty">No Super League results found.</p>`;
        return;
      }
      content.appendChild(renderSuperLeaguePlayerPanel(data));
    }catch(error){
      console.error("Unable to load Super League player history", error);
      content.innerHTML = `<div class="proleague-error">Unable to load Super League data.</div>`;
    }
  });

  return section;
}

function renderWorldCupSection(member){
  const discordId = normalizeDiscordPlayerId(member?.discord_user_id);
  if(!discordId) return null;

  const section = document.createElement("section");
  section.className = "profile-section site-panel profile-league-panel proleague-section worldcup-section";
  section.hidden = true;

  const details = document.createElement("details");
  details.className = "proleague-details";

  const summary = createProfileSummary("World Cup");

  const content = document.createElement("div");
  content.className = "proleague-content";
  content.innerHTML = `<div class="proleague-loading">Loading World Cup data...</div>`;

  details.append(summary, content);
  section.appendChild(details);

  loadWorldCupPlayerResults(member)
    .then((entries) => {
      if(!entries.length){
        section.remove();
        return;
      }
      content.innerHTML = "";
      content.appendChild(renderWorldCupResults(entries));
      section.hidden = false;
    })
    .catch((error) => {
      console.error("Unable to load World Cup player history", error);
      section.remove();
    });

  return section;
}

function renderTournamentsSection(member){
  const section = document.createElement("section");
  section.className = "profile-section site-panel profile-league-panel proleague-section tournaments-section";

  const details = document.createElement("details");
  details.className = "proleague-details";

  const summary = createProfileSummary("Tournaments");

  const content = document.createElement("div");
  content.className = "proleague-content";
  content.innerHTML = `<div class="proleague-loading">Loading tournament data...</div>`;

  details.append(summary, content);
  section.appendChild(details);

  let loaded = false;
  details.addEventListener("toggle", async () => {
    if(!details.open || loaded) return;
    loaded = true;
    try{
      const [noptationalResult, lightningCupResult, worldOpenResult] = await Promise.allSettled([
        loadNoptationalPlayer(member),
        loadLightningCupPlayerResults(member),
        loadWorldOpenPlayerResults(member),
      ]);
      content.innerHTML = "";

      if(noptationalResult.status === "fulfilled" && noptationalResult.value){
        content.appendChild(renderNoptationalPlayerTable(noptationalResult.value));
      }else if(noptationalResult.status === "rejected"){
        console.error("Unable to load Noptational player history", noptationalResult.reason);
      }

      if(lightningCupResult.status === "fulfilled" && lightningCupResult.value.length){
        content.appendChild(renderLightningCupResults(lightningCupResult.value));
      }else if(lightningCupResult.status === "rejected"){
        console.error("Unable to load Lightning Cup player history", lightningCupResult.reason);
      }

      if(worldOpenResult.status === "fulfilled" && worldOpenResult.value.length){
        content.appendChild(renderWorldOpenResults(worldOpenResult.value));
      }else if(worldOpenResult.status === "rejected"){
        console.error("Unable to load World Open player history", worldOpenResult.reason);
      }

      if(!content.children.length){
        const hasLoadError = noptationalResult.status === "rejected"
          || lightningCupResult.status === "rejected"
          || worldOpenResult.status === "rejected";
        content.innerHTML = hasLoadError
          ? `<div class="proleague-error">Unable to load tournament data.</div>`
          : `<p class="profile-muted proleague-empty">No tournaments found.</p>`;
        return;
      }
    }catch(error){
      console.error("Unable to load tournament history", error);
      content.innerHTML = `<div class="proleague-error">Unable to load tournament data.</div>`;
    }
  });

  return section;
}

function appendRecordValue(target, value){
  const cleanValue = String(value || "");
  const pointsMatch = cleanValue.match(/^(\d+)(pts)$/i);
  if(!pointsMatch){
    target.textContent = cleanValue;
    return;
  }

  const number = document.createElement("span");
  number.className = "profile-record-number";
  number.textContent = pointsMatch[1];

  const suffix = document.createElement("span");
  suffix.className = "profile-record-suffix";
  suffix.textContent = pointsMatch[2].toLowerCase();

  target.append(number, suffix);
}

function getTopRoleByGroup(trackedRoles){
  const rolesByGroup = new Map();
  for(const role of trackedRoles){
    if(!rolesByGroup.has(role.groupTitle)){
      rolesByGroup.set(role.groupTitle, role);
    }
  }
  return [...rolesByGroup.values()];
}

function setStatus(message){
  if(!statusEl) return;
  statusEl.hidden = !message;
  statusEl.textContent = message || "";
}

function renderNotFound(){
  document.title = "Page Not Found | NSS Golf";
  rootEl.innerHTML = "";

  const card = document.createElement("section");
  card.className = "profile-card profile-not-found";
  card.setAttribute("aria-labelledby", "player-not-found-title");

  const banner = document.createElement("header");
  banner.className = "site-banner profile-banner";

  const brand = document.createElement("div");
  brand.className = "site-banner-brand";

  const title = document.createElement("h1");
  title.className = "site-banner-title headline";
  title.id = "player-not-found-title";
  title.textContent = "Page Not Found";
  brand.appendChild(title);
  banner.appendChild(brand);

  const band = document.createElement("div");
  band.className = "site-band profile-band";

  const copy = document.createElement("p");
  copy.className = "site-note profile-muted";
  copy.textContent = "That page could not be found.";

  const actions = document.createElement("div");
  actions.className = "profile-actions";

  const home = document.createElement("a");
  home.className = "site-button is-primary";
  home.href = "/index.html";
  home.textContent = "Home";

  const records = document.createElement("a");
  records.className = "site-button";
  records.href = "/records.html";
  records.textContent = "Records";

  actions.append(home, records);
  band.append(copy, actions);
  card.append(banner, band);
  rootEl.appendChild(card);
  setStatus("");
}

function createVerifiedIcon(){
  const icon = document.createElement("span");
  icon.className = "player-verified-icon";
  icon.setAttribute("aria-label", "Verified");
  icon.title = "Verified";
  icon.innerHTML = `
    <svg class="lucide lucide-badge-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"></path>
      <path d="m9 12 2 2 4-4"></path>
    </svg>
  `;
  return icon;
}

function fitPlayerNameTitle(title){
  const text = title?.querySelector?.(".player-name-text");
  if(!title || !text) return;

  const fit = () => {
    title.style.removeProperty("--player-name-fit-size");
    text.style.removeProperty("max-width");

    const titleRect = title.getBoundingClientRect();
    if(!titleRect.width) return;

    const styles = getComputedStyle(title);
    const defaultSize = parseFloat(styles.getPropertyValue("--player-name-max-size")) || parseFloat(styles.fontSize) || 30;
    const minimumSize = parseFloat(styles.getPropertyValue("--player-name-min-size")) || 14;
    const gap = parseFloat(styles.columnGap || styles.gap) || 0;
    const icon = title.querySelector(".player-verified-icon");
    const iconWidth = icon ? icon.getBoundingClientRect().width + gap : 0;
    const availableWidth = Math.max(0, titleRect.width - iconWidth);

    text.style.maxWidth = `${availableWidth}px`;
    title.style.setProperty("--player-name-fit-size", `${defaultSize}px`);

    const naturalWidth = text.scrollWidth;
    if(naturalWidth <= availableWidth || !availableWidth) return;

    const fittedSize = Math.max(minimumSize, Math.floor((defaultSize * availableWidth) / naturalWidth));
    title.style.setProperty("--player-name-fit-size", `${fittedSize}px`);
  };

  const queueFit = () => {
    if(typeof window.requestAnimationFrame === "function"){
      window.requestAnimationFrame(fit);
    }else{
      window.setTimeout(fit, 0);
    }
  };

  queueFit();
  document.fonts?.ready?.then(queueFit).catch(() => {});
  if("ResizeObserver" in window){
    const observer = new ResizeObserver(queueFit);
    observer.observe(title);
    if(title.parentElement) observer.observe(title.parentElement);
  }else{
    window.addEventListener("resize", fit, { passive: true });
  }
}

function createRankVisibilityIcon(isHidden){
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("lucide", isHidden ? "lucide-eye-off" : "lucide-eye");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const paths = isHidden
    ? [
      "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49",
      "M14.084 14.158a3 3 0 0 1-4.242-4.242",
      "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",
      "m2 2 20 20",
    ]
    : [
      "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",
      "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    ];

  for(const pathData of paths){
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", pathData);
    svg.appendChild(path);
  }

  return svg;
}

function createHiddenRankIndicator(){
  const icon = document.createElement("span");
  icon.className = "profile-hidden-rank-indicator";
  icon.setAttribute("aria-label", "This rank has been hidden.");
  icon.setAttribute("data-tooltip", "This rank has been hidden");
  icon.title = "This rank has been hidden";
  icon.appendChild(createRankVisibilityIcon(true));
  return icon;
}

async function toggleGlobalRankModerationForPlayer(discordId, rankKey, shouldHide, viewerContext){
  if(!viewerContext?.isAdmin || !GLOBAL_RANK_FIELD_KEYS.includes(rankKey)) return false;
  const cleanDiscordId = normalizeDiscordPlayerId(discordId);
  if(!cleanDiscordId) return false;

  await setAdminVisibility(supabase, {
    surfaceKey:"global-ranks",
    targetKey:`${cleanDiscordId}:${rankKey}`,
    hidden:shouldHide,
  });

  return true;
}

function createProfileRankVisibilityToggle(member, rank, viewerContext, onToggle){
  const isHidden = !!rank.hidden;
  const button = document.createElement("button");
  button.className = "profile-rank-visibility-toggle";
  button.type = "button";
  button.title = isHidden ? "Show self-reported rank" : "Hide self-reported rank";
  button.setAttribute("aria-label", `${isHidden ? "Show" : "Hide"} ${displayNameFor(member)} ${rank.groupTitle} rank`);
  button.appendChild(createRankVisibilityIcon(isHidden));
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    button.disabled = true;
    try{
      await toggleGlobalRankModerationForPlayer(member.discord_user_id, rank.key, !isHidden, viewerContext);
      onToggle?.(rank.key, !isHidden);
    }catch(error){
      console.error(error);
      button.disabled = false;
      setStatus(`Unable to update rank visibility: ${error?.message || "Unknown error"}`, "error");
    }
  });
  return button;
}

function renderProfile(member, personalBests, rankedRows = [], proLeagueAliases = [], superLeaguePlayerName = "", playerSettings = null, isVerified = false, globalRankModeration = new Set(), viewerContext = { isAdmin: false, isOwner: false }){
  document.title = `${displayNameFor(member)} | NSS Golf`;
  rootEl.innerHTML = "";

  const card = document.createElement("section");
  card.className = "profile-card";
  card.setAttribute("aria-labelledby", "player-name");

  const header = document.createElement("header");
  header.className = "site-banner profile-banner profile-header";

  const brand = document.createElement("div");
  brand.className = "site-banner-brand profile-identity";

  const avatar = document.createElement("img");
  avatar.className = "profile-avatar";
  avatar.src = avatarUrlFor(member);
  avatar.alt = "";
  avatar.decoding = "async";
  avatar.referrerPolicy = "no-referrer";

  const headingWrap = document.createElement("div");
  headingWrap.className = "profile-heading";

  const name = document.createElement("h1");
  name.className = "player-name-title";
  name.id = "player-name";
  const nameText = document.createElement("span");
  nameText.className = "player-name-text";
  nameText.textContent = displayNameFor(member);
  name.appendChild(nameText);
  if(isVerified){
    name.appendChild(createVerifiedIcon());
  }

  const sinceDate = formatLongDate(member.joined_at);
  const memberSince = document.createElement("p");
  memberSince.className = "profile-muted profile-joined";
  memberSince.textContent = sinceDate ? `Joined ${sinceDate}` : "Joined date unavailable";

  const settingsText = playerSettingsLineHtml(playerSettings);
  const settingsLine = document.createElement("p");
  settingsLine.className = "profile-muted player-settings-line";
  settingsLine.innerHTML = settingsText;
  settingsLine.hidden = !settingsText;

  headingWrap.appendChild(name);
  if(settingsText){
    headingWrap.appendChild(settingsLine);
  }
  brand.append(avatar, headingWrap);

  const bannerActions = document.createElement("div");
  bannerActions.className = "site-banner-actions profile-banner-actions";
  bannerActions.appendChild(memberSince);

  header.append(brand, bannerActions);
  card.appendChild(header);

  // Overview band: personal bests, global ranks and the Ranked League table side by side on wide screens.
  const overviewBand = document.createElement("div");
  overviewBand.className = "site-band profile-band profile-overview-band";
  const overviewGrid = document.createElement("div");
  overviewGrid.className = "site-grid profile-grid profile-overview-grid";
  overviewBand.appendChild(overviewGrid);

  // History band: league and tournament results, each a collapsible panel.
  const historyBand = document.createElement("div");
  historyBand.className = "site-band profile-band profile-history-band";
  const historyTitle = document.createElement("h2");
  historyTitle.className = "site-section-title profile-band-title";
  historyTitle.textContent = "League & Tournament History";
  const historyGrid = document.createElement("div");
  historyGrid.className = "site-grid profile-grid profile-history-grid";
  historyBand.append(historyTitle, historyGrid);

  for(const { title, bestRoles, error } of personalBests){
    if(!bestRoles.length && !error) continue;
    const category = document.createElement("section");
    category.className = "profile-section site-panel profile-stat-panel";
    const heading = document.createElement("h2");
    heading.className = "profile-section-title site-panel-heading";
    heading.textContent = `${title} Qualified Personal Bests`;
    category.appendChild(heading);
    overviewGrid.appendChild(category);
    if(error){
      const status = document.createElement("p");
      status.className = "profile-muted";
      status.textContent = "Unable to load NSSR personal bests.";
      category.appendChild(status);
      continue;
    }

    const list = document.createElement("ul");
    list.className = "profile-record-list";
    list.dataset.count = String(bestRoles.length);

    for(const role of bestRoles){
      const item = document.createElement("li");
      item.className = "profile-record-item";
      if(isRecordRole(role.name)){
        item.classList.add("is-record");
      }

      const groupName = document.createElement("span");
      groupName.className = "profile-record-group";
      groupName.textContent = role.groupTitle;

      const roleName = document.createElement("span");
      roleName.className = "profile-record-name";
      appendRecordValue(roleName, displayRecordValue(role));

      item.append(groupName, roleName);
      list.appendChild(item);
    }

    category.appendChild(list);

    if(bestRoles.some(role => isRecordRole(role.name))){
      const recordKey = document.createElement("p");
      recordKey.className = "profile-record-key";

      const star = document.createElement("span");
      star.className = "profile-record-key-star";
      star.setAttribute("aria-label", "Gold star");
      star.textContent = "★";

      recordKey.append(star, document.createTextNode(" = RECORD"));
      category.appendChild(recordKey);
    }
  }

  const unofficialRanks = getUnofficialRankItems(playerSettings, globalRankModeration, viewerContext);
  if(unofficialRanks.length){
    const rerenderAfterRankVisibilityToggle = (rankKey, shouldHide) => {
      const nextModeration = new Set(globalRankModeration);
      const key = moderationKey(member.discord_user_id, rankKey);
      if(shouldHide){
        nextModeration.add(key);
      }else{
        nextModeration.delete(key);
      }
      renderProfile(member, personalBests, rankedRows, proLeagueAliases, superLeaguePlayerName, playerSettings, isVerified, nextModeration, viewerContext);
    };

    const ranksSection = document.createElement("section");
    ranksSection.className = "profile-section site-panel profile-stat-panel";

    const ranksTitle = document.createElement("h2");
    ranksTitle.className = "profile-section-title site-panel-heading";
    ranksTitle.textContent = "(Unofficial) Global Ranks";
    ranksSection.appendChild(ranksTitle);

    const list = document.createElement("ul");
    list.className = "profile-record-list";
    list.dataset.count = String(unofficialRanks.length);

    for(const rank of unofficialRanks){
      const item = document.createElement("li");
      item.className = "profile-record-item";
      if(rank.hidden){
        item.classList.add("is-hidden-rank");
      }

      const groupName = document.createElement("span");
      groupName.className = "profile-record-group";
      groupName.textContent = rank.groupTitle;

      const rankName = document.createElement("span");
      rankName.className = "profile-record-name";
      rankName.textContent = normalizeSettingText(rank.value);

      item.append(groupName, rankName);
      if(viewerContext?.isAdmin){
        item.appendChild(createProfileRankVisibilityToggle(member, rank, viewerContext, rerenderAfterRankVisibilityToggle));
      }else if(rank.hidden){
        item.appendChild(createHiddenRankIndicator());
      }
      list.appendChild(item);
    }

    ranksSection.appendChild(list);
    overviewGrid.appendChild(ranksSection);
  }

  const rankedSection = renderRankedLeagueSection(rankedRows);
  if(rankedSection){
    overviewGrid.appendChild(rankedSection);
  }
  if(overviewGrid.children.length){
    card.appendChild(overviewBand);
  }

  const proLeagueSection = renderProLeagueSection(proLeagueAliases);
  if(proLeagueSection){
    historyGrid.appendChild(proLeagueSection);
  }

  const superLeagueSection = renderSuperLeagueSection(superLeaguePlayerName);
  if(superLeagueSection){
    historyGrid.appendChild(superLeagueSection);
  }

  const worldCupSection = renderWorldCupSection(member);
  if(worldCupSection){
    historyGrid.appendChild(worldCupSection);
  }

  historyGrid.appendChild(renderTournamentsSection(member));
  card.appendChild(historyBand);

  rootEl.appendChild(card);
  fitPlayerNameTitle(name);
  setStatus("");
}

async function loadPlayerProfile(){
  profileData = await profileReadClient();
  const route = await resolvePlayerRoute();
  if(route.shouldRedirect){
    return;
  }

  const discordId = normalizeDiscordPlayerId(route.discordId);
  if(!discordId){
    setActivePlayerDiscordId("");
    renderNotFound();
    return;
  }
  setActivePlayerDiscordId(discordId);

  setStatus("Loading player...");

  const [membersRes, linksRes, rankedRows, proLeagueAliases, superLeaguePlayerName, playerSettings, globalRankModeration, viewerContext, nssrRows] = await Promise.all([
    profileData
      .from("discord_guild_members")
      .select("discord_user_id,username,display_name,avatar_url,server_avatar_url,joined_at,is_current_member")
      .eq("discord_user_id", discordId)
      .order("is_current_member", { ascending: false })
      .limit(1),
    profileData
      .from("discord_member_roles")
      .select("role_id,discord_user_id")
      .eq("discord_user_id", discordId)
      .in("role_id", PLAYER_PROFILE_ROLE_IDS),
    loadRankedLeagueRows(discordId),
    loadProLeagueAliases(discordId),
    loadSuperLeaguePlayerName(discordId),
    loadPlayerSettings(discordId),
    loadGlobalRankModerationForPlayer(discordId),
    loadPlayerProfileViewerContext(discordId),
    loadNssrPersonalBests(profileData, discordId).catch(error => {
      console.error("Unable to load NSSR personal bests", error);
      return null;
    }),
  ]);

  if(membersRes.error) throw membersRes.error;
  if(linksRes.error) throw linksRes.error;

  const member = membersRes.data?.[0] || nssrRows?.[0] || null;
  let fallbackName = rankedFallbackName(rankedRows) || (rankedRows.length ? `Player ${discordId}` : "");
  let fallbackAvatar = "";
  if(!member && !fallbackName){
    const resortPlayers = await liveStandings(rankedLeague("resort", RESORT_SEASON));
    const player = resortPlayers.find(row => row.id === discordId);
    fallbackName = player?.name || "";
    fallbackAvatar = player?.avatar || "";
  }
  if(!member && !fallbackName){
    if(nssrRows === null) throw new Error("Unable to check NSSR player records.");
    renderNotFound();
    return;
  }
  const resolvedMember = member
    ? {
      ...member,
      display_name: member.display_name || member.username || fallbackName || "",
      discord_user_id: normalizeDiscordPlayerId(member.discord_user_id) || discordId,
    }
    : {
      discord_user_id: discordId,
      username: fallbackName,
      display_name: fallbackName,
      avatar_url: fallbackAvatar,
      server_avatar_url: "",
      joined_at: null,
      is_current_member: false,
    };

  const heldRoleIds = new Set((linksRes.data || []).map(row => row.role_id).filter(Boolean));
  let rolesById = new Map();

  if(heldRoleIds.size){
    const rolesRes = await profileData
      .from("discord_roles")
      .select("role_id,name")
      .in("role_id", [...heldRoleIds]);

    if(rolesRes.error) throw rolesRes.error;
    rolesById = new Map((rolesRes.data || []).map(role => [role.role_id, role]));
  }

  const trackedRoles = [];
  for(const group of RECORD_GROUPS){
    for(const roleId of group.roleIds){
      if(!heldRoleIds.has(roleId)) continue;
      const role = rolesById.get(roleId);
      trackedRoles.push({
        groupTitle: group.title,
        roleId,
        name: cleanRoleName(role?.name),
      });
    }
  }

  const nssrBests = groupNssrPersonalBests(nssrRows || []).filter(group => group.roles.length)
    .map(group => ({ groupTitle: group.title, ...group.roles[0] }));
  const personalBests = [
    { title: "NSS Golf", bestRoles: getTopRoleByGroup(trackedRoles) },
    { title: "NSSR", bestRoles: nssrBests, error: nssrRows === null },
  ];
  renderProfile(resolvedMember, personalBests, rankedRows, proLeagueAliases, superLeaguePlayerName, playerSettings, heldRoleIds.has(VERIFIED_ROLE_ID), globalRankModeration, viewerContext);
}

loadPlayerProfile().catch(error => {
  console.error(error);
  setStatus(`Unable to load player: ${error?.message || "Unknown error"}`);
});
