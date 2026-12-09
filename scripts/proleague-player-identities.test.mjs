import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { proLeagueAliasKey, proLeaguePlayer, proLeaguePlayerHtml, proLeaguePlayers } from "../proleague/player-identities.mjs";

const aliases = [
  { league_player_key:"tonytiger112", discord_user_id:"900000000000000001" },
  { league_player_key:"zahid", discord_user_id:"900000000000000002" },
];
const members = new Map([["900000000000000001", {
  discord_user_id:"900000000000000001", display_name:"Tony 🐯", username:"tony",
  server_avatar_url:"", avatar_url:"https://cdn.example/tony.png",
}]]);

test("aliases match as the database normalizes them", () => {
  assert.equal(proLeagueAliasKey(" TonyTiger112🐯 "), "tonytiger112");
  assert.equal(proLeagueAliasKey("Jay_ DeChambeau"), "jaydechambeau");
});

test("a mapped alias shows its member's server name and avatar", () => {
  const players = proLeaguePlayers(["TONYTIGER112", "ZAHID", "Lone Wolf"], aliases, members);
  assert.deepEqual(proLeaguePlayer("TonyTiger112", players), { id:"900000000000000001", name:"Tony 🐯", avatars:["https://cdn.example/tony.png"] });
  // Mapped to someone no longer in the server, or not mapped: the alias and the golf logo.
  assert.deepEqual(proLeaguePlayer("ZAHID", players), { id:"", name:"ZAHID", avatars:[] });
  assert.deepEqual(proLeaguePlayer("Lone Wolf", players), { id:"", name:"Lone Wolf", avatars:[] });
  assert.match(proLeaguePlayerHtml("Lone Wolf", players), /^<img class="pro-player-avatar" src="\/logos\/golf-small\.png".*<span class="pro-player-name">Lone Wolf<\/span>$/);
});

test("names are escaped", () => {
  assert.match(proLeaguePlayerHtml("<b>X</b>", new Map()), /<span class="pro-player-name">&lt;b&gt;X&lt;\/b&gt;<\/span>$/);
});

test("the homepage and Pro League page brand only the logo square of a player row", async () => {
  const [home, page, css] = await Promise.all([
    readFile(new URL("../home-leagues.js", import.meta.url), "utf8"),
    readFile(new URL("../proleague/index.html", import.meta.url), "utf8"),
    readFile(new URL("../home-leagues.css", import.meta.url), "utf8"),
  ]);
  assert.match(home, /loadProLeaguePlayers\(rows\.map\(row => row\.name\)\)/);
  assert.match(home, /const slot = `<span class="pro-preview-logo-slot"\$\{style \? ` style="background:\$\{style\.bg\}"` : ""\}>/);
  assert.match(css, /\.pro-preview-name\.is-player\{[^}]*background:none/);
  assert.match(page, /proLeaguePlayers = await loadProLeaguePlayers\(\[\.\.\.playerStandings, \.\.\.parsedTeams\.byPlayer\.values\(\)\]\.map\(p => p\.name\)\);\n        renderTeams\(\);/);
  assert.doesNotMatch(page, /nameCell\.style\.background = bg;/);
  assert.match(page, /<span class="team-logo-slot" style="background:\$\{escapeHtml\(bg\)\}">/);
  assert.doesNotMatch(page, /if \(!allStars\) btn\.style\.background = bg;/);
});

test("the Pro League page splits Team, Individual and Weekly rankings into tabs", async () => {
  const [page, tabs, home] = await Promise.all([
    readFile(new URL("../proleague/index.html", import.meta.url), "utf8"),
    readFile(new URL("../superleague-tabs.jsx", import.meta.url), "utf8"),
    readFile(new URL("../home-leagues.js", import.meta.url), "utf8"),
  ]);
  for (const [value, panel] of [["teams", "teamsView"], ["individual", "playersView"]]) {
    assert.match(page, new RegExp(`\\{ value: "${value}", label: "[^"]+", id: "${panel}Tab", controls: "${panel}" \\}`));
    assert.match(page, new RegExp(`id="${panel}"[^>]*role="tabpanel" aria-labelledby="${panel}Tab"`));
  }
  // The championship and All-Stars have one view each, so they hide the tabs.
  assert.match(page, /const tabbed = !allStars && !champStage;/);
  assert.match(page, /url\.searchParams\.set\("page", tab\);/);
  assert.match(tabs, /aria-label=\{label\}/);
  assert.match(home, /&page=\$\{teams \? "teams" : "individual"\}/);
});

