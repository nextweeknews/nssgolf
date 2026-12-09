import assert from "node:assert/strict";
import test from "node:test";
import { rankedSeasonInfo, normalizeSheetStandings, scoreLabel, matchPlayers, proLeaguePlayerTeams } from "../home-leagues-data.mjs";
import { archivedRankedSeasons } from "../ranked/archived-rankings.mjs";
import { mapRows, rankDivisionRows, buildHeadToHeadByDivision } from "../superleague/standings.mjs";

import { rankedLeague, liveStandings, standingsRows, matchAge } from "../ranked/data.mjs";
import { summarizeRoundScores } from "./resort-round-stats.mjs";
import { packMatch, personalBests, resortHistoryStats, resortPlayerHistory, resortSeasonStats, seasonStats, unpackMatch } from "../ranked/resort-stats.mjs";
import { avatarAttrs, avatarChoices, podium, standingsSkeleton, standingsTable, usableAvatar } from "../ranked/table.mjs";
import { applyServerAvatars, serverAvatars } from "../ranked/avatars.mjs";
import { countdown, localDateTime, seasonDates } from "../ranked/season-dates.mjs";
import { matchResultsCard, matchResultsTitle, playerMatchPage } from "../ranked/match-history.mjs";
import { markPersonalBests, matchCard, matchFormat, matchFullTime, matchList, matchPopover, matchTime, recentMatchPage, recentMatchSkeleton, roundKey } from "../ranked/matches.mjs";
import { attachTooltips, comparisonHtml, comparisonPanel, eloPoints, finishCounts, headToHead, niceRange, niceStep, ordinal, placePeakLabel, playerDetail, scoreBins, seasonSummary } from "../ranked/player-detail.mjs";

