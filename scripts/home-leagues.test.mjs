import assert from "node:assert/strict";
import test from "node:test";
import { rankedSeasonInfo, normalizeSheetStandings, scoreLabel, matchPlayers, proLeaguePlayerTeams } from "../home-leagues-data.mjs";
import { archivedRankedSeasons } from "../ranked/archived-rankings.mjs";
import { mapRows, rankDivisionRows, buildHeadToHeadByDivision } from "../superleague/standings.mjs";

import { rankedLeague, liveStandings, standingsRows, matchAge } from "../ranked/data.mjs";
import { summarizeRoundScores } from "./resort-round-stats.mjs";
import { resortHistoryStats, resortSeasonStats } from "../ranked/resort-stats.mjs";
import { podium, standingsTable } from "../ranked/table.mjs";

test("full season rankings follow cursors while previews stop at 25", async () => {
  const league = rankedLeague("resort", 1);
  const entries = Array.from({ length: 30 }, (_, i) => ({ rank: i + 1, elo: 2000 - i, matches: 20, count_placement_1: 5, display_name: "<Player>" }));
  const requests = [];
  const request = async (url, options) => {
    assert.equal(options.cache, "no-store");
    assert.equal(url.searchParams.get("fresh"), "1");
    assert.equal(url.origin, "https://nssr-teamup-api.nextweekmedia.workers.dev");
    assert.equal(url.searchParams.get("leaderboard"), "season-1");
    requests.push(url.href);
    const next = url.searchParams.has("cursor");
    return { leaderboard: "season-1", entries: next ? entries.slice(25) : entries.slice(0, 25), cursor: next ? null : "next" };
  };
  const preview = await liveStandings(league, 25, request);
  assert.equal(preview.length, 25);
  assert.equal(requests.length, 1);
  assert.equal(preview[0].rate, 25);
  assert.match(podium(preview.slice(0, 3), league), /1st/);
  const html = podium(preview.slice(0, 3), league) + standingsTable(preview.slice(3), league);
  assert.equal((html.match(/is-qualified/g) || []).length, 16);
  assert.doesNotMatch(html, /<Player>/);
  assert.doesNotMatch(standingsTable(preview, rankedLeague("nss", 14)), /is-qualified/);
  const full = await liveStandings(league, Infinity, request);
  assert.equal(full.at(-1).rank, 30);
  assert.equal(requests.length, 3);
  assert.equal(rankedLeague("resort", 2).leaderboard, "season-2");
  await assert.rejects(liveStandings(league, Infinity, async () => ({leaderboard:"season-1",entries:[],cursor:"again"})), /Repeated/);
  await assert.rejects(liveStandings(league, 25, async () => ({leaderboard:"season-14",entries:[]})), /Unexpected/);
});

test("ranked names and avatars share same-tab profile links for either game", () => {
  const id = "1060731947812388915";
  const [player] = standingsRows([{ rank: 1, elo: 2000, player_id: id, display_name: "Player" }]);
  for (const league of [rankedLeague("nss", 1), rankedLeague("nss", 14), rankedLeague("resort", 1)]) {
    for (const html of [podium([player], league), standingsTable([player], league, true)]) {
      assert.match(html, new RegExp(`<a [^>]*href="/player\\.html\\?id=${id}"[^>]*>\\s*<img[^>]+>[\\s\\S]*?Player[\\s\\S]*?</a>`));
      assert.doesNotMatch(html, /target="_blank"|teamupgg\.com/);
    }
    assert.doesNotMatch(standingsTable([{ ...player, id: "" }], league), /href=/);
  }
});