test("season and stage titles read Season n, Stage n", async () => {
  const [page, home] = await Promise.all([
    readFile(new URL("../proleague/index.html", import.meta.url), "utf8"),
    readFile(new URL("../home-leagues.js", import.meta.url), "utf8"),
  ]);
  assert.match(page, /return `Season \$\{season\}, \$\{String\(stage\) === "championship"/);
  assert.match(home, /`, Stage \$\{stage\}`/);
  assert.doesNotMatch(page + home, /· Stage/);
});

test("Team Rankings fills the window with every roster open", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<section id="teamsView" class="pro-team-view" role="tabpanel" aria-labelledby="teamsViewTab">\s*<h2 class="sr-only">Team Rankings<\/h2>/);
  assert.match(page, /#standingsBand:has\(:is\(#teamsView,#playersView\.is-table\):not\(\.hidden\)\)\{flex:1 0 auto;padding:0\}/);
  assert.match(page, /\.team-roster \.roster-scroll\{max-height:none;[^}]*border:0;border-radius:0;background:none\}/);
  // Rosters are open unless the visitor closes them.
  assert.match(page, /teamsList\.appendChild\(!collapsedTeams\.has\(team\.name\)/);
  assert.doesNotMatch(page, /expandedTeams/);
  assert.doesNotMatch(page, /<div class="roster-title">Roster<\/div>/);
  // Rosters run edge to edge, and the team row shows only the team.
  assert.match(page, /\.roster-wrap\.team-roster\{padding:0;/);
  assert.doesNotMatch(page, /team-players|proLeagueTeamLineup/);
});

test("team roster rows show each player's avatar and server name", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<span class="name-inline roster-player">\s*\$\{p\.name \? proLeaguePlayerHtml\(p\.name, proLeaguePlayers\) : `<span>-<\/span>`\}\s*\$\{captainMark\}/);
  assert.match(page, /\.roster-table td\.cell-name:has\(\.roster-player\)\{font-weight:500;text-transform:none\}/);
});

test("roster columns run week by week, then the best three, then the total", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /const WEEK_HEADS = \[1,2,3,4\]\.map\(w => `<th>\$\{w\}-1<\/th><th>\$\{w\}-2<\/th><th class="sep-right">WK\$\{w\}<\/th>`\)/);
  assert.match(page, /\$\{WEEK_HEADS\}\s*<th>1st<\/th><th>2nd<\/th><th class="sep-right">3rd<\/th>\s*<th>Total<\/th>/);
  assert.match(page, /cells\.push\(weekCells\(rounds, weekTotals\)\);\s*cells\.push\(bestCells\(best\)\);\s*cells\.push\(`<td class="stageScore">/);
});