test("loading and unavailable player details do not register chart tooltip handlers", () => {
  attachTooltips({ querySelector: () => null, addEventListener: () => assert.fail("no chart is present") });
});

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
  assert.doesNotMatch(standingsTable(preview, rankedLeague("nss", 14)), /is-qualified|qualifier-cutoff/);
  // The qualification note sits directly beneath rank 16, spanning every column after the rank.
  const previewTable = standingsTable(preview.slice(3), league);
  assert.equal((previewTable.match(/qualifier-cutoff"/g) || []).length, 1);
  assert.match(previewTable, /data-rank="16"[\s\S]*?<\/tr><tr class="qualifier-cutoff"><td><\/td><td colspan="3">[\s\S]*?Top 16 qualify for Resort World Trophy<\/span><\/span><\/td><\/tr><tr data-rank="17"/);
  assert.match(standingsTable(preview, league, true), /qualifier-cutoff"><td><\/td><td colspan="11">/);
  // While the season's matches load, the 1v1 and round columns hold placeholders instead of dashes.
  const pending = standingsTable(preview, league, true, { pending: true });
  assert.equal(pending.match(/cell-skeleton/g).length, preview.length * 5);
  assert.doesNotMatch(standingsTable(preview, league, true), /cell-skeleton/);
  assert.doesNotMatch(standingsTable(preview.slice(0, 16), league), /qualifier-cutoff/);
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
    // The full Resort table opens a season detail row instead; its profile link lives in that row.
    const expands = league.game === "resort";
    for (const html of [podium([player], league), standingsTable([player], league), ...(expands ? [] : [standingsTable([player], league, true)])]) {
      assert.match(html, new RegExp(`<a [^>]*href="/player\\.html\\?id=${id}"[^>]*>\\s*<img[^>]+>[\\s\\S]*?Player[\\s\\S]*?</a>`));
      assert.doesNotMatch(html, /target="_blank"|teamupgg\.com/);
    }
    if (expands) {
      const html = standingsTable([player], league, true);
      assert.match(html, new RegExp(`<tr data-rank="1" data-player="${id}"[^>]*>[\\s\\S]*?<button type="button" class="ranking-player ranking-toggle" title="Player" aria-expanded="false" aria-controls="player-detail-${id}"><img`));
      assert.doesNotMatch(html, /href=/);
    }
    assert.doesNotMatch(standingsTable([{ ...player, id: "" }], league), /href=/);
  }
});

test("Elo points step through rating changes made outside matches and end on the current rating", () => {
  const history = [
    { timestamp: 1, place: 1, oldElo: 2000, newElo: 2012, delta: 12 },
    { timestamp: 2, place: 4, oldElo: 2098, newElo: 2090, delta: -8 },
    { timestamp: 3, place: 2, oldElo: 2090.4, newElo: 2097, delta: 7 },
  ];
  const points = eloPoints(history, 2107);
  assert.deepEqual(points.map(point => point.elo), [2000, 2012, 2098, 2090, 2097, 2107]);
  assert.deepEqual(points.filter(point => point.adjustment).map(point => [point.delta, point.timestamp]), [[86, 2], [10, null]]);
  assert.deepEqual(points.filter(point => point.number).map(point => point.number), [1, 2, 3]);
  // Sub-point differences, a matching rating and an unranked zero add no step.
  assert.equal(eloPoints(history, 2097).length, 5);
  assert.equal(eloPoints(history, 0).length, 5);
  assert.equal(eloPoints(history).length, 5);
  assert.equal(seasonSummary(history, 2107).peak, 2107);
  assert.equal(seasonSummary(history).peak, 2098);
});

test("player season detail builds Elo, finishes and stacked score bins from match history", () => {
  const history = [
    { timestamp: 1, place: 2, oldElo: 1500, newElo: 1504, delta: 4, course: "18-hole", score: -20 },
    { timestamp: 2, place: 1, oldElo: 1504, newElo: 1515, delta: 11, course: "18-hole", score: -22 },
    { timestamp: 3, place: 5, oldElo: 1515, newElo: 1506, delta: -9, course: "18-hole", score: -20 },
    { timestamp: 4, place: 1, oldElo: 1506, newElo: 1512, delta: 6, course: "9-hole", score: 0 },
    { timestamp: 5, place: 3, oldElo: null, newElo: null, delta: null, course: null, score: null },
  ];
  assert.deepEqual(eloPoints(history).map(point => point.elo), [1500, 1504, 1515, 1506, 1512]);
  assert.deepEqual(finishCounts(history), [{ place: 1, count: 2 }, { place: 2, count: 1 }, { place: 3, count: 1 }, { place: 5, count: 1 }]);
  const { rounds, bins } = scoreBins(history, "18-hole");
  assert.equal(rounds, 3);
  assert.deepEqual(bins.map(bin => [bin.score, bin.total]), [[-22, 1], [-21, 0], [-20, 2]]);
  assert.deepEqual(bins[2].groups, { 1: 0, 2: 1, 3: 0, rest: 1 });
  assert.deepEqual(scoreBins(history, "9-hole").bins.map(bin => bin.score), [0]);

  const league = rankedLeague("resort", 1);
  const html = playerDetail({ id: "11", name: "Ace <b>" }, history, league);
  // The detail ends in three actions: the two modals and the player's page.
  assert.match(html, /<div class="player-detail-actions">\s*<button[^>]*data-detail-action="compare" aria-haspopup="dialog">Compare players<\/button>\s*<button[^>]*data-detail-action="matches"[^>]*>Recent matches<\/button>\s*<a class="site-button" href="\/player\.html\?id=11" aria-label="View Ace &lt;b&gt;’s profile">View profile<\/a>/);
  assert.doesNotMatch(html, /h2h-search/);
  assert.match(html, /aria-label="Elo over Season 1">\s*<div class="player-chart" data-chart="elo">/);
  assert.doesNotMatch(html, /Elo · Season/);
  // Each place is its own segment, separated by the bar's gaps, with its place and count in the tooltip.
  assert.equal((html.match(/class="finish-segment is-/g) || []).length, 4);
  assert.match(html, /data-tip="5th place&#10;1 time \(20%\)"><span class="finish-label" aria-hidden="true">5th<\/span>/);
  assert.match(html, /class="finish-segment is-rest"/);
  // Finishes and scores sit on the background without legends; the score charts are titled by course.
  assert.doesNotMatch(html, /finish-legend|Round scores<\/h3>/);
  assert.match(html, /<figcaption>18-Hole Scores<\/figcaption>[\s\S]*<figcaption>9-Hole Scores<\/figcaption>/);
  const loading = playerDetail({ id: "11" }, undefined, league);
  assert.match(loading, /aria-busy="true"[\s\S]*Loading match history/);
  // The loading detail mirrors the loaded panels, with a wider score silhouette for 18 holes than for 9.
  assert.equal((loading.match(/data-course="18-hole"><div class="skeleton-plot score-skeleton" aria-hidden="true">(.*?)<\/div>/)[1].match(/<span/g) || []).length, 12);
  assert.equal((loading.match(/data-course="9-hole"><div class="skeleton-plot score-skeleton" aria-hidden="true">(.*?)<\/div>/)[1].match(/<span/g) || []).length, 5);
  // Comparing waits for this player's matches; recent matches and the profile do not.
  assert.match(loading, /<div class="finish-bar skeleton">[\s\S]*data-detail-action="compare" aria-haspopup="dialog" disabled>[\s\S]*data-detail-action="matches" aria-haspopup="dialog">/);
  assert.match(playerDetail({ id: "11" }, null, league), /unavailable/);
  assert.deepEqual(niceRange([1075, 2722]), { low: 1000, high: 3000, step: 500 });
  assert.equal(niceStep(28, 4, [1, 2, 5, 10]), 10);
  assert.equal(niceStep(3, 4, [1, 2, 5, 10]), 1);
  assert.equal(ordinal(11), "11th");
  assert.equal(ordinal(22), "22nd");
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

test("match recency changes at minute and hour boundaries", () => {
  assert.deepEqual([0, 59, 60, 119, 1440].map(minutes => matchAge(0, minutes * 60000)), ["0m ago", "59m ago", "1h ago", "1h ago", "24h ago"]);
});

test("recent matches sidebar lists finishing order with score, Elo and change, newest first", () => {
  const resort = (timestamp, course) => ({ timestamp, results: [
    { place: 2, players: [{ player_id: "22", display_name: "Second <b>", new_elo: 1499.6, delta: -4, stats: { course, score: "0" } }] },
    { place: 1, players: [{ player_id: "11", display_name: "First", new_elo: 1510, delta: 6, stats: { course, score: -3 } }] },
  ] });
  const now = Date.UTC(2026, 11, 7, 12);
  const card = matchCard(resort(now - 5 * 60000, "9-hole"), new Map([["11", { avatar: "https://cdn.example/a.png" }]]), now);
  assert.match(card, /recent-match-format">9-hole Match</);
  assert.match(card, /<article class="recent-match">/);
  // A match recorded without scores drops the score column's band.
  assert.match(matchCard({ timestamp: now, results: [{ place: 1, players: [{ player_id: "1", new_elo: 1000, delta: 0 }] }] }, new Map(), now), /<article class="recent-match no-scores">/);
  assert.match(card, />5m ago<\/time>/);
  assert.ok(card.indexOf("First") < card.indexOf("Second"));
  assert.match(card, /Second &lt;b&gt;/);
  assert.match(card, /href="\/player\.html\?id=11"/);
  assert.match(card, /src="https:\/\/cdn\.example\/a\.png"/);
  assert.match(card, /Score <\/span>-3</);
  assert.match(card, /Score <\/span>E</);
  assert.match(card, /Elo <\/span>1500</);
  assert.match(card, /delta gain"><span class="recent-match-label">Change <\/span>▲6</);
  assert.match(card, /delta loss"><span class="recent-match-label">Change <\/span>▼4</);
  assert.equal(matchFormat(resort(0, "18-hole")), "18-hole Match");
  assert.equal(matchFormat({ results: [{ place: 1, players: [{ player_id: "1" }] }] }), "Ranked Match");

  const list = matchList([resort(now - 7200000, "18-hole"), resort(now - 60000, "9-hole")], new Map(), now);
  assert.match(list, /recent-match-list has-scores/);
  assert.ok(list.indexOf("9-hole Match") < list.indexOf("18-hole Match"));
  const nss = matchList([{ timestamp: now, results: [{ place: 1, players: [{ player_id: "1", new_elo: 1000, delta: 0 }] }] }], new Map(), now);
  assert.doesNotMatch(nss, /has-scores|>Score</);
  assert.match(nss, /Change <\/span>0</);

  // A chart popover shows the exact local time, the column labels and the hovered player, without links.
  const popover = matchPopover(resort(now - 7200000, "18-hole"), new Map(), "22");
  assert.match(popover, /match-popover recent-match-list has-scores/);
  assert.match(popover, new RegExp(`<time datetime="[^"]+">${matchFullTime(now - 7200000)}</time>`));
  assert.doesNotMatch(popover, /data-ts=|href=/);
  assert.match(popover, /recent-match-columns has-scores/);
  assert.match(popover, /<li class="is-silver is-self" data-round="[^"]+">/);
});

test("recent match times switch from relative ages to dates after a day", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  assert.equal(matchTime(now - 20000, now), "Just now");
  assert.equal(matchTime(now + 5000, now), "Just now");
  assert.equal(matchTime(now - 60000, now), "1m ago");
  assert.equal(matchTime(now - 23 * 3600000, now), "23h ago");
  assert.equal(matchTime(Date.UTC(2026, 11, 5, 12), now), "Dec 5");
  assert.equal(matchTime(Date.UTC(2025, 5, 1, 12), now), "Jun 1, 2025");
});

test("season highlights use Team Up streaks and head-to-heads compare shared matches", () => {
  const roster = (...players) => players.map(([id, place, score]) => ({ id, place, course: "18-hole", score }));
  const m1 = roster(["a", 1, -24], ["b", 2, -22], ["c", 3, -20]);
  const m2 = roster(["a", 3, -19], ["b", 1, -25]);
  const m3 = roster(["a", 1, -23], ["c", 2, -21]);
  const m4 = roster(["a", 2, -22], ["b", 2, -22]);
  const a = [
    { timestamp: Date.UTC(2026, 10, 1, 12), place: 1, oldElo: 1500, newElo: 1530, delta: 30, streak: 1, course: "18-hole", score: -24, roster: m1 },
    { timestamp: Date.UTC(2026, 10, 2, 12), place: 3, oldElo: 1530, newElo: 1510, delta: -20, streak: -1, course: "18-hole", score: -19, roster: m2 },
    { timestamp: Date.UTC(2026, 10, 3, 12), place: 1, oldElo: 1510, newElo: 1540, delta: 30, streak: 1, course: "18-hole", score: -23, roster: m3 },
    { timestamp: Date.UTC(2026, 10, 4, 12), place: 2, oldElo: 1540, newElo: 1535, delta: -5, streak: 2, course: "18-hole", score: -22, roster: m4 },
  ];
  const summary = seasonSummary(a);
  assert.equal(summary.peak, 1540);
  assert.equal(summary.peakAt, Date.UTC(2026, 10, 3, 12));
  // Team Up's reported streaks win over the derived run of first places.
  assert.equal(summary.currentStreak, 2);
  assert.equal(summary.longestStreak, 2);
  assert.deepEqual(summary.courses["18-hole"], { rounds: 4, average: -22, best: -24 });
  assert.equal(summary.courses["9-hole"], null);
  const derived = seasonSummary(a.map(match => ({ ...match, streak: null })));
  assert.deepEqual([derived.currentStreak, derived.longestStreak], [0, 1]);

  const record = headToHead(a, "b");
  assert.deepEqual([record.meetings.length, record.ahead, record.behind, record.same], [3, 1, 1, 1]);
  assert.deepEqual(record.meetings[1], { timestamp: Date.UTC(2026, 10, 2, 12), place: 3, opponentPlace: 1, course: "18-hole", score: -19, opponentScore: -25 });
  assert.equal(headToHead(a, "nobody").meetings.length, 0);

  const rowA = { id: "a", name: "Ace", rank: 2, rating: 1535, rate: 50, topThreeRate: 100, matches: 4 };
  const rowB = { id: "b", name: "Bee <i>", rank: 1, rating: 1600, rate: 60, topThreeRate: 90, matches: 3 };
  const html = comparisonHtml({ row: rowA, history: a }, { row: rowB, history: [] });
  assert.match(html, /<strong>1<\/strong><span>Ace<\/span>/);
  assert.match(html, /Bee &lt;i&gt;/);
  assert.match(html, /3 shared matches · 1 same place/);
  assert.match(html, /<td>2<\/td><th scope="row">Rank<\/th><td class="is-better is-b">1<\/td>/);
  assert.match(html, /<td class="is-better is-a">100%<\/td><th scope="row">Top 3 %<\/th><td>90%<\/td>/);
  assert.match(html, /<td>-22<\/td><th scope="row">18-hole average<\/th><td>—<\/td>/);
  assert.match(playerDetail({ id: "a", name: "Ace" }, a, rankedLeague("resort", 1)),
    /<h3>Finishes<\/h3><div class="finish-streaks"><span class="finish-streak"><span class="finish-streak-label">Current streak<\/span><strong><span aria-hidden="true">🔥<\/span>\d+<\/strong>[\s\S]*Longest streak/);
  // The comparison modal's search uses the page's player list.
  assert.match(comparisonPanel({ id: "a", name: "Ace" }, "names"), /Compare Ace with<\/span><input type="search" class="site-input" list="names"[\s\S]*class="h2h-result"[\s\S]*class="chart-tooltip"/);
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

test("avatars prefer the league server's, then general avatars, then the golf logo", async () => {
  const server = "https://cdn.discordapp.com/guilds/1069003073311211601/users/11/avatars/a.png";
  const general = "https://cdn.discordapp.com/avatars/11/b.png";
  // Discord's default placeholder and non-https values count as no avatar.
  assert.equal(usableAvatar("https://cdn.discordapp.com/embed/avatars/3.png"), null);
  assert.equal(usableAvatar("http://example.com/a.png"), null);
  assert.deepEqual(avatarChoices(server, [general, server], null), [server, general]);
  assert.equal(avatarAttrs("11", server, [general]), `src="${server}" data-fallback="${general}" data-avatar-id="11"`);
  assert.equal(avatarAttrs("", "https://cdn.discordapp.com/embed/avatars/0.png"), 'src="/logos/golf-small.png"');

  // Members are looked up in the league's own server, in batches, and lead the Team Up avatars.
  const queries = [];
  const client = { from: table => {
    const query = { table, filters: {} };
    queries.push(query);
    const chain = {
      select: columns => { query.columns = columns; return chain; },
      eq: (column, value) => { query.filters[column] = value; return chain; },
      in: (column, values) => {
        query.ids = values;
        return Promise.resolve({ data: values.filter(id => id === "11" || id === "12").map(id => ({
          discord_user_id: id,
          server_avatar_url: id === "11" ? server : "https://cdn.discordapp.com/embed/avatars/1.png",
          avatar_url: id === "11" ? general : null,
        })) });
      },
    };
    return chain;
  } };
  const ids = ["11", "12", "x", ...Array.from({ length: 80 }, (_, index) => String(100 + index))];
  const members = await serverAvatars(rankedLeague("nss", 13), ids, client);
  assert.equal(queries.length, 2);
  assert.ok(queries.every(query => query.table === "discord_guild_members" && query.filters.guild_id === "1069003073311211601"));
  assert.equal(queries.flatMap(query => query.ids).length, 82);
  // NSSR members have their own table, which is already limited to that server.
  const resortQueries = queries.length;
  await serverAvatars(rankedLeague("resort", 1), ["11"], client);
  assert.equal(queries[resortQueries].table, "nssr_discord_guild_members");
  assert.deepEqual(queries[resortQueries].filters, {});

  const players = [
    { id: "11", avatar: "https://cdn.discordapp.com/avatars/11/old.png" },
    { id: "12", avatar: "https://cdn.discordapp.com/avatars/12/c.png" },
    { id: "13", avatar: null },
  ];
  applyServerAvatars(players, members);
  assert.equal(players[0].avatar, server);
  assert.deepEqual(players[0].avatarFallbacks, ["https://cdn.discordapp.com/avatars/11/old.png", general]);
  // A member with only Discord's placeholder keeps their Team Up avatar; players outside the server are unchanged.
  assert.equal(players[1].avatar, "https://cdn.discordapp.com/avatars/12/c.png");
  assert.equal(players[2].avatar, null);
  // A failed lookup leaves the avatars alone.
  assert.equal((await serverAvatars(rankedLeague("nss", 13), ["11"], { from() { throw new Error("offline"); } })).size, 0);
  assert.match(standingsTable([{ id: "11", rank: 1, rating: 2000, name: "Ace", ...players[0] }], rankedLeague("nss", 13)), /data-fallback="[^"]+old\.png [^"]+b\.png" data-avatar-id="11"/);
});

test("a Resort player's own history comes from only their matches", async () => {
  const league = rankedLeague("resort", 1);
  const requests = [];
  const match = (id, timestamp, others) => ({ match_id: id, timestamp, results: [
    { place: 1, players: [{ player_id: "7", old_elo: 1500, new_elo: 1510, delta: 10, streak: 1, stats: { course: "18-hole", score: -20 } }] },
    ...others.map((other, index) => ({ place: index + 2, players: [{ player_id: other, new_elo: 1490 }] })),
  ] });
  const pages = {
    "": { leaderboard: "season-1", matches: [match("b", Date.UTC(2026, 10, 2), ["8"]), match("a", Date.UTC(2026, 10, 1), ["8", "9"])], cursor: "next" },
    next: { leaderboard: "season-1", matches: [match("a", Date.UTC(2026, 10, 1), ["8", "9"])], cursor: null },
  };
  const history = await resortPlayerHistory(league, 7, async url => {
    requests.push(url.searchParams);
    return pages[url.searchParams.get("cursor") || ""];
  });
  assert.equal(requests[0].get("player"), "7");
  assert.equal(requests[0].get("include"), "stats");
  assert.equal(requests[1].get("cursor"), "next");
  // Matches repeated across pages count once, oldest first, with the full roster and the match itself.
  assert.deepEqual(history.map(entry => entry.timestamp), [Date.UTC(2026, 10, 1), Date.UTC(2026, 10, 2)]);
  assert.deepEqual(history[0].roster.map(player => player.id), ["7", "8", "9"]);
  assert.equal(history[0].match.match_id, "a");
  assert.equal(history[1].score, -20);
});

test("a nonempty page without round statistics invalidates season scores including a cached repeat visit", async () => {
  const league = rankedLeague("resort", 2);
  const matches = { leaderboard: league.leaderboard, matches: [{ match_id: "m", timestamp: 100, results: [] }], cursor: null };
  const request = async url => url.searchParams.get("cursor") ? matches
    : { ...matches, matches: [{ ...matches.matches[0], match_id: "new" }], stat_definitions: {}, cursor: "more" };
  const store = new Map();
  const storage = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  assert.equal((await resortSeasonStats(league, request, storage)).scores, null);
  assert.equal((await resortSeasonStats(league, request, storage)).scores, null);
});

test("a repeat visit shows the cached Resort season topped up with the newest page, then re-checks it", async () => {
  const league = rankedLeague("resort", 2);
  const match = (id, timestamp, score) => ({ match_id: id, timestamp, versus: "ignored", team_sizes: [1, 1], results: [
    { place: 1, players: [{ player_id: "1", display_name: "Ace", old_elo: 1500, new_elo: 1510, delta: 10, matches: 9, streak: 1, stats: { course: "18-hole", score } }] },
    { place: 2, players: [{ player_id: "2", display_name: "Bo", old_elo: 1500, new_elo: 1490, delta: -10, streak: -1, stats: null }] },
  ] });
  // The compact cached form keeps what the stats, histories and popovers read.
  const sample = match("m1", 1000, -20);
  assert.deepEqual(unpackMatch(JSON.parse(JSON.stringify(packMatch(sample)))).results[0].players[0],
    { player_id: "1", display_name: "Ace", old_elo: 1500, new_elo: 1510, delta: 10, streak: 1, stats: { course: "18-hole", score: -20 } });
  assert.deepEqual(unpackMatch(packMatch(sample)).team_sizes, [1, 1]);

  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };
  let season = { "": { matches: [match("m3", 3000, -22), match("m2", 2000, -21)], cursor: "p2" }, p2: { matches: [match("m1", 1000, -20)], cursor: null } };
  const requests = [];
  const request = async url => {
    const cursor = url.searchParams.get("cursor") || "";
    requests.push(cursor);
    return { leaderboard: league.leaderboard, stat_definitions: {}, ...season[cursor] };
  };

  // First visit: the whole season, saved for next time.
  const first = await resortSeasonStats(league, request, storage);
  assert.deepEqual(requests, ["", "p2"]);
  assert.equal(first.scores[1]["18-hole"].rounds, 3);
  assert.equal(await first.refresh, null);

  // Next visit: one new match; the first page reaches a cached match, so the table needs one request.
  season = { "": { matches: [match("m4", 4000, -25), match("m3", 3000, -22)], cursor: "p2" }, p2: { matches: [match("m2", 2000, -21), match("m1", 1000, -20)], cursor: null } };
  requests.length = 0;
  const second = await resortSeasonStats(league, request, storage);
  assert.equal(second.scores[1]["18-hole"].rounds, 4);
  assert.equal(second.scores[1]["18-hole"].best, -25);
  assert.equal(second.histories.get("1").length, 4);
  assert.equal(second.histories.get("1")[3].match.results[0].players[0].display_name, "Ace");
  // The background re-read finds nothing new: one request for the table, then the whole season again.
  assert.equal(await second.refresh, null);
  assert.deepEqual(requests, ["", "", "p2"]);

  // A match removed upstream is corrected by the background re-read.
  season = { "": { matches: [match("m4", 4000, -25), match("m3", 3000, -22)], cursor: "p2" }, p2: { matches: [match("m2", 2000, -21)], cursor: null } };
  const third = await resortSeasonStats(league, request, storage);
  assert.equal(third.scores[1]["18-hole"].rounds, 4);
  const corrected = await third.refresh;
  assert.equal(corrected.scores[1]["18-hole"].rounds, 3);
  assert.equal(corrected.histories.get("1").length, 3);

  const offline = await resortSeasonStats(league, async () => { throw new Error("offline"); }, storage);
  assert.equal(offline.stale, true);
  assert.equal(offline.scores[1]["18-hole"].rounds, 3);
  assert.equal(await offline.refresh, null);

  // Unreadable storage falls back to the full season.
  const broken = { getItem: () => "{not json", setItem() { throw new Error("full"); }, removeItem() {} };
  requests.length = 0;
  assert.equal((await resortSeasonStats(league, request, broken)).scores[1]["18-hole"].rounds, 3);
  assert.deepEqual(requests, ["", "p2"]);
});

test("ranked seasons run three months to 10:00 US Central on the first of a month", () => {
  const nss = seasonDates("nss", 14);
  assert.equal(nss.end.at.toISOString(), "2027-01-01T16:00:00.000Z");
  assert.equal(`${nss.start.label} – ${nss.end.label}`, "October 1, 2026 – January 1, 2027");
  // Daylight time moves 10:00 Central to 15:00 UTC.
  assert.equal(seasonDates("nss", 13).start.at.toISOString(), "2026-07-01T15:00:00.000Z");
  assert.equal(`${seasonDates("nss", 1).start.label} – ${seasonDates("nss", 1).end.label}`, "July 1, 2023 – October 1, 2023");
  const resort = seasonDates("resort", 1);
  assert.equal(resort.end.at.toISOString(), "2027-02-01T16:00:00.000Z");
  assert.equal(resort.start.label, "November 1, 2026");
  assert.equal(seasonDates("resort", 2).end.label, "May 1, 2027");
  assert.equal(seasonDates("other", 1), null);

  const end = nss.end.at.getTime();
  assert.equal(countdown(end, end - ((24 * 86400 + 3 * 3600 + 5 * 60 + 9) * 1000)), "24d 03h 05m 09s");
  assert.equal(countdown(end, end - 999), null);
  assert.equal(countdown(end, end + 1000), null);
  // The end reads in the visitor's own zone.
  assert.equal(localDateTime(seasonDates("nss", 14).end.at, "America/Chicago"), "January 1, 2027 at 10:00 AM");
  assert.equal(localDateTime(seasonDates("nss", 14).end.at, "America/New_York"), "January 1, 2027 at 11:00 AM");
});

test("the peak label takes the nearest open space, clear of the line, gridlines and latest point", () => {
  const bounds = { x1: 46, y1: 2, x2: 398, y2: 220 };
  // Distance from a point to a segment, to check the label's clearance.
  const gap = ([px, py], [ax, ay], [bx, by]) => {
    const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
    return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
  };
  const clearOf = (box, line, margin) => {
    for (let x = box.x1; x <= box.x2; x += 2) for (const y of [box.y1, box.y2]) for (let i = 1; i < line.length; i++) if (gap([x, y], line[i - 1], line[i]) < margin) return false;
    return true;
  };

  // A lone peak with open space above: the label sits right above it, with a vertical leader.
  const simple = [[50, 200], [150, 120], [250, 200], [390, 210]];
  const above = placePeakLabel({ peak: [150, 120], size: [54, 10], line: simple, grid: [], bounds });
  assert.ok(above.box.y2 <= 106 && above.box.x1 < 150 && above.box.x2 > 150);
  assert.equal(Math.round(above.start[0]), 150);
  assert.ok(clearOf(above.box, simple, 7.9));

  // A gridline where that label would sit pushes it to a clear band.
  const gridded = placePeakLabel({ peak: [150, 120], size: [54, 10], line: simple, grid: [100], bounds });
  assert.ok(gridded.box.y2 < 95 || gridded.box.y1 > 105);

  // A jagged line hugging the peak: wherever the label goes, it keeps its distance from every segment.
  const jagged = [[50, 60], [70, 40], [90, 52], [110, 30], [130, 44], [150, 36], [170, 58], [398, 70]];
  const crowded = placePeakLabel({ peak: [110, 30], size: [54, 10], line: jagged, grid: [20, 80, 140], bounds });
  assert.ok(crowded && clearOf(crowded.box, jagged, 7.9));
  assert.ok(!(crowded.box.y1 < 25 && crowded.box.y2 > 15) && !(crowded.box.y1 < 85 && crowded.box.y2 > 75));

  // The latest point is kept clear when the peak is the last match.
  const rising = [[50, 200], [200, 120], [398, 40]];
  const last = placePeakLabel({ peak: [398, 40], size: [54, 10], line: rising, grid: [], bounds: { ...bounds, x2: 410 }, avoid: [{ x1: 393, y1: 35, x2: 403, y2: 45 }] });
  assert.ok(last.box.x2 < 393 - 8 || last.box.y2 < 35 - 8);
});

test("a player's recent matches page by cursor, ten at a time, newest first, in the results card format", async () => {
  const league = rankedLeague("resort", 1);
  const match = (id, timestamp, players) => ({ match_id: id, timestamp, results: players.map(([player_id, place, score, new_elo, delta]) => ({ place, players: [{ player_id, display_name: `P${player_id}`, new_elo, delta, stats: { course: "18-hole", score } }] })) });
  const pages = {
    "": { leaderboard: "season-1", matches: [match("m1", 100, [["2", 1, -20, 1510.4, 10], ["7", 2, -18, 1490, -10]]), match("m2", 300, [["7", 1, -25, 1530, 20], ["2", 2, -19, 1500, -10]])], cursor: "c1" },
    c1: { leaderboard: "season-1", matches: [match("m0", 50, [["7", 3, -12, 1480, -4], ["2", 1, -26, 1500, 0]])], cursor: null },
  };
  const urls = [];
  const request = async url => { urls.push(url); return pages[url.searchParams.get("cursor") || ""]; };
  const first = await playerMatchPage(league, "7", null, request);
  assert.deepEqual(first.matches.map(m => m.match_id), ["m2", "m1"]);
  assert.equal(first.cursor, "c1");
  assert.deepEqual(Object.fromEntries(["include", "limit", "player", "fresh"].map(key => [key, urls[0].searchParams.get(key)])), { include: "stats", limit: "10", player: "7", fresh: "1" });
  const second = await playerMatchPage(league, "7", first.cursor, request);
  assert.equal(urls[1].searchParams.get("cursor"), "c1");
  assert.deepEqual([second.matches.length, second.cursor], [1, null]);

  assert.equal(matchResultsTitle(first.matches[0]), "18-Hole Match Results");
  const card = matchResultsCard(first.matches[1], "7", new Map([["2", { name: "Two", avatar: "https://cdn.discordapp.com/avatars/2/a.png" }]]));
  assert.match(card, /<h3>18-Hole Match Results<\/h3><time datetime="1970-01-01T00:00:00\.100Z">/);
  assert.match(card, /<span>Place<\/span><span>Player<\/span><span>Score<\/span><span>Elo<\/span><span>\+\/−<\/span>/);
  // The opened player's row carries their medal; gains and losses are marked.
  assert.match(card, /<li class="is-silver is-self" data-round="[^"]+">[\s\S]*P7[\s\S]*-18<\/span>[\s\S]*1490<\/span>[\s\S]*match-result-delta loss"><span class="ranking-sr-only">Change <\/span>▼10/);
  assert.match(card, /<li class="is-gold" data-round="m1\|2">[\s\S]*src="https:\/\/cdn\.discordapp\.com\/avatars\/2\/a\.png[\s\S]*1510<\/span>[\s\S]*gain"><span class="ranking-sr-only">Change <\/span>▲10/);
});

test("loading standings render as a skeleton table with the real columns and inert sort buttons", () => {
  const league = rankedLeague("resort", 1);
  const html = standingsSkeleton(league, true, 4);
  assert.match(html, /<p class="ranking-sr-only">Loading standings…<\/p>/);
  assert.match(html, /<table class="ranking-table[^"]*is-loading"[^>]*aria-hidden="true"/);
  assert.equal((html.match(/<tr class="is-loading">/g) || []).length, 4);
  const heads = (html.match(/<th\b/g) || []).length;
  const firstRow = html.slice(html.indexOf('<tr class="is-loading">'));
  assert.equal((firstRow.slice(0, firstRow.indexOf("</tr>")).match(/<td\b/g) || []).length, heads);
  assert.doesNotMatch(html, /<button(?![^>]*disabled)[^>]*data-sort/);
  // With room for them, the qualifiers and their cutoff note sit where the standings will put them.
  const qualifiers = standingsSkeleton(league, true, 25);
  assert.match(qualifiers, /class="ranking-table[^"]*shows-cutoff/);
  assert.equal((qualifiers.match(/<tr class="is-loading is-qualified">/g) || []).length, 16);
  assert.match(qualifiers, /(<tr class="is-loading is-qualified">[\s\S]*?<\/tr>){16}<tr class="qualifier-cutoff">/);
  assert.equal((qualifiers.match(/<tr class="is-loading">/g) || []).length, 9);
  assert.doesNotMatch(standingsSkeleton(rankedLeague("nss", 14), true, 25), /qualifier-cutoff|is-qualified/);
});

test("a round that ties or beats the player's earlier best on that course is a personal best", () => {
  const match = (id, timestamp, rounds) => ({ match_id: id, timestamp, results: rounds.map(([player_id, place, course, score]) => ({ place, players: [{ player_id, display_name: `P${player_id}`, stats: { course, score } }] })) });
  const matches = [
    match("a", 100, [["7", 1, "18-hole", -10], ["8", 2, "18-hole", -5]]),
    match("b", 200, [["7", 2, "18-hole", -8], ["8", 1, "18-hole", -9]]),
    match("c", 300, [["7", 1, "9-hole", -4]]),
    match("d", 400, [["7", 1, "18-hole", -10]]),
    match("e", 500, [["7", 1, "9-hole", -6]]),
  ];
  const { personalBests: keys } = seasonStats(matches);
  // First rounds on each course set the mark; a tie counts; courses are tracked separately.
  assert.deepEqual([...keys].sort(), ["b|8", "d|7", "e|7"]);
  assert.deepEqual(personalBests(new Map()), new Set());

  const card = matchCard(matches[3], new Map(), 1000, { personalBests: keys });
  assert.match(card, /data-round="d\|7">[\s\S]*<span>P7<\/span><span class="pb-badge">/);
  assert.doesNotMatch(matchCard(matches[0], new Map(), 1000, { personalBests: keys }), /pb-badge/);
  const results = matchResultsCard(matches[1], "8", new Map(), keys);
  assert.equal((results.match(/pb-badge"/g) || []).length, 1);
  assert.match(results, /P8<\/span><span class="pb-badge"/);
  assert.equal(roundKey(matches[1], { player_id: "8" }), "b|8");
});

test("personal-best badges added after render appear once, beside the player's name", () => {
  const rows = [];
  const makeRow = round => {
    const cell = { html: "", querySelector: () => null, insertAdjacentHTML(position, html) { assert.equal(position, "beforeend"); this.html += html; } };
    const row = { dataset: { round }, cell, querySelector: selector => selector === ".pb-badge" ? (cell.html ? { remove() { cell.html = ""; } } : null) : cell };
    rows.push(row);
    return row;
  };
  makeRow("d|7"); makeRow("a|7");
  const root = { querySelectorAll: selector => { assert.equal(selector, "li[data-round]"); return rows; } };
  const keys = new Set(["d|7"]);
  markPersonalBests(root, keys);
  markPersonalBests(root, keys);
  markPersonalBests(root, null);
  assert.equal((rows[0].cell.html.match(/pb-badge"/g) || []).length, 1);
  assert.equal(rows[1].cell.html, "");
  markPersonalBests(root, new Set());
  assert.equal(rows[0].cell.html, "");
});

test("the recent matches sidebar pages the season's matches by cursor, ten at a time, newest first", async () => {
  const league = rankedLeague("nss", 14);
  const match = (id, timestamp) => ({ match_id: id, timestamp, results: [{ place: 1, players: [{ player_id: "1" }] }] });
  const pages = {
    "": { leaderboard: league.leaderboard, matches: [match("b", 200), match("c", 300), { match_id: "x", timestamp: null, results: [] }], cursor: "next" },
    next: { leaderboard: league.leaderboard, matches: [match("a", 100)], cursor: "" },
  };
  const urls = [];
  const request = async url => { urls.push(url); return pages[url.searchParams.get("cursor") || ""]; };
  const first = await recentMatchPage(league, null, request);
  assert.deepEqual([first.matches.map(m => m.match_id), first.cursor], [["c", "b"], "next"]);
  assert.deepEqual([urls[0].searchParams.get("limit"), urls[0].searchParams.get("include"), urls[0].searchParams.has("cursor")], ["10", "stats", false]);
  const second = await recentMatchPage(league, first.cursor, request);
  assert.equal(urls[1].searchParams.get("cursor"), "next");
  assert.deepEqual([second.matches.map(m => m.match_id), second.cursor], [["a"], null]);

  // Loading cards follow the list's columns: score, Elo and change, or just Elo and change.
  const withScores = recentMatchSkeleton(2, true);
  assert.equal((withScores.match(/<article class="recent-match is-loading" aria-hidden="true">/g) || []).length, 2);
  assert.equal((withScores.match(/<li>/g) || []).length, 8);
  const row = html => html.slice(html.indexOf("<li>"), html.indexOf("</li>"));
  const cells = html => (row(html).match(/<\/span>/g) || []).length;
  assert.equal(cells(withScores) - cells(recentMatchSkeleton(1, false)), 1);
});
