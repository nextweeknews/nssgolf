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

export async function resortHistoryStats(league, teams, request = getJson) {
  const params = { include: "stats", limit: 100 };
  const cursors = new Set();
  const seenMatches = new Set();
  const records = new Map();
  const scores = {};
  let hasStats = true;
  for (;;) {
    const page = await matchPage(league, params, request);
    let hasPlayerStats = false;
    for (const match of page.matches) {
      const key = match.match_id ?? match.timestamp;
      if (key == null) throw new Error("Missing Resort match identifier");
      if (seenMatches.has(key)) continue;
      seenMatches.add(key);
      const players = matchPlayers(match);
      for (const player of players) {
        if (player.stats != null) hasPlayerStats = true;
        addRoundScore(scores, player.player_id, player.stats);
      }
      const placed = players.filter(player => player.player_id && Number.isInteger(player.place) && player.place > 0);
      addOpponentResults(records, match, teams[match.timestamp], placed);
    }
    if (page.matches.length && !page.stat_definitions && !hasPlayerStats) hasStats = false;
    if (!page.cursor) return { scores: hasStats ? scores : null, records };
    if (cursors.has(page.cursor)) throw new Error("Repeated Resort match cursor");
    cursors.add(page.cursor);
    params.cursor = page.cursor;
  }
}

export async function resortSeasonStats(league, request = getJson) {
  // The Season 1 snapshot preserves team rosters for old ties and serves as a dated outage fallback.
  let archive;
  if (league.leaderboard === "season-1") {
    const file = new URL("./resort/season-1-scores.json", import.meta.url);
    archive = await request(file, { cache: "no-cache" }).catch(() => null);
    if (archive?.leaderboard !== league.leaderboard || !Number.isFinite(archive?.through)) archive = null;
  }
  const live = await resortHistoryStats(league, archive?.teams || {}, request).catch(() => null);
  return {
    scores: live?.scores ?? archive?.scores ?? null,
    records: live?.records ?? null,
    archivedThrough: !live?.scores && archive?.scores ? archive.through : null,
  };
}