test("Individual Rankings shows every score in one sortable table, with no Weekly tab", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(page, /weeklyView|weeklyByWeek|renderWeekly|RANGE_W[1-4]_A1|Weekly Rankings/);
  // Old Weekly Rankings links open Individual Rankings.
  assert.match(page, /\.get\("page"\)\?\.replace\(\/\^weekly\$\/, "individual"\)/);
  for (const key of ["rank", "wk1", "wk2", "wk3", "wk4", "best1", "best2", "best3", "total"]) {
    assert.match(page, new RegExp(`\\b${key}: \\(p`));
  }
  assert.match(page, /\$\{head\("1st", "best1"\)\}\$\{head\("2nd", "best2"\)\}\$\{head\("3rd", "best3", ` class="sep-right"`\)\}\s*\$\{head\("Total", "total"\)\}/);
  assert.match(page, /\$\{weekCells\(stat\?\.rounds[^}]*\}\s*\$\{bestCells\(stat\?\.best/);
});

test("roster Rank and Total line up with the team rows, and week totals carry the sidebar band", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /col\.c-rank\{width:var\(--rank-col\)\} col\.c-name\{width:320px\} col\.c-stage\{width:var\(--score-col\)\}/);
  // The score columns have no set width, so they share the space left over.
  assert.doesNotMatch(page, /col\.c-(best|week|round)\{width/);
  assert.doesNotMatch(page, /\.pro-team-view :is\(\.header-row,\.entry\)\{padding/);
  assert.match(page, /\.roster-table td\.week-total\{background:rgb\(160 190 255 \/ 9%\);color:#f1f5fb;font-weight:700\}/);
});

test("a team's logo is centred over its roster's avatars, with equal space either side", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /\.pro-team-view \.team-cell\{--logo-size:calc\(var\(--row-h\) - 1px\);--logo-inset:calc\(24px - var\(--logo-size\) \/ 2\);gap:var\(--logo-inset\);padding-left:var\(--logo-inset\)\}/);
});

test("the individual rankings' player search matches the ranked standings' search", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<label class="pro-search">\s*<svg class="lucide lucide-search" viewBox="0 0 24 24" width="14" height="14"[^>]*>[\s\S]*?<\/svg>\s*<input id="playerSearch" class="site-input" type="search" placeholder="Search players"/);
  assert.match(page, /\.search\{display:flex;align-items:center;gap:8px 16px;padding:6px var\(--band-pad-x\);border-bottom:1px solid var\(--line\);background:var\(--chrome\)\}/);
  assert.match(page, /\.pro-search input\{box-sizing:border-box;width:220px;max-width:100%;min-height:30px;padding:0 10px 0 29px;font-size:12px;font-weight:500\}/);
  assert.doesNotMatch(page, /⌕/);
});

