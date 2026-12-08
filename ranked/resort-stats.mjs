import { getJson, matchPlayers } from "../home-leagues-data.mjs?v=7524437d6757";
import { matchPage } from "./data.mjs?v=b1a07f7415ea";

function addOpponentResults(records, match, teams, players) {
  // In individual matches Team Up groups players who tied under the same place.
  const sizes = match.team_sizes || [];
  const uniformSize = sizes.length && sizes.every(size => size === sizes[0]) ? sizes[0] : null;
  const places = new Set(players.map(player => player.place));
  for (const player of players) {
    const record = records.get(player.player_id) || { wins: 0, ties: 0, losses: 0 };
    let level = 0;
    for (const opponent of players) {
      if (opponent.place > player.place) record.wins++;
      else if (opponent.place < player.place) record.losses++;
      else level++;
    }
    // Remove the player's own side from the players who share their place.
    // The public feed groups tied sides together, so mixed team sizes can need the export's rosters.
    const side = teams?.find(members => members.includes(player.player_id));
    const size = teams ? (side?.length || 1) : uniformSize || (places.size === sizes.length ? level : null);
    if (level > 1 && !size) record.incomplete = true;
    else record.ties += level - (size || 1);
    records.set(player.player_id, record);
  }
}

export function addRoundScore(scores, id, stats) {
  if (!/^\d+$/.test(id) || !["9-hole", "18-hole"].includes(stats?.course)) return;
  const raw = String(stats.score ?? "").trim();
  if (!/^[+-]?\d+$/.test(raw)) return;
  const score = Number(raw);
  if (!Number.isSafeInteger(score)) return;
  const courses = scores[id] ??= {};
  const group = courses[stats.course] ??= { rounds: 0, total: 0, best: score };
  group.rounds++;
  group.total += score;
  group.best = Math.min(group.best, score);
}

function finite(value) {
  return Number.isFinite(value) ? value : null;
}

function round(player) {
  const raw = String(player.stats?.score ?? "").trim();
  const course = ["9-hole", "18-hole"].includes(player.stats?.course) ? player.stats.course : null;
  return { course, score: course && /^[+-]?\d+$/.test(raw) ? Number(raw) : null };
}

const validPlace = place => Number.isInteger(place) && place > 0 ? place : null;

// Everyone in one match with their finish and round, shared by each player's history for head-to-heads.
function matchRoster(players) {
  return players.filter(player => /^\d+$/.test(String(player.player_id ?? "")))
    .map(player => ({ id: String(player.player_id), place: validPlace(player.place), ...round(player) }));
}

// Each player's season, oldest match first: finish, Elo before and after, their round, and Team Up's
// streak after the match (positive for consecutive wins, negative for consecutive losses). The match
// itself is kept (shared by everyone in it) for its full leaderboard.
function addHistory(histories, match, player, roster) {
  if (!/^\d+$/.test(String(player.player_id ?? ""))) return;
  const entry = {
    timestamp: match.timestamp, place: validPlace(player.place),
    oldElo: finite(player.old_elo), newElo: finite(player.new_elo), delta: finite(player.delta),
    streak: finite(player.streak), ...round(player), roster, match,
  };
  const id = String(player.player_id);
  if (!histories.has(id)) histories.set(id, []);
  histories.get(id).push(entry);
}

const matchKey = match => match.match_id ?? match.timestamp;

// The season's matches, newest first, 100 a page; each page needs the previous page's cursor, so they
// come one after another. With `known` (a cached season's match keys) it stops at the first page that
// reaches a known match and returns only the newer ones.
async function seasonMatches(league, request, known = null) {
  const params = { include: "stats", limit: 100 };
  const cursors = new Set();
  const seenMatches = new Set();
  const matches = [];
  let statsReported = true;
  for (;;) {
    const page = await matchPage(league, params, request);
    if (page.matches.length && !page.stat_definitions && !page.matches.some(match => matchPlayers(match).some(player => player.stats != null))) {
      statsReported = false;
    }
    let reachedKnown = false;
    for (const match of page.matches) {
      const key = matchKey(match);
      if (key == null) throw new Error("Missing Resort match identifier");
      if (known?.has(key)) reachedKnown = true;
      else if (!seenMatches.has(key)) {
        seenMatches.add(key);
        matches.push(match);
      }
    }
    if (reachedKnown) return { matches, statsReported, complete: false };
    if (!page.cursor) return { matches, statsReported, complete: true };
    if (cursors.has(page.cursor)) throw new Error("Repeated Resort match cursor");
    cursors.add(page.cursor);
    params.cursor = page.cursor;
  }
}