test("historical tables retain every ranked player, ties, missing stats and exact legacy IDs", async (t) => {
  const published = [
    { season: 1, position: 1, rank: 1, discord_user_id: "1060731947812388915", player_name: "Winner", rating: 2404 },
    { season: 1, position: 2, rank: 2, discord_user_id: null, player_name: "Runner up", rating: 2000 },
    { season: 1, position: 3, rank: 2, discord_user_id: null, player_name: "Tied", rating: 2000 },
    { season: 2, position: 1, rank: 1, discord_user_id: "1201659929421959222", player_name: "Next winner", rating: 2593 },
  ];
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) });
    return new Response(JSON.stringify(published), { headers: { "Content-Type": "application/json" } });
  });
  const seasons = await archivedRankedSeasons();
  assert.match(requests[0].url, /\/rest\/v1\/rpc\/published_archived_rankings$/);
  assert.deepEqual(requests[0].body, { p_competition: "ranked" });
  assert.deepEqual(seasons.map(season => season.season), [1, 2]);
  const rows = standingsRows(seasons[0].payload.entries);
  assert.deepEqual(rows.map(row => row.rank), [1,2,2]);
  assert.equal(rows[0].id, "1060731947812388915");
  assert.equal(rows[0].rate, null);
  assert.equal(standingsRows(seasons[1].payload.entries)[0].name, "Next winner");
  const archived = standingsRows([{rank:1, elo:1234, wins:0, win_rate:0, count_placement_1:3, matches:12}]);
  assert.equal(archived[0].rate, 25);
});

test("top-three finishes use each player's match count and preserve unavailable archive data", () => {
  const fixtures = [
    { matches: 10, count_placement_1: 2, count_placement_2: 3, count_placement_3: 1, count_placement_4: 4 },
    { matches: 6, count_placement_2: 3, count_placement_4: 3 },
    { matches: 2, count_placement_4: 2 },
    { matches: 3, count_placement_1: 0, count_placement_2: 0, count_placement_3: 1 },
    { matches: 10, wins: 2 },
    { matches: 10, count_placement_1: 2 },
    { matches: 0 },
  ];
  const rows = standingsRows(fixtures.map((entry, i) => ({ ...entry, rank: i + 1, elo: 1500 })));
  assert.deepEqual(rows.map(row => row.topThreeRate), [60, 50, 0, 100 / 3, null, null, null]);
  for (const league of [rankedLeague("nss", 14), rankedLeague("resort", 1)]) {
    assert.match(standingsTable(rows, league, true), /data-sort="top-three">Top 3 %/);
    assert.match(standingsTable(rows, league, true), /data-sort-value="0">0%/);
    assert.doesNotMatch(standingsTable(rows, league), /Top 3 %/);
  }
});

test("ticker recency changes at minute and hour boundaries", () => {
  assert.deepEqual([0, 59, 60, 119, 1440].map(minutes => matchAge(0, minutes * 60000)), ["0m ago", "59m ago", "1h ago", "1h ago", "24h ago"]);
});

test("Pro League previews retain tied ranks, zero scores and blank scores", () => {
  const rows = [[2, "", "Bob", 0], [1, "", "Alice", -20], [2, "", "Cat", ""], ["Rank", "", "Name", "Score"]];
  assert.deepEqual(normalizeSheetStandings(rows), [
    { rank: 1, name: "Alice", score: -20 }, { rank: 2, name: "Bob", score: 0 }, { rank: 2, name: "Cat", score: null },
  ]);
  assert.deepEqual([-20, 0, 2, null].map(scoreLabel), ["-20", "E", "+2", "—"]);
});

test("Pro League player colors follow the canonical team-and-four-player roster blocks", () => {
  const rows = [["Rank","","Team/Player"], [1,"","Daggers"], [1,""," Ricardo "], [2,"","Ap13"], [3,"","Dan"], [4,"","Vinny"], [],
    [2,"","Treemeisters"], [5,"","NWN Aidan"], [6,"","Cona"], [7,"","Noelle"], [8,"","Zen"]];
  const teams = proLeaguePlayerTeams(rows);
  assert.equal(teams.size, 8);
  assert.equal(teams.get("RICARDO"), "Daggers");
  assert.equal(teams.get("VINNY"), "Daggers");
  assert.equal(teams.get("NWN AIDAN"), "Treemeisters");
  assert.equal(teams.get("ZEN"), "Treemeisters");
  assert.equal(teams.has("DAGGERS"), false);
  const withVacancy = rows.map(row => row[2] === "Ap13" ? [] : row);
  const remaining = proLeaguePlayerTeams(withVacancy);
  assert.equal(remaining.size, 7);
  assert.equal(remaining.get("VINNY"), "Daggers");
  assert.equal(remaining.get("NWN AIDAN"), "Treemeisters");
  assert.equal(remaining.has("TREEMEISTERS"), false);
});

