import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { superLeaguePlayers, superLeaguePlayerHtml, superLeaguePlayerName } from "../superleague/player-identities.mjs";

const identities = [["900000000000000001", "Duke"], ["900000000000000002", "Torchic"], ["900000000000000001", "DUKE07"]];
const names = ["Duke", "Torchic", "Gone Player", "DUKE07"];
const members = new Map([["900000000000000001", {
  discord_user_id:"900000000000000001", display_name:"Duke07", username:"duke",
  server_avatar_url:"https://cdn.example/server.png", avatar_url:"https://cdn.example/general.png",
}]]);

test("a mapped alias shows its member's server name and avatars", () => {
  const players = superLeaguePlayers(identities, names, members);
  assert.deepEqual(players.get("DUKE"), {
    id:"900000000000000001", name:"Duke07", avatars:["https://cdn.example/server.png", "https://cdn.example/general.png"],
  });
  // A stage name for the same entrant maps to the same member.
  assert.equal(players.get("DUKE07").name, "Duke07");
  assert.equal(superLeaguePlayerName("duke", players), "Duke07");
});

test("players without a member keep their alias and the golf logo", () => {
  const players = superLeaguePlayers(identities, names, members);
  // Mapped, but not found among the server's members.
  assert.deepEqual(players.get("TORCHIC"), { id:"", name:"Torchic", avatars:[] });
  assert.deepEqual(players.get("GONE PLAYER"), { id:"", name:"Gone Player", avatars:[] });
  assert.match(superLeaguePlayerHtml("Gone Player", players), /src="\/logos\/golf-small\.png".*>Gone Player<\/span>$/);
});

test("names that are not players stay plain text", () => {
  const players = superLeaguePlayers(identities, names, members);
  assert.equal(superLeaguePlayerHtml("Winner of 3", players), "Winner of 3");
  assert.equal(superLeaguePlayerHtml("<b>TBD</b>", players), "&lt;b&gt;TBD&lt;/b&gt;");
  assert.equal(superLeaguePlayerName("BYE", players), "BYE");
});

test("a player's avatar and name are escaped and keep fallbacks", () => {
  const players = superLeaguePlayers([["1", "X"]], ["X"], new Map([["1", { discord_user_id:"1", display_name:"<Ann>", server_avatar_url:"https://cdn.example/a.png", avatar_url:"https://cdn.example/b.png" }]]));
  const html = superLeaguePlayerHtml("x", players);
  assert.match(html, /^<img class="super-player-avatar" src="https:\/\/cdn\.example\/a\.png" data-fallback="https:\/\/cdn\.example\/b\.png" data-avatar-id="1"/);
  assert.match(html, /<span class="super-player-name">&lt;Ann&gt;<\/span>$/);
});