// Round scores, opponent records and each player's history from a season's matches. Scores are null when
// the feed reports no round statistics at all.
// Rounds that matched or beat the player's best earlier round on the same course this season, keyed
// "match|player" as the match cards key their rows. A player's first round on a course sets their best
// rather than matching one.
export function personalBests(histories) {
  const keys = new Set();
  for (const [id, entries] of histories) {
    const best = {};
    for (const entry of [...entries].sort((a, b) => a.timestamp - b.timestamp)) {
      if (!entry.course || !Number.isFinite(entry.score)) continue;
      if (entry.course in best && entry.score <= best[entry.course]) keys.add(`${matchKey(entry.match)}|${id}`);
      best[entry.course] = Math.min(best[entry.course] ?? Infinity, entry.score);
    }
  }
  return keys;
}

export function seasonStats(matches, teams = {}, statsReported) {
  const records = new Map();
  const histories = new Map();
  const scores = {};
  let hasPlayerStats = false;
  for (const match of matches) {
    const players = matchPlayers(match);
    const roster = matchRoster(players);
    for (const player of players) {
      if (player.stats != null) hasPlayerStats = true;
      addRoundScore(scores, player.player_id, player.stats);
      if (Number.isFinite(match.timestamp)) addHistory(histories, match, player, roster);
    }
    const placed = players.filter(player => player.player_id && Number.isInteger(player.place) && player.place > 0);
    addOpponentResults(records, match, teams[match.timestamp], placed);
  }
  for (const history of histories.values()) history.sort((a, b) => a.timestamp - b.timestamp);
  const complete = statsReported ?? (hasPlayerStats || !matches.length);
  return { scores: complete ? scores : null, records, histories, personalBests: complete ? personalBests(histories) : new Set() };
}

export async function resortHistoryStats(league, teams, request = getJson) {
  const { matches, statsReported } = await seasonMatches(league, request);
  return seasonStats(matches, teams, statsReported);
}

// The browser keeps the season's matches between visits, in a compact form holding only what the stats,
// histories and match popovers read (about 300 KB for a full season).
const CACHE_VERSION = 2;
const cacheKey = league => `nssgolf:resort-matches:${league.leaderboard}`;

export function packMatch(match) {
  return [match.match_id ?? null, match.timestamp, match.team_sizes ?? null, (match.results || []).map(result => [
    result.place,
    (result.players || []).map(player => [
      player.player_id ?? null, player.display_name ?? null, player.old_elo ?? null, player.new_elo ?? null,
      player.delta ?? null, player.streak ?? null, player.stats ? [player.stats.course ?? null, player.stats.score ?? null] : null,
    ]),
  ])];
}

export function unpackMatch([matchId, timestamp, teamSizes, results]) {
  return {
    ...(matchId == null ? {} : { match_id: matchId }), timestamp, ...(teamSizes ? { team_sizes: teamSizes } : {}),
    results: results.map(([place, players]) => ({ place, players: players.map(([player_id, display_name, old_elo, new_elo, delta, streak, stats]) => ({
      player_id, display_name, old_elo, new_elo, delta, streak, stats: stats ? { course: stats[0], score: stats[1] } : null,
    })) })),
  };
}

function readCache(storage, league) {
  try {
    const saved = JSON.parse(storage?.getItem(cacheKey(league)) || "null");
    if (saved?.version !== CACHE_VERSION || !Array.isArray(saved.matches) || !saved.matches.length) return null;
    const matches = saved.matches.map(unpackMatch);
    return { matches, statsReported: saved.statsReported === true, keys: new Set(matches.map(matchKey)) };
  } catch {
    return null;
  }
}