test("recent match results preserve tied finishes and unrated players", () => {
  const players = matchPlayers({ results: [
    { place: 3, players: [{ player_id: "c", delta: null }] },
    { place: 1, players: [{ player_id: "a", delta: 20 }, { player_id: "b", delta: 15 }] },
  ] });
  assert.deepEqual(players.map(player => [player.player_id, player.place, player.delta]), [["a",1,20],["b",1,15],["c",3,null]]);
});

test("shared Super League standings honor head-to-head and legacy season rules", () => {
  const rows = mapRows([["Alice", 2, 1, 4, 3, 2], ["Bob", 2, 1, 6, 2, -8]]);
  const result = Array(20).fill("");
  Object.assign(result, { 1: "Division 1", 3: "Alice", 10: "W", 12: "Bob", 19: "L" });
  const h2h = buildHeadToHeadByDivision([result]);
  assert.deepEqual(rankDivisionRows(rows, "Division 1", h2h).map(row => row.player), ["Alice", "Bob"]);
  assert.deepEqual(rankDivisionRows(rows, "Division 1", h2h, false).map(row => row.player), ["Bob", "Alice"]);
  const ties = rankDivisionRows(mapRows([["Alice",1,1,3,3,0],["Bob",1,1,3,3,0]]), "Division 2", new Map());
  assert.deepEqual(ties.map(row => row.rank), ["T1", "T1"]);
});


test("season configuration controls canonical API keys and leaderboard links", () => {
  assert.deepEqual(rankedSeasonInfo("Season_14"), {season:14, leaderboard:"season-14", url:"https://teamupgg.com/l/1069003073311211601/season-14"});
  assert.equal(rankedSeasonInfo("Season_15").leaderboard, "season-15");
  assert.equal(rankedSeasonInfo("Season_13").leaderboard, "Season_13");
  assert.throws(() => rankedSeasonInfo("unknown"), /Invalid/);
});