test("the Super League page, homepage and editor show mapped players", async () => {
  const [page, home, editor] = await Promise.all([
    readFile(new URL("../superleague/index.html", import.meta.url), "utf8"),
    readFile(new URL("../home-leagues.js", import.meta.url), "utf8"),
    readFile(new URL("../admin/results-database.js", import.meta.url), "utf8"),
  ]);
  assert.match(page, /superLeaguePlayers = await loadSuperLeaguePlayers\(data\.identities, data\.playerNames\);/);
  assert.match(page, /data-player="\$\{escapeHtml\(row\.player\)\}"[^>]*>\$\{superLeaguePlayerHtml\(row\.player, superLeaguePlayers\)\}/);
  // Stats are keyed by the alias, which the button carries; its text is now the member's name.
  assert.match(page, /\.col-player \.player-btn"\)\?\.dataset\.player/);
  assert.match(home, /const players = await loadSuperLeaguePlayers\(data\.identities, data\.playerNames\);/);
  assert.match(editor, /applyIdentityNames\(matchStageModel\(state\.payload/);
  assert.match(editor, /entrantNameLabel\(name, side === "a" \? row\.aPlayerEntrantId : row\.bPlayerEntrantId\)/);
});

test("Super League player names read like the site's other tables, and bracket names never wrap", async () => {
  // The page's own styles plus the bracket styles it shares with the homepage.
  const page = (await readFile(new URL("../superleague/index.html", import.meta.url), "utf8"))
    + (await readFile(new URL("../superleague/playoffs.css", import.meta.url), "utf8"));
  const rule = (selector) => page.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\{([^}]*)\\}`))?.[1] ?? "";
  for (const selector of [
    ".rankings tbody .col-player",
    ".match-player",
    ".qualifier-seed-player",
    ".qualification-player",
    ".qualifier-player-name",
    ".player-weekly .opponent-name",
  ]) {
    assert.match(rule(selector), /font-weight:500/, selector);
    assert.doesNotMatch(rule(selector), /text-transform:uppercase/, selector);
  }
  assert.match(rule(".match-player .player-btn"), /overflow:hidden;text-overflow:ellipsis;white-space:nowrap/);
  assert.doesNotMatch(page, /\.match-player \.super-player-name\{white-space:normal/);
  assert.doesNotMatch(rule(".match-player"), /overflow-wrap:anywhere/);
});

test("the Season tab runs standings, then full-width playoffs, then the week, without section rules", async () => {
  const page = await readFile(new URL("../superleague/index.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../superleague/playoffs.css", import.meta.url), "utf8");
  const standings = page.indexOf('<div class="site-band is-plain standings-band">');
  const playoffs = page.indexOf('<div class="site-band is-plain playoffs-band">');
  const schedule = page.indexOf('<section class="site-band is-plain schedule-wrap" id="scheduleWrap" hidden>');
  assert.ok(standings > 0 && standings < playoffs && playoffs < schedule);
  assert.match(page, /<section class="playoffs-layout" aria-label="Playoff matchups">\s*<div class="playoffs-main">\s*<h3 class="playoffs-title">Division 1 Playoffs<\/h3>\s*<div class="playoff-bracket-row">/);
  assert.match(page, /<\/div>\s*<div class="playoff-oneoffs" id="playoffOneOffs"><\/div>\s*<\/section>/);
  assert.match(page, /#seasonPage \.site-band\+\.site-band\{border-top:0;padding-top:0\}/);
  assert.match(css, /\.playoffs-layout\{display:grid;grid-template-columns:minmax\(0,2fr\) minmax\(0,1fr\);align-items:stretch\}/);
  assert.match(css, /\.playoff-oneoffs\{display:grid;align-content:center;gap:16px;min-width:0;padding-left:32px;border-left:1px solid var\(--line\)\}/);
  // The playoffs no longer sit in a card.
  assert.doesNotMatch(page, /\.playoffs-layout,\s*\.format-table-wrap\{/);
  assert.doesNotMatch(page, /playoffs-body|playoff-divider/);
});

test("the Super League page uses the site's plain background, not a purple tint", async () => {
  const page = await readFile(new URL("../superleague/index.html", import.meta.url), "utf8");
  const bands = page.match(/class="site-band[^"]*"/g) ?? [];
  assert.ok(bands.length >= 7);
  for (const band of bands) assert.match(band, /^class="site-band is-plain\b/);
});

test("the homepage shows the Super League playoffs from the same data and markup as the Super League page", async () => {
  const [home, index, page, homeCss] = await Promise.all([
    readFile(new URL("../home-leagues.js", import.meta.url), "utf8"),
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../superleague/index.html", import.meta.url), "utf8"),
    readFile(new URL("../home-leagues.css", import.meta.url), "utf8"),
  ]);
  // Both read readSuperLeagueSeason(...).playoffs and draw it with the shared module and stylesheet.
  assert.match(home, /import \{ parsePlayoffRows, playoffsLayoutHtml, positionPlayoffConnector \} from "\/superleague\/playoffs\.mjs";/);
  // The homepage layout can leave the playoffs out of the homepage; the Super League page always shows them.
  assert.match(home, /const playoffs = configuration\.superLeaguePlayoffsVisible \? data\.playoffs : \[\];/);
  assert.match(home, /renderSuperLeaguePlayoffs\(playoffs, players\);/);
  assert.doesNotMatch(page, /superLeaguePlayoffsVisible|homepage-configuration/);
  assert.match(page, /import \{ parsePlayoffRows, matchupCardHtml, labeledMatchHtml, positionPlayoffConnector \} from "\/superleague\/playoffs\.mjs";/);
  assert.match(page, /playoffMatchups = parsePlayoffRows\(playoffRows\);/);
  assert.match(index, /<link rel="stylesheet" href="\/superleague\/playoffs\.css\?v=[0-9a-f]{12}" \/>/);
  assert.match(page, /<link rel="stylesheet" href="\/superleague\/playoffs\.css\?v=[0-9a-f]{12}">/);
  assert.match(index, /<div class="standings-legend" id="superLeagueLegend"[^>]*><\/div>\s*<!--[^>]*-->\s*<div class="super-preview-playoffs" id="superLeaguePlayoffs" hidden><\/div>/);
  assert.match(homeCss, /\.super-preview-playoffs\{margin-top:var\(--band-pad-y\)\}/);
});

test("the shared playoff markup slots six matches into the bracket", async () => {
  const { parsePlayoffRows, playoffsLayoutHtml } = await import("../superleague/playoffs.mjs");
  const row = (a, b, winner) => ["", "", "1", a, -20, -21, -22, 2, "", "", winner === a ? "W" : "L", "4", b, -19, -20, -21, 1, "", "", winner === b ? "W" : "L"];
  const matches = parsePlayoffRows([row("A", "B", "A"), row("C", "D", "D"), row("A", "D", "A"), row("B", "C", "C"), row("E", "F", ""), row("G", "H", "")]);
  const html = playoffsLayoutHtml(matches, name => `<a>${name}</a>`);
  for (const label of ["Division 1 Semi-Final", "Division 1 Championship", "Division 1 3rd Place", "Division 1/2 Playoff", "Division 2/3 Playoff"]) {
    assert.ok(html.includes(`<p class="match-label">${label}</p>`), label);
  }
  assert.match(html, /<div class="match-row winner highlight-gold">/);
  assert.match(html, /<div class="match-row highlight-silver">/);
  assert.equal(playoffsLayoutHtml(matches.slice(0, 5), name => name), "");
});