test("the Pro League page loads with skeleton tables on the site's plain background", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(page, /<div class="status">Loading standings…<\/div>/);
  assert.match(page, /<div id="statusCard" class="site-band is-plain hidden"><\/div>/);
  assert.match(page, /<div id="content">/);
  assert.match(page, /<section id="standingsBand" class="site-band is-plain" aria-label="Standings" aria-busy="true">/);
  assert.match(page, /<section id="champView" class="site-band is-plain hidden"/);
  assert.doesNotMatch(page, /class="site-band(?! is-plain)[^"]*"/);
  // A plain script right after the standings markup draws the skeletons before the page script loads.
  assert.match(page, /<div id="playersList" class="resultsList"><\/div>\s*<\/section>\s*<\/div>\s*<\/section>\s*<script>\s*\/\/ Skeleton tables/);
  assert.match(page, /document\.getElementById\("teamsList"\)\.innerHTML = `<p class="sr-only">Loading standings…<\/p>`/);
  assert.match(page, /document\.getElementById\("playersList"\)\.innerHTML = `<p class="sr-only">Loading standings…<\/p>/);
  // Every way the first load ends takes the skeleton down.
  assert.equal(page.match(/finishStandingsLoading\(\);/g)?.length, 4);
  assert.match(page, /@media \(prefers-reduced-motion:reduce\)\{\.skeleton\{animation:none/);
});

test("the Pro League tabs are in the page markup, so they show before any script loads", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<div class="main-view-switch" id="proLeagueTabs">\s*<div class="superleague-tabs-root"[^>]*>\s*<div role="tablist" aria-label="Shotgun Pro League rankings" class="superleague-tabs-list"/);
  assert.match(page, /<button type="button" role="tab" id="teamsViewTab" aria-controls="teamsView"[^>]*data-tab="teams"><span class="superleague-tabs-trigger-label">Team Rankings<\/span><\/button>/);
  assert.match(page, /<button type="button" role="tab" id="playersViewTab" aria-controls="playersView"[^>]*data-tab="individual"><span class="superleague-tabs-trigger-label">Individual Rankings<\/span><\/button>/);
  // A plain script right after them marks the linked tab and hides them for single-view pages.
  assert.match(page, /<\/div>\s*<script>\s*\/\/ Before the page script loads[\s\S]*?params\.get\("page"\)[\s\S]*?tabs\.classList\.add\("hidden"\)/);
  // The page script takes them over at once, not after the season list loads.
  assert.match(page, /onTabChange: tab => setProLeagueTab\(tab\),\s*\}\);\s*\/\/ Take over the page's own tabs at once[^\n]*\n\s*proLeagueTabs\?\.render\(activeProLeagueTab\);/);
});

test("team ranks read in white", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /#teamsList \.place\{color:#fff\}/);
});

test("a skeleton team row keeps its logo space empty, with no separate logo skeleton", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<div class="team-cell is-skeleton"><span class="team-logo-slot"><\/span>\$\{bar\(width\)\}<\/div>/);
  assert.doesNotMatch(page, /\.team-logo-slot \.skeleton/);
});

test("only the linked view, with its search bar, shows before the page script loads", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /document\.documentElement\.dataset\.proleagueTab = page;/);
  assert.match(page, /html\[data-proleague-tab="individual"\] #teamsView,\s*html\[data-proleague-tab="teams"\] #playersView\{display:none\}/);
  // The search bar is in the markup, not drawn by a script.
  assert.match(page, /<div class="search">\s*<label class="pro-search">[\s\S]*?<input id="playerSearch"/);
  // The page script hands the choice back to its own view classes.
  assert.match(page, /delete document\.documentElement\.dataset\.proleagueTab;/);
});

test("one dropdown picks the Pro League season and stage together", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<select id="periodSelect" class="site-select select" aria-label="Season and stage"><\/select>/);
  // The old season and stage selects stay only as hidden state.
  assert.match(page, /<div hidden>\s*<select id="seasonSelect" aria-hidden="true" tabindex="-1"><\/select>\s*<span id="stageWrap"><select id="stageSelect" aria-hidden="true" tabindex="-1"><\/select><\/span>\s*<\/div>/);
  assert.doesNotMatch(page, /<span class="site-field-label">Stage<\/span>/);
  // Options and the headline share one label.
  assert.match(page, /return `Season \$\{season\}, \$\{String\(stage\) === "championship" \? "Championship" : `Stage \$\{stage\}`\}`;/);
  assert.match(page, /opt\.textContent = periodLabel\(season, stage\);/);
  assert.match(page, /periodHeadline\.textContent = periodLabel\(currentSelectedSeason\(\), currentSelectedStage\(\)\);/);
  // Newest stage first within each season.
  assert.match(page, /stageValues\(season\)\.slice\(\)\.reverse\(\)/);
  // Every staged season's published stages are read, so the dropdown lists them all.
  assert.match(page, /buildSeasonDropdown\(\);\s*for \(const season of listedSeasons\(\)\.filter\(isStagedSeason\)\)/);
});

test("rebuilding a season's stage list keeps the chosen stage", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  const start = page.indexOf("function applyStageDropdownForSeason");
  const dropdown = page.slice(start, page.indexOf('seasonSelect.addEventListener', start));
  assert.ok(dropdown.indexOf("const previous = stageSelect.value;") < dropdown.indexOf("stageSelect.replaceChildren("));
  assert.match(dropdown, /stageSelect\.value = !resetIfInvalid && values\.includes\(previous\) \? previous/);
});

test("the homepage Records & Data banner has no background gradient", async () => {
  const css = await readFile(new URL("../home-leagues.css", import.meta.url), "utf8");
  const rule = css.match(/\.home-dashboard-page \.rail-banner\{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /background:none;/);
  assert.doesNotMatch(rule, /gradient/);
  assert.match(rule, /border-bottom:3px solid var\(--line\)/);
});

test("the homepage league bands' bodies use the plain site background, banners unchanged", async () => {
  const css = await readFile(new URL("../home-leagues.css", import.meta.url), "utf8");
  assert.match(css, /\.league-preview\{[^}]*background:var\(--bg\);border-top:0\}/);
  assert.doesNotMatch(css, /\.league-preview\{[^}]*color-mix\(in srgb,var\(--theme\) 4%,var\(--bg\)\)/);
  assert.match(css, /\.league-preview-header\{[\s\S]*?linear-gradient\(90deg,color-mix\(in srgb,var\(--theme\) 30%,#070b14\)/);
});

test("individual ranking player cards have a native keyboard action", async () => {
  const page = await readFile(new URL("../proleague/index.html", import.meta.url), "utf8");
  assert.match(page, /<td class="cell-name sep-right clickable-player" data-player="[^"]+"[^>]*>\s*<button type="button" class="name-inline roster-player">/);
});