test("Resort round scores use each player's course and preserve zero, signed scores and missing rounds", () => {
  const data = summarizeRoundScores({
    format: "team-up-backup", leaderboard_info: { client_id: "DISCORD|1550493522451234847", leaderboard: "season-1", match_count: 4 },
    history: [
      { ts: 1, player_stats: { 1: { course: "18-hole", score: "-18" }, 2: { course: "9-hole", score: 0 } } },
      { ts: 2, player_stats: { 1: { course: "9-hole", score: "+2" }, 2: { course: "18-hole", score: "" } } },
      { ts: 3, player_stats: { 1: { course: "18-hole", score: -23 }, 2: { course: "unknown", score: -50 } } },
      { ts: 4, player_stats: { 1: { course: "18-hole", score: null } } },
    ],
  });
  assert.deepEqual(data.scores, {
    1: { "18-hole": { rounds: 2, total: -41, best: -23 }, "9-hole": { rounds: 1, total: 2, best: 2 } },
    2: { "9-hole": { rounds: 1, total: 0, best: 0 } },
  });
  const league = rankedLeague("resort", 1);
  const rows = standingsRows([{ rank: 1, elo: 1800, player_id: "1", wins: 1, matches: 4 }]);
  const stats = { scores: data.scores, records: new Map([["1", { wins: 3, losses: 1, ties: 1 }]]) };
  const html = standingsTable(rows, league, true, stats);
  assert.deepEqual([...html.matchAll(/data-sort="([^"]+)"/g)].map(match => match[1]),
    ["rank", "rating", "win", "top-three", "opponent", "wins", "matches", "18-hole-avg", "18-hole-best", "9-hole-avg", "9-hole-best"]);
  assert.match(html, /3W · 1L · 1T">60%/);
  assert.match(html, /2 recorded rounds">-20.5<\/td><td data-sort-value="-23">-23/);
  assert.match(html, /1 recorded round">\+2<\/td><td data-sort-value="2">\+2/);
  const rounding = standingsTable(rows, league, true, { scores: { 1: { "18-hole": { rounds: 20, total: -359, best: -24 } } } });
  assert.match(rounding, /data-sort-value="-17.95" title="20 recorded rounds">-18<\/td>/);
  assert.match(html, /data-sort-value="60" title="3W · 1L · 1T"/);
  assert.doesNotMatch(standingsTable(rows, league), /data-sort/);
  for (const other of [standingsTable(rows, league), standingsTable(rows, rankedLeague("nss", 14), true)]) {
    assert.doesNotMatch(other, /1v1 %|18-hole|9-hole/i);
  }
});

test("opponent results include multiplayer ties and omit teammates across paginated history", async () => {
  const league = rankedLeague("resort", 1);
  function match(timestamp, sizes, finishes) {
    return { timestamp, team_sizes: sizes, results: finishes.map(([place, ...ids]) => ({ place, players: ids.map(player_id => ({ player_id })) })) };
  }
  const first = match(2, [1, 1, 1, 1], [[1, "a"], [2, "b", "c"], [4, "d"]]);
  const second = match(1, [1, 1, 2], [[1, "a", "b", "c"], [4, "d"]]);
  const { records } = await resortHistoryStats(league, { 1: [["b", "c"]] }, async url => {
    const next = url.searchParams.has("cursor");
    return { leaderboard: league.leaderboard, matches: next ? [first, second] : [first], cursor: next ? null : "next" };
  });
  assert.deepEqual(records.get("b"), { wins: 2, losses: 1, ties: 2 });
  assert.deepEqual(records.get("a"), { wins: 4, losses: 0, ties: 2 });
  assert.deepEqual(records.get("d"), { wins: 0, losses: 6, ties: 0 });
});

test("Resort history uses the authenticated proxy and pairs each player's score with their own course", async () => {
  const league = rankedLeague("resort", 1);
  const side = (id, course, score) => ({ place: 1, players: [{ player_id: id, stats: { course, score } }] });
  const match = (id, results) => ({ match_id: id, timestamp: 1234, results });
  const first = match("one", [side("1", "18-hole", -19), side("2", "9-hole", 0)]);
  const second = match("two", [side("1", "9-hole", "+2"), side("2", "18-hole", null)]);
  const third = match("three", [side("1", "18-hole", -21)]);
  const seen = [];
  const stats = await resortSeasonStats(league, async url => {
    if (url.protocol === "file:") return { leaderboard: "season-1", through: 1234, scores: { archive: {} } };
    assert.equal(url.origin, league.rankingsApi.split("/v1/")[0]);
    assert.equal(url.searchParams.get("include"), "stats");
    assert.equal(url.searchParams.get("fresh"), "1");
    const cursor = url.searchParams.get("cursor");
    seen.push(cursor);
    return { leaderboard: league.leaderboard, stat_definitions: {}, matches: cursor ? [first, second, third] : [first], cursor: cursor ? null : "next" };
  });
  assert.deepEqual(seen, [null, "next"]);
  assert.deepEqual(stats.scores, {
    1: { "18-hole": { rounds: 2, total: -40, best: -21 }, "9-hole": { rounds: 1, total: 2, best: 2 } },
    2: { "9-hole": { rounds: 1, total: 0, best: 0 } },
  });
  assert.equal(stats.archivedThrough, null);
});

test("a failed history page never publishes partial totals as live", async () => {
  const league = rankedLeague("resort", 1);
  const archive = { leaderboard: league.leaderboard, through: 123, scores: { archived: {} } };
  const stats = await resortSeasonStats(league, async url => {
    if (url.protocol === "file:") return archive;
    if (!url.searchParams.has("cursor")) return { leaderboard: league.leaderboard, matches: [], cursor: "next" };
    throw new Error("upstream unavailable");
  });
  assert.deepEqual(stats.scores, archive.scores);
  assert.equal(stats.archivedThrough, 123);
  assert.equal(stats.records, null);
});
