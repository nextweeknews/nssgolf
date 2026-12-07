import { TEAMUP_API, getJson, rankedSeasonInfo } from "../home-leagues-data.mjs?v=7524437d6757";

export const RESORT_SEASON = 1;
const resortOrigin = globalThis.NSSGOLF_LOCAL_RESORT_ORIGIN || "https://nssr-teamup-api.nextweekmedia.workers.dev";
const resortApi = resortOrigin + "/v1/client/DISCORD%7C1550493522451234847";

export function rankedLeague(game, season) {
  if (game === "nss") {
    return { ...rankedSeasonInfo(season), game, name: "NSS Golf", page: "/ranked/", rankingsApi: TEAMUP_API, matchesApi: TEAMUP_API };
  }
  if (game !== "resort" || !Number.isInteger(season) || season < 1) throw new Error("Invalid Resort season");
  const leaderboard = `season-${season}`;
  return {
    game, season, leaderboard, name: "NSSR Golf", page: "/ranked/resort/",
    url: `https://teamupgg.com/l/2wsc0cal/${leaderboard}`,
    rankingsApi: resortApi, matchesApi: resortApi,
    qualifierCount: season === 1 ? 16 : 0,
  };
}

function stat(value) {
  return value == null || String(value).trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value);
}

function topThreeRate(entry, matches) {
  if (!(matches > 0)) return null;
  let placed = 0;
  let topThree = 0;
  let reportedTopPlaces = 0;
  for (const [key, value] of Object.entries(entry)) {
    const place = /^count_placement_([1-9]\d*)$/.exec(key);
    if (!place) continue;
    const count = stat(value);
    if (!Number.isSafeInteger(count) || count < 0) return null;
    placed += count;
    if (Number(place[1]) <= 3) {
      topThree += count;
      reportedTopPlaces++;
    }
  }
  // Live rankings omit zero-count places. Some archives only contain a subset of the counts.
  if (placed > matches || (placed !== matches && reportedTopPlaces < 3)) return null;
  return 100 * topThree / matches;
}

export function standingsRows(entries, profiles = {}) {
  return entries.filter(entry => stat(entry.rank) > 0 && stat(entry.elo) !== null).map(entry => {
    const id = String(entry.player_id || "");
    const profile = profiles[id] || {};
    const wins = stat(entry.count_placement_1 ?? entry.wins);
    const matches = stat(entry.matches);
    const rate = matches > 0 && wins !== null ? 100 * wins / matches : matches === 0 ? null : stat(entry.win_rate);
    return {
      rank: Number(entry.rank), rating: Math.round(entry.elo), id, wins, matches, rate,
      topThreeRate: topThreeRate(entry, matches),
      name: entry.display_name || profile.display_name || profile.username || "",
      avatar: entry.server_avatar_url || profile.server_avatar_url || entry.avatar_url || profile.avatar_url,
    };
  }).sort((a, b) => a.rank - b.rank);
}

export async function liveStandings(league, limit = Infinity, request = getJson) {
  const url = new URL(league.rankingsApi + "/rankings");
  url.search = new URLSearchParams({ leaderboard: league.leaderboard, format: "global", include: "profiles", limit: Math.min(limit, 250) });
  if (league.game === "resort") url.searchParams.set("fresh", "1");
  const cursors = new Set();
  const players = [];
  do {
    const page = await request(url, { cache: "no-store" });
    if (page.leaderboard !== league.leaderboard || !Array.isArray(page.entries)) throw new Error("Unexpected standings");
    players.push(...standingsRows(page.entries, page.resolved?.players));
    if (players.length >= limit || !page.cursor) break;
    if (cursors.has(page.cursor)) throw new Error("Repeated standings cursor");
    cursors.add(page.cursor);
    url.searchParams.set("cursor", page.cursor);
  } while (true);
  return players.slice(0, limit);
}

export async function matchPage(league, params, request = getJson) {
  const url = new URL(`${league.matchesApi}/matches/${league.leaderboard}`);
  url.search = new URLSearchParams({ format: "global", ...params });
  if (league.game === "resort") url.searchParams.set("fresh", "1");
  const payload = await request(url, { cache: "no-store" });
  if (payload.leaderboard !== league.leaderboard || !Array.isArray(payload.matches)) throw new Error("Unexpected matches");
  return payload;
}

export async function recentMatches(league) {
  const payload = await matchPage(league, { limit: 10 });
  return payload.matches.filter(match => Number.isFinite(match.timestamp) && match.results?.length)
    .map(match => ({ ...match, league }));
}

export function matchAge(timestamp, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}
