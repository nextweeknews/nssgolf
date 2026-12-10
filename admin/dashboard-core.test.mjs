import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { ADMIN_SECTIONS, RESULT_EVENTS, adminUrl, parseAdminRoute, routeFromEmbeddedPage, tournamentPublicUrl } from "./dashboard-core.mjs";
import { actionLogCellCount, actionLogChangeRows, actionLogTimestamp, addUndoChangeContext } from "./action-logs-core.mjs";
import { normalizeSeasonConfiguration, seasonConfigurationRpcParams } from "../season-configuration-core.mjs";
import {
  SAVED_SEASON_CONFIGURATION_KEY,
  SAVED_SEASON_CONFIGURATION_MAX_AGE_MS,
  forgetSavedSeasonConfiguration,
  loadSeasonConfiguration,
  readSavedSeasonConfiguration,
  saveSeasonConfiguration,
} from "../season-configuration-loader.mjs";

test("matches the sidebar event order and colors", () => {
  assert.deepEqual(
    RESULT_EVENTS.map(({ key, label, color }) => ({ key, label, color })),
    [
      { key:"proleague", label:"Shotgun Pro League", color:"#7dd3fc" },
      { key:"superleague", label:"Super League", color:"#d176ff" },
      { key:"worldopen", label:"World Open", color:"#5dff9c" },
      { key:"lightningcup", label:"Lightning Cup", color:"#f6ff6a" },
      { key:"noptational", label:"The Noptational", color:"#818cf8" },
      { key:"championship", label:"World Championship", color:"#bef264" },
      { key:"masters", label:"World Golf Masters", color:"#facc15" },
      { key:"worldcup", label:"World Cup", color:"#60a5fa" },
    ],
  );
});

test("defaults the dashboard to its landing page", () => {
  assert.deepEqual(parseAdminRoute(""), {
    section:"home",
    eventKey:"",
    groupLabel:"Admin",
    label:"Dashboard",
    frameUrl:"/admin/landing.html?embed=1&v=20261209-dashboard-layout",
    canonicalUrl:"/admin/",
  });
  // Season Configuration moved onto the dashboard; its old address opens it.
  assert.equal(parseAdminRoute("?section=season-configuration").canonicalUrl, "/admin/");
  assert.equal(routeFromEmbeddedPage("/admin/season-configuration.html"), "");
});