function writeCache(storage, league, matches, statsReported) {
  try {
    storage?.setItem(cacheKey(league), JSON.stringify({ version: CACHE_VERSION, statsReported, savedAt: Date.now(), matches: matches.map(packMatch) }));
  } catch {
    try { storage?.removeItem(cacheKey(league)); } catch { /* Storage is unavailable. */ }
  }
}

const samePacked = (a, b) => JSON.stringify(a.map(packMatch)) === JSON.stringify(b.map(packMatch));

// One player's season from only the matches they played, so their detail can open while the full season
// (eight or so pages of 100 matches, fetched one after another) is still loading. The entries match the
// full season's.
export async function resortPlayerHistory(league, playerId, request = getJson) {
  const id = String(playerId);
  const params = { include: "stats", limit: 100, player: id };
  const cursors = new Set();
  const seenMatches = new Set();
  const histories = new Map();
  for (;;) {
    const page = await matchPage(league, params, request);
    for (const match of page.matches) {
      const key = match.match_id ?? match.timestamp;
      if (key == null || seenMatches.has(key) || !Number.isFinite(match.timestamp)) continue;
      seenMatches.add(key);
      const players = matchPlayers(match);
      const player = players.find(entry => String(entry.player_id ?? "") === id);
      if (player) addHistory(histories, match, player, matchRoster(players));
    }
    if (!page.cursor) return (histories.get(id) || []).sort((a, b) => a.timestamp - b.timestamp);
    if (cursors.has(page.cursor)) throw new Error("Repeated Resort match cursor");
    cursors.add(page.cursor);
    params.cursor = page.cursor;
  }
}

function browserStorage() {
  try { return globalThis.window?.localStorage; } catch { return null; }
}

export async function resortSeasonStats(league, request = getJson, storage = browserStorage()) {
  // The Season 1 snapshot preserves team rosters for old ties and serves as a dated outage fallback. It
  // loads alongside the matches.
  const archiveLoad = league.leaderboard === "season-1"
    ? request(new URL("./resort/season-1-scores.json", import.meta.url), { cache: "no-cache" }).catch(() => null)
      .then(archive => archive?.leaderboard === league.leaderboard && Number.isFinite(archive?.through) ? archive : null)
    : Promise.resolve(null);
  const result = (live, archive) => ({
    scores: live?.scores ?? archive?.scores ?? null,
    records: live?.records ?? null,
    histories: live?.histories ?? null,
    personalBests: live?.personalBests ?? null,
    archivedThrough: !live?.scores && archive?.scores ? archive.through : null,
  });

  // A repeat visit shows the cached season topped up with the newest matches (usually one page), then
  // re-reads the whole season in the background; `refresh` settles with new stats only if anything changed,
  // such as a corrected or removed match.
  const cached = readCache(storage, league);
  if (cached) {
    const [archive, newest] = await Promise.all([archiveLoad, seasonMatches(league, request, cached.keys).catch(() => null)]);
    const teams = archive?.teams || {};
    const matches = newest?.complete ? newest.matches : [...(newest?.matches || []), ...cached.matches];
    const statsReported = newest?.complete ? newest.statsReported : cached.statsReported && newest?.statsReported !== false;
    if (newest) writeCache(storage, league, matches, statsReported);
    const initial = result(seasonStats(matches, teams, statsReported), archive);
    const refresh = newest?.complete ? Promise.resolve(null) : seasonMatches(league, request).then(full => {
      writeCache(storage, league, full.matches, full.statsReported);
      if (newest && statsReported === full.statsReported && samePacked(full.matches, matches)) return null;
      return result(seasonStats(full.matches, teams, full.statsReported), archive);
    }).catch(() => newest ? { ...initial, stale: true } : null);
    return { ...initial, stale: !newest, refresh };
  }

  const [archive, live] = await Promise.all([archiveLoad, seasonMatches(league, request).catch(() => null)]);
  if (live) writeCache(storage, league, live.matches, live.statsReported);
  return { ...result(live && seasonStats(live.matches, archive?.teams || {}, live.statsReported), archive), refresh: Promise.resolve(null) };
}