test("opens the dashboard at the homepage layout from the old Homepage section's links", async () => {
  const route = parseAdminRoute("?section=homepage");
  assert.equal(route.section, "home");
  assert.equal(route.label, "Dashboard");
  assert.equal(route.canonicalUrl, "/admin/");
  assert.equal(route.frameUrl, "/admin/landing.html?embed=1&v=20261209-dashboard-layout#homepage");
  assert.equal(routeFromEmbeddedPage("/admin/homepage.html"), "/admin/");
  assert.ok(!ADMIN_SECTIONS.some(({ key }) => key === "homepage"));

  // The old page sends its visitors, and an old dashboard frame, to the dashboard.
  const oldPage = await readFile(new URL("./homepage.html", import.meta.url), "utf8");
  assert.match(oldPage, /\(globalThis\.top \|\| globalThis\)\.location\.replace\("\/admin\/\?section=homepage"\)/);
  assert.match(oldPage, /http-equiv="refresh" content="0; url=\/admin\/\?section=homepage"/);
  assert.doesNotMatch(oldPage, /homepage\.js/);

  // The dashboard holds the editor in one compact column: shown sections, a rule, then the sections not
  // shown, greyed out. No heading rows and no second line of text on a bar.
  const [landing, styles, script] = await Promise.all([
    readFile(new URL("./landing.html", import.meta.url), "utf8"),
    readFile(new URL("./homepage.css", import.meta.url), "utf8"),
    readFile(new URL("./homepage.js", import.meta.url), "utf8"),
  ]);
  const page = landing.slice(landing.indexOf("<main"));
  assert.ok(page.indexOf('id="seasonConfigurationForm"') < page.indexOf('id="homepageEditor"'));
  assert.ok(page.indexOf('id="homepageEditor"') < page.indexOf('id="adminResultsHeading"'));
  assert.match(page, /<section class="admin-config-column admin-homepage-layout" id="homepage"/);
  const editor = page.slice(page.indexOf('id="homepageEditor"'), page.indexOf("</section>", page.indexOf('id="homepageEditor"')));
  assert.ok(editor.indexOf('id="activeSections"') < editor.indexOf('id="inactiveSections"'));
  assert.doesNotMatch(editor, /<h3|site-panel-heading|Top to bottom/);
  assert.match(editor, /id="activeSections" data-list="active" aria-label="[^"]+"/);
  assert.match(editor, /id="inactiveSections" data-list="inactive" aria-label="[^"]+"/);
  assert.match(styles, /\.homepage-list\.is-inactive\{[^}]*border-top:1px solid var\(--line-strong\);/);
  assert.match(styles, /\.homepage-list\.is-inactive \.homepage-bar > \*\{ opacity:\.5;/);
  assert.match(styles, /\.homepage-editor\{[^}]*flex-direction:column/);
  assert.doesNotMatch(styles, /\.homepage-(?:editor|list)\s*\{[^}]*grid-template-columns|homepage-bar-detail/);
  assert.doesNotMatch(script, /homepage-bar-detail|readPublishedEditions|Every section is shown/);
  // No descriptive notes, and no one-sided colour bars: a section's name carries its page colour.
  assert.doesNotMatch(page, /Each change is saved|latest published edition|season-configuration-hint/);
  assert.match(styles, /\.homepage-bar-label\{[^}]*color:var\(--section-color,var\(--text\)\);/);
  const seasonStyles = await readFile(new URL("./season-configuration.css", import.meta.url), "utf8");
  for(const css of [styles, seasonStyles]) assert.doesNotMatch(css, /box-shadow:inset|border-(left|right):/);
  assert.match(landing, /<script type="module" src="\/admin\/homepage\.js\?v=[^"]+"><\/script>/);
  // The drag grip also offers a position selector for keyboard and touch users.
  assert.match(script, /<select class="homepage-position" aria-label="Position of/);
  assert.match(script, /await apply\(moveHomepageSection\(shown, key, gap\)\)/);
  // Optional sections can be shown or hidden. The Super League row also switches its playoffs.
  assert.doesNotMatch(script, /data-action="(?:show|hide)"|action === "(?:show|hide)"/);
  assert.match(script, /section\.required \? "" : `<button[^>]*data-action="visibility"/);
  assert.match(styles, /@media not \(any-pointer: coarse\)\s*\{\s*\.homepage-visibility-action:not\(:focus\)/);
  assert.match(styles, /\.homepage-visibility-action\{[^}]*min-width:44px;[^}]*min-height:44px;/);
  assert.match(script, /moveHomepageSection\(shown, key, index < 0 \? shown\.length : null\)/);

  assert.match(script, /active && key === "superleague" \? `/);
  assert.match(script, /type="checkbox" role="switch" data-setting="superLeaguePlayoffs"/);
  // The shown World Cup bar chooses its homepage stage, groups or bracket, saved the same way.
  assert.match(script, /active && key === "worldcup" \? `/);
  assert.match(script, /type="radio" name="worldCupStage" value="\$\{value\}" data-setting="worldCupStage"/);
  assert.match(script, /p_super_league_playoffs_visible:nextPlayoffs,\s*p_world_cup_stage:nextStage,\s*p_expected_sections:saved,\s*p_expected_super_league_playoffs_visible:savedPlayoffs,\s*p_expected_world_cup_stage:savedStage,/);
  assert.match(script, /\.select\("sections,super_league_playoffs_visible,world_cup_stage"\)/);
});

test("leads the admin sidebar with a Dashboard link to the landing page", async () => {
  const [page, script] = await Promise.all([
    readFile(new URL("./index.html", import.meta.url), "utf8"),
    readFile(new URL("./dashboard.js", import.meta.url), "utf8"),
  ]);
  const nav = page.slice(page.indexOf('<nav class="admin-nav">'));
  assert.ok(nav.indexOf('id="adminDashboardLink" href="/admin/"') < nav.indexOf("admin-nav-label"));
  assert.match(nav, /lucide-layout-dashboard/);
  assert.match(script, /dashboardLink\.setAttribute\("aria-current", "page"\)/);
});

test("maps every standalone admin surface into the dashboard frame", () => {
  assert.deepEqual(ADMIN_SECTIONS.map(({ key }) => key), [
    "event-signups",
    "build-list",
    "championship-points",
    "custom-player-urls",
    "action-logs",
  ]);
  assert.equal(parseAdminRoute("?section=event-signups&event=summer").frameUrl, "/event-signups.html?event=summer&embed=1&v=20260818-season-configuration");
  assert.equal(parseAdminRoute("?section=build-list").frameUrl, "/build.html?embed=1&v=20260818-season-configuration");
  assert.equal(parseAdminRoute("?section=championship-points").frameUrl, "/championship.html?view=settings&embed=1&v=20260818-season-configuration");
  assert.equal(parseAdminRoute("?section=custom-player-urls").frameUrl, "/admin-settings.html?embed=1&v=20260818-season-configuration");
  assert.equal(
    parseAdminRoute("?section=action-logs").frameUrl,
    "/admin/action-logs.html?embed=1&v=20260818-season-configuration",
  );
});

test("normalizes public season configuration rows for existing config consumers", () => {
  const configuration = normalizeSeasonConfiguration({
    ranked_league_season:14,
    nssr_ranked_league_season:2,
    shotgun_pro_league_season:8,
    shotgun_pro_league_stage:2,
    super_league_season:7,
  });
  assert.deepEqual(configuration, {
    rankedLeagueSeason:14,
    nssrRankedLeagueSeason:2,
    shotgunProLeagueSeason:8,
    shotgunProLeagueStage:2,
    superLeagueSeason:7,
  });
  const expectedConfiguration = normalizeSeasonConfiguration();
  assert.deepEqual(seasonConfigurationRpcParams(configuration, expectedConfiguration), {
    p_ranked_league_season:14,
    p_nssr_ranked_league_season:2,
    p_shotgun_pro_league_season:8,
    p_shotgun_pro_league_stage:2,
    p_super_league_season:7,
    p_expected_configuration:expectedConfiguration,
  });
  assert.deepEqual(normalizeSeasonConfiguration({ rankedLeagueSeason:6, nssrRankedLeagueSeason:0, shotgunProLeagueStage:8 }), {
    rankedLeagueSeason:13,
    nssrRankedLeagueSeason:1,
    shotgunProLeagueSeason:7,
    shotgunProLeagueStage:8,
    superLeagueSeason:6,
  });
});

test("uses the public configuration row while preserving config.js exports", async () => {
  const source = await readFile(new URL("../config.js", import.meta.url), "utf8");
  const loader = await readFile(new URL("../season-configuration-loader.mjs", import.meta.url), "utf8");
  assert.match(source, /from "\.\/season-configuration-loader\.mjs"/);
  assert.match(loader, /\/rest\/v1\/season_configuration/);
  assert.match(loader, /cache:"no-store"/);
  assert.match(loader, /from "\.\/supabase-public-config\.mjs"/);
  const connection = await readFile(new URL("../supabase-public-config.mjs", import.meta.url), "utf8");
  assert.match(connection, /NSSGOLF_SUPABASE_CONFIG/);
  assert.match(source, /export const CURRENT_RANKED_LEAGUE_SEASON/);
  assert.match(source, /export const NSSR_RANKED_LEAGUE_SEASON = configuration\.nssrRankedLeagueSeason;/);
  assert.match(loader, /SEASON_COLUMNS = "ranked_league_season,nssr_ranked_league_season,/);
  assert.match(loader, /if\(response\.status === 400\) response = await request\(SEASON_COLUMNS_BEFORE_NSSR\);/);
  assert.match(source, /export const SHOTGUN_PRO_LEAGUE_DEFAULT_SEASON/);
  assert.match(source, /export const SHOTGUN_PRO_LEAGUE_DEFAULT_STAGE/);
  assert.match(source, /export const SUPER_LEAGUE_SEASON/);
});

function memoryStorage(initial = {}){
  const items = new Map(Object.entries(initial));
  return {
    getItem:(key) => items.has(key) ? items.get(key) : null,
    setItem:(key, value) => { items.set(key, String(value)); },
    removeItem:(key) => { items.delete(key); },
  };
}

const SEASON_SOURCE = "https://kwaprkwemtxizorpnrzq.supabase.co";
const SAVED_SEASONS = { rankedLeagueSeason:14, nssrRankedLeagueSeason:1, shotgunProLeagueSeason:8, shotgunProLeagueStage:2, superLeagueSeason:7 };
const LIVE_SEASON_ROW = { ranked_league_season:15, nssr_ranked_league_season:2, shotgun_pro_league_season:9, shotgun_pro_league_stage:1, super_league_season:8 };
const LIVE_SEASONS = { rankedLeagueSeason:15, nssrRankedLeagueSeason:2, shotgunProLeagueSeason:9, shotgunProLeagueStage:1, superLeagueSeason:8 };

test("keeps a saved copy of the seasons per data source and for one day", () => {
  const storage = memoryStorage();
  assert.equal(readSavedSeasonConfiguration(storage, SEASON_SOURCE), null);
  saveSeasonConfiguration(storage, SEASON_SOURCE, SAVED_SEASONS, 1000);
  assert.deepEqual(readSavedSeasonConfiguration(storage, SEASON_SOURCE, 2000), { configuration:SAVED_SEASONS, fresh:true });
  assert.equal(readSavedSeasonConfiguration(storage, SEASON_SOURCE, 1000 + SAVED_SEASON_CONFIGURATION_MAX_AGE_MS).fresh, false);
  // A clock that moved backwards must not make an old copy look new.
  assert.equal(readSavedSeasonConfiguration(storage, SEASON_SOURCE, 500).fresh, false);
  assert.equal(readSavedSeasonConfiguration(storage, "http://127.0.0.1:54521", 2000), null);

  forgetSavedSeasonConfiguration(storage);
  assert.equal(readSavedSeasonConfiguration(storage, SEASON_SOURCE, 2000), null);
});

test("ignores a damaged saved copy and bounds its values", () => {
  for(const value of ["not json", "[]", "7", JSON.stringify({ source:SEASON_SOURCE, savedAt:1000 })]){
    assert.equal(readSavedSeasonConfiguration(memoryStorage({ [SAVED_SEASON_CONFIGURATION_KEY]:value }), SEASON_SOURCE, 2000), null);
  }
  const edited = memoryStorage({ [SAVED_SEASON_CONFIGURATION_KEY]:JSON.stringify({
    source:SEASON_SOURCE,
    savedAt:"soon",
    configuration:{ rankedLeagueSeason:2, shotgunProLeagueStage:100, superLeagueSeason:7 },
  }) });
  assert.deepEqual(readSavedSeasonConfiguration(edited, SEASON_SOURCE, 2000), {
    configuration:{ rankedLeagueSeason:13, nssrRankedLeagueSeason:1, shotgunProLeagueSeason:7, shotgunProLeagueStage:3, superLeagueSeason:7 },
    fresh:false,
  });
  const blocked = { getItem(){ throw new Error("blocked"); }, setItem(){ throw new Error("blocked"); }, removeItem(){ throw new Error("blocked"); } };
  assert.equal(readSavedSeasonConfiguration(blocked, SEASON_SOURCE), null);
  saveSeasonConfiguration(blocked, SEASON_SOURCE, SAVED_SEASONS);
  forgetSavedSeasonConfiguration(blocked);
});

test("loads the seasons from the saved copy first and from the network when it is missing or old", async (t) => {
  const promiseKey = Symbol.for("nssgolf.seasonConfiguration");
  const original = {
    fetch:Object.getOwnPropertyDescriptor(globalThis, "fetch"),
    localStorage:Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    warn:console.warn,
  };
  t.after(() => {
    for(const name of ["fetch", "localStorage"]){
      if(original[name]) Object.defineProperty(globalThis, name, original[name]);
      else delete globalThis[name];
    }
    console.warn = original.warn;
    delete globalThis[promiseKey];
  });
  console.warn = () => {};

  async function load({ saved, savedAt = Date.now(), respond }){
    const storage = memoryStorage();
    if(saved) saveSeasonConfiguration(storage, SEASON_SOURCE, saved, savedAt);
    let release;
    const requested = new Promise((resolve) => { release = resolve; });
    const requests = [];
    Object.defineProperty(globalThis, "localStorage", { value:storage, configurable:true, writable:true });
    Object.defineProperty(globalThis, "fetch", { configurable:true, writable:true, value:async (url, options) => {
      requests.push({ url:String(url), options });
      await requested;
      return respond();
    } });
    delete globalThis[promiseKey];
    return { storage, requests, release, configuration:loadSeasonConfiguration() };
  }
  const live = () => ({ ok:true, json:async () => [LIVE_SEASON_ROW] });
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  // A recent saved copy answers before the request returns; the request then updates it for the next page.
  const recent = await load({ saved:SAVED_SEASONS, respond:live });
  assert.deepEqual(await recent.configuration, SAVED_SEASONS);
  assert.equal(recent.requests.length, 1);
  assert.equal(new URL(recent.requests[0].url).origin, SEASON_SOURCE);
  assert.equal(recent.requests[0].options.cache, "no-store");
  assert.equal(loadSeasonConfiguration(), recent.configuration);
  recent.release();
  await settled();
  assert.deepEqual(readSavedSeasonConfiguration(recent.storage, SEASON_SOURCE).configuration, LIVE_SEASONS);

  // A failed update keeps the saved copy.
  const offline = await load({ saved:SAVED_SEASONS, respond:() => ({ ok:false, status:503 }) });
  assert.deepEqual(await offline.configuration, SAVED_SEASONS);
  offline.release();
  await settled();
  assert.deepEqual(readSavedSeasonConfiguration(offline.storage, SEASON_SOURCE).configuration, SAVED_SEASONS);

  // No saved copy: wait for the network, then save it.
  const first = await load({ respond:live });
  first.release();
  assert.deepEqual(await first.configuration, LIVE_SEASONS);
  assert.deepEqual(readSavedSeasonConfiguration(first.storage, SEASON_SOURCE), { configuration:LIVE_SEASONS, fresh:true });

  // An old saved copy: wait for the network, and fall back to the old copy before the bundled values.
  const old = Date.now() - SAVED_SEASON_CONFIGURATION_MAX_AGE_MS - 1;
  const stale = await load({ saved:SAVED_SEASONS, savedAt:old, respond:live });
  stale.release();
  assert.deepEqual(await stale.configuration, LIVE_SEASONS);
  const staleOffline = await load({ saved:SAVED_SEASONS, savedAt:old, respond:() => { throw new Error("offline"); } });
  staleOffline.release();
  assert.deepEqual(await staleOffline.configuration, SAVED_SEASONS);
  const nothing = await load({ respond:() => { throw new Error("offline"); } });
  nothing.release();
  assert.deepEqual(await nothing.configuration, normalizeSeasonConfiguration({}));

});

test("admin season changes drop the saved copy", async () => {
  const [editor, logs] = await Promise.all([
    readFile(new URL("./season-configuration.js", import.meta.url), "utf8"),
    readFile(new URL("./action-logs.js", import.meta.url), "utf8"),
  ]);
  assert.match(editor, /if\(error\) throw error;\s*forgetSavedSeasonConfiguration\(\);/);
  assert.match(logs, /undo\.rpc === "undo_season_configuration_action"\) forgetSavedSeasonConfiguration\(\);/);
});

test("renders the season editor at the top of the dashboard and saves only through its RPC", async () => {
  const [landing, script] = await Promise.all([
    readFile(new URL("./landing.html", import.meta.url), "utf8"),
    readFile(new URL("./season-configuration.js", import.meta.url), "utf8"),
  ]);
  const page = landing.slice(landing.indexOf("<main"));
  assert.ok(page.indexOf('id="seasonConfigurationForm"') < page.indexOf('id="adminResultsHeading"'));
  assert.ok(page.indexOf('name="rankedLeagueSeason"') < page.indexOf('name="nssrRankedLeagueSeason"'));
  assert.ok(page.indexOf('name="nssrRankedLeagueSeason"') < page.indexOf("Shotgun Pro League"));
  assert.ok(page.indexOf("Ranked League") < page.indexOf("Shotgun Pro League"));
  assert.ok(page.indexOf("Shotgun Pro League") < page.indexOf("Super League"));
  // Season configuration has no playoffs switch: the homepage layout holds it.
  assert.doesNotMatch(landing, /superLeaguePlayoffsVisible|season-switch/);
  assert.match(script, /\.rpc\(\s*"update_season_configuration"/);
  assert.match(script, /if\(!embedded\)\{[\s\S]*?getSession\(\)/);
  assert.match(script, /seasonConfigurationRpcParams\(configuration, initialConfiguration\)/);
  assert.doesNotMatch(script, /\.from\("season_configuration"\)[\s\S]{0,200}?\.update\(/);
});

test("loads embedded Championship Points without painting the public Championship view", async () => {
  const [page, embedScript] = await Promise.all([
    readFile(new URL("../championship.html", import.meta.url), "utf8"),
    readFile(new URL("./dashboard-embed.js", import.meta.url), "utf8"),
  ]);

  assert.match(embedScript, /pathname === "\/championship\.html" && params\.get\("view"\) === "settings"/);
  assert.match(page, /html\.admin-settings-embedded \.champ-shell\{ display:none; \}/);
  assert.match(page, /if\(isEmbeddedSettingsView\)\{[\s\S]*?loadChampionshipSettings\(\),[\s\S]*?refreshAdminState\(\),[\s\S]*?if\(state\.isAdmin\) return;/);
});

test("anchors the entire mobile admin shell to visual-viewport keyboard shifts", async () => {
  const [script, styles] = await Promise.all([
    readFile(new URL("./dashboard.js", import.meta.url), "utf8"),
    readFile(new URL("./dashboard.css", import.meta.url), "utf8"),
  ]);

  assert.match(script, /visualViewport\?\.addEventListener\("resize", syncAdminViewportAnchor/);
  assert.match(script, /--admin-visual-offset-left/);
  assert.match(script, /--admin-visual-offset-top/);
  assert.match(script, /--admin-visual-width/);
  assert.match(script, /--admin-visual-height/);
  assert.match(script, /setTimeout\(applyAdminViewportAnchor, 400\)/);
  assert.match(styles, /\.admin-shell\{[\s\S]*?width:var\(--admin-visual-width,100%\);[\s\S]*?height:var\(--admin-visual-height,100dvh\);[\s\S]*?transform:translate\(var\(--admin-visual-offset-left,0px\),var\(--admin-visual-offset-top,0px\)\);/);
});

test("opens every results editor on the results database, not the Google Sheet editor", () => {
  RESULT_EVENTS.forEach((event) => {
    const route = parseAdminRoute(`?section=results-editor&eventKey=${event.key}`);
    assert.equal(route.frameUrl, `/admin/results-database.html?competition=${event.key}&embed=1&v=20261208-championship`);
    assert.equal(route.canonicalUrl, `/admin/?section=results-editor&eventKey=${event.key}`);
    assert.equal(Object.hasOwn(route, "sheetUrl"), false);
    assert.equal(Object.hasOwn(event, "sheetId"), false);
  });
});

test("preserves result editor and signup subview state in the dashboard URL", () => {
  assert.equal(
    parseAdminRoute("?section=results-editor&eventKey=superleague&edition=7&stage=regular").frameUrl,
    "/admin/results-database.html?competition=superleague&edition=7&stage=regular&embed=1&v=20261208-championship",
  );
  assert.equal(
    routeFromEmbeddedPage("/admin/results-database.html", "?competition=superleague&edition=7&stage=regular&embed=1"),
    "/admin/?section=results-editor&eventKey=superleague&edition=7&stage=regular",
  );
  assert.equal(
    routeFromEmbeddedPage("/admin/results-database.html", "?competition=unknown&embed=1"),
    "/admin/?section=results-editor",
  );
  assert.equal(
    routeFromEmbeddedPage("/event-signups.html", "?event=summer&embed=1"),
    "/admin/?section=event-signups&event=summer",
  );
  assert.equal(adminUrl("action-logs"), "/admin/?section=action-logs");
});

test("translates the sheet editor's season, stage, view and year links", () => {
  const frame = (search) => parseAdminRoute(`?section=results-editor&${search}`).frameUrl.replace(/&embed=1&v=.*$/, "");
  assert.equal(frame("eventKey=proleague&season=7&stage=3"), "/admin/results-database.html?competition=proleague&edition=7&stage=stage-3");
  assert.equal(frame("eventKey=proleague&season=8&stage=championship"), "/admin/results-database.html?competition=proleague&edition=8&stage=championship");
  assert.equal(frame("eventKey=superleague&season=7&view=season"), "/admin/results-database.html?competition=superleague&edition=7&stage=regular");
  assert.equal(frame("eventKey=superleague&season=7&view=qualifiers"), "/admin/results-database.html?competition=superleague&edition=7&stage=qualifier-winners");
  assert.equal(frame("eventKey=masters&view=qualifiers"), "/admin/results-database.html?competition=masters&stage=qualifiers");
  assert.equal(frame("eventKey=worldcup&year=2024&view=bracket-stage"), "/admin/results-database.html?competition=worldcup&edition=2024&stage=finals");
  assert.equal(frame("eventKey=worldopen&view=round-5"), "/admin/results-database.html?competition=worldopen");
  assert.equal(frame("eventKey=masters&edition=%3Cscript%3E"), "/admin/results-database.html?competition=masters");
  assert.equal(
    routeFromEmbeddedPage("/admin/tournament-results.html", "?eventKey=proleague&season=7&stage=3&embed=1"),
    "/admin/?section=results-editor&eventKey=proleague&edition=7&stage=stage-3",
  );
});

test("maps result editors to their matching public pages", () => {
  assert.equal(tournamentPublicUrl("masters", new URLSearchParams("stage=qualifiers")), "/masters.html?view=qualifiers");
  assert.equal(tournamentPublicUrl("championship"), "/championship.html");
  assert.equal(tournamentPublicUrl("worldopen", new URLSearchParams("edition=2026&stage=bracket")), "/worldopen/index.html");
  assert.equal(tournamentPublicUrl("lightningcup", new URLSearchParams("edition=2026")), "/lightningcup/index.html?view=results");
  assert.equal(
    tournamentPublicUrl("worldcup", new URLSearchParams("edition=2024&stage=groups")),
    "/worldcup.html?year=2024&tab=group",
  );
  assert.equal(
    tournamentPublicUrl("proleague", new URLSearchParams("edition=7&stage=stage-3")),
    "/proleague/index.html?season=7&stage=3",
  );
  assert.equal(tournamentPublicUrl("proleague", new URLSearchParams("edition=all-stars-2026&stage=all-stars")), "/proleague/index.html?season=2026-all-stars");
  assert.equal(
    tournamentPublicUrl("superleague", new URLSearchParams("edition=6&stage=qualifier-winners")),
    "/superleague/index.html?season=6&page=qualifiers",
  );
  assert.equal(
    tournamentPublicUrl("superleague", new URLSearchParams("edition=7&stage=regular")),
    "/superleague/index.html?season=7&page=season",
  );
});

test("forwards the Google Sheet editor page to the results editor", async () => {
  const [page, shell] = await Promise.all([
    readFile(new URL("./tournament-results.html", import.meta.url), "utf8"),
    readFile(new URL("./index.html", import.meta.url), "utf8"),
  ]);
  assert.match(page, /location\.replace\(`\/admin\/\?\$\{next\}`\)/);
  assert.doesNotMatch(page, /tournament-results\.js/);
  assert.doesNotMatch(shell, /docs\.google\.com|adminGoogleSheetLink/);
});

test("formats action-log rows without exposing raw range payloads", () => {
  const change = {
    range:"'Bracket'!D4:E4",
    playerName:"Aidan",
    headers:["R1", "R2"],
    before:[[3, ""]],
    after:[[1, -2]],
  };
  assert.equal(actionLogTimestamp("2026-08-17T12:00:00Z", "en-US").includes("August 17, 2026"), true);
  assert.equal(actionLogCellCount({ changes:[change] }), 2);
  assert.deepEqual(actionLogChangeRows(change), [
    { playerName:"Aidan", header:"R1", before:"3", after:"1", beforeBlank:false, afterBlank:false },
    { playerName:"Aidan", header:"R2", before:"blank", after:"-2", beforeBlank:true, afterBlank:false },
  ]);
});

test("carries player and header context into displayed undo changes", () => {
  const logs = addUndoChangeContext([
    {
      action_id:"undo",
      action_type:"undo",
      target_action_id:"edit",
      changes:[{ range:"'Bracket'!D4", before:[[1]], after:[[3]] }],
    },
    {
      action_id:"edit",
      action_type:"edit",
      changes:[{ range:"'Bracket'!D4", playerName:"Aidan", headers:["R1"], before:[[3]], after:[[1]] }],
    },
  ]);
  assert.equal(logs[0].changes[0].playerName, "Aidan");
  assert.deepEqual(logs[0].changes[0].headers, ["R1"]);
  assert.deepEqual(logs[0].changes[0].before, [[1]]);
});

test("round trips the public Pro League All-Stars season through the database editor", () => {
  const route = parseAdminRoute("?section=results-editor&eventKey=proleague&season=2026-all-stars");
  assert.equal(new URL(route.frameUrl, "https://example.test").searchParams.get("edition"), "all-stars-2026");
  assert.equal(tournamentPublicUrl("proleague", new URLSearchParams("edition=all-stars-2026")), "/proleague/index.html?season=2026-all-stars");
});

test("every admin page with a loading spinner links the stylesheet that sizes it", async () => {
  // An unstyled spinner SVG fills its container and draws its arc filled black: the large dark shape
  // the dashboard showed while Season Configuration loaded.
  const sizing = /\.admin-loading-spinner\{[^}]*width:20px;[^}]*height:20px;[^}]*fill:none;/;
  for(const stylesheet of ["dashboard.css", "dashboard-embed.css"]){
    assert.match(await readFile(new URL(`./${stylesheet}`, import.meta.url), "utf8"), sizing, stylesheet);
  }
  const pages = ["admin/index.html", "admin/landing.html", "admin/results-database.html", "admin/action-logs.html", "event-signups.html", "championship.html"];
  for(const path of pages){
    const page = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    assert.match(page, /class="admin-loading-spinner"/, path);
    assert.match(page, /<link rel="stylesheet" href="\/admin\/(?:dashboard|dashboard-embed)\.css\?v=[0-9a-f]{12}" \/>/, path);
  }
});
