// How the homepage loads: the module graph its preload hints point into, and the loading placeholders
// the league tables show before their standings arrive.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const page = await readFile(new URL("index.html", root), "utf8");
const SITE = "https://site.test";

// Every module the homepage loads, by the exact URL it is requested under (query string included).
async function homepageModules() {
  const specifiers = [...page.matchAll(/<script type="module" src="([^"]+)"/g)].map(match => match[1]);
  const inline = [...page.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map(match => match[1]);
  const seen = new Map();
  const visit = async (source, base) => {
    const imports = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)].map(match => match[1]);
    for (const specifier of imports) {
      const url = new URL(specifier, base);
      if (url.origin !== SITE || seen.has(url.href)) continue;
      const path = url.pathname.slice(1);
      const text = await readFile(new URL(path, root), "utf8");
      seen.set(url.href, path);
      await visit(text, url);
    }
  };
  for (const source of inline) await visit(source, `${SITE}/index.html`);
  for (const specifier of specifiers) await visit(`import "${specifier}";`, `${SITE}/index.html`);
  return seen;
}

test("each modulepreload hint names a module the homepage imports under that exact URL", async () => {
  const modules = await homepageModules();
  const hints = [...page.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map(match => match[1]);
  assert.ok(hints.length >= 5);
  for (const href of hints) {
    if (href.startsWith("https://")) continue;
    assert.ok(modules.has(`${SITE}${href}`), `${href} is not imported under that URL, so the preload would be fetched twice`);
  }
});

test("the homepage loads each of its data modules under one URL", async () => {
  const modules = await homepageModules();
  const copies = new Map();
  for (const path of modules.values()) copies.set(path, (copies.get(path) || 0) + 1);
  // The topbar is shared by every page and keeps its own versioned copy of the sign-in client.
  const shared = new Set(["auth/supabase-auth.js"]);
  const duplicated = [...copies].filter(([path, count]) => count > 1 && !shared.has(path)).map(([path]) => path);
  assert.deepEqual(duplicated, []);
});

test("the inline homepage script loads the Supabase client only when it first reads", () => {
  const [inline] = [...page.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map(match => match[1]);
  assert.doesNotMatch(inline, /^\s*import\s[^(]*supabase-auth/m);
  assert.match(inline, /import\("\/auth\/supabase-auth\.js"\)/);
});

// Runs the placeholder script against stand-ins for the league hosts and returns their markup.
function placeholders() {
  const script = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1])
    .find(source => source.includes("data-league-skeleton"));
  assert.ok(script, "index.html draws the league placeholders");
  const hosts = ["ranked-podium", "pro-teams", "pro-players", "super-divisions"].map(kind => ({ dataset: { leagueSkeleton: kind }, innerHTML: "" }));
  vm.runInNewContext(script, { document: { querySelectorAll: () => hosts } });
  return Object.fromEntries(hosts.map(host => [host.dataset.leagueSkeleton, host.innerHTML]));
}

test("each league table is busy and holds a placeholder in its own layout until its standings arrive", async () => {
  for (const id of ["proTeamPreview", "proPlayerPreview", "superLeaguePreview"]) {
    assert.match(page, new RegExp(`id="${id}" aria-live="polite" aria-busy="true" data-league-skeleton=`));
  }
  assert.doesNotMatch(page, /league-loading|Loading Division/);
  const html = placeholders();
  const leagues = await readFile(new URL("home-leagues.js", root), "utf8");

  // Shotgun Pro League: the same column header, then 12 team rows and the top 10 players.
  assert.equal(html["pro-teams"].match(/class="pro-preview-row"/g).length, 12);
  assert.equal(html["pro-players"].match(/class="pro-preview-row"/g).length, 10);
  assert.match(leagues, /\.slice\(0, limit\)/);
  assert.match(leagues, /"U4:X15", 12, true\)/);
  assert.match(leagues, /"AE4:AH101", 10, false\)/);
  assert.match(html["pro-teams"], /<div class="pro-preview-columns" aria-hidden="true"><span>Rank<\/span><span>Team<\/span><span>Score<\/span><\/div>/);
  assert.match(html["pro-players"], /<span>Player<\/span>/);
  assert.match(html["pro-players"], /class="pro-preview-name is-player"><span class="pro-preview-logo-slot"><\/span><span class="skeleton pro-player-avatar">/);

  // Super League: three division cards, each the real table header over 10 rows.
  const divisions = html["super-divisions"].split('<div class="league-panel super-preview-card').slice(1);
  assert.equal(divisions.length, 3);
  const header = leagues.match(/<thead>.*?<\/thead>/)[0];
  divisions.forEach((division, index) => {
    assert.match(division, new RegExp(`^ division-${index + 1}"><h3 class="super-preview-title">Division ${index + 1}</h3>`));
    assert.ok(division.includes(header), "the placeholder table repeats the standings header");
    assert.equal(division.match(/<tr>/g).length, 11);
  });

  // Screen readers hear one loading status per table, never the placeholder rows.
  for (const markup of Object.values(html)) {
    assert.equal(markup.match(/<p class="events-sr-only">Loading [^<]+…<\/p>/g).length, 1);
  }
  for (const kind of ["pro-teams", "pro-players"]) {
    assert.match(html[kind], /^<p class="events-sr-only">[^<]+<\/p><div class="pro-preview-columns" aria-hidden="true">(?:<span>\w+<\/span>){3}<\/div><ol class="pro-preview-list is-skeleton" aria-hidden="true">(?:(?!<\/?ol)[\s\S])*<\/ol>$/);
  }
  // Only each division's real heading is left for screen readers beside the status.
  divisions.forEach(division => assert.match(division, /<\/h3><table class="super-table is-skeleton" aria-hidden="true">(?:(?!<\/?table)[\s\S])*<\/table><\/div>$/));
  assert.doesNotMatch(html["super-divisions"].replace(/<table[\s\S]*?<\/table>/g, ""), /<td|<span/);
});

test("each Ranked League game shows a placeholder podium, built like the real one, until its standings arrive", async () => {
  for (const id of ["rankedResortBody", "rankedNssBody"]) {
    assert.match(page, new RegExp(`id="${id}" aria-label="[^"]+" aria-busy="true" data-league-skeleton="ranked-podium"></div>`));
  }
  assert.doesNotMatch(page, /<div class="rank-loading" aria-label=/);
  const markup = placeholders()["ranked-podium"];
  const podium = markup.match(/<div class="ranked-podium is-skeleton" aria-hidden="true">([\s\S]*)<\/div><div class="rank-loading" aria-hidden="true"><\/div>$/);
  assert.ok(podium, "the podium placeholder is hidden from screen readers, with the table's rows striped after it");
  // The real podium's classes, places and parts, with bars where the player's details will be.
  const players = podium[1].split('<div class="podium-player" ').slice(1);
  assert.deepEqual(players.map(player => player.match(/^data-rank="(\d)"/)[1]), ["1", "2", "3"]);
  players.forEach((player, index) => {
    assert.match(player, /<span class="skeleton podium-avatar"><\/span><span class="podium-name"><span class="skeleton league-skeleton-bar"><\/span><\/span>/);
    assert.match(player, new RegExp(`<span class="podium-place">${index + 1}<span class="podium-place-suffix">${["st", "nd", "rd"][index]}</span></span>`));
    assert.match(player, /<strong class="podium-elo"><span class="skeleton league-skeleton-bar"><\/span><\/strong><span class="podium-rate"><span class="skeleton league-skeleton-bar"><\/span><\/span>/);
  });
  const table = await readFile(new URL("ranked/table.mjs", root), "utf8");
  assert.match(table, /<div class="ranked-podium" aria-label=/);
  assert.match(table, /<a class="podium-player.*?" data-rank=/);
  assert.match(table, /<img class="podium-avatar"/);

  // Collapsed, only the podium shows; the table stripes stand in for the expanded top 25.
  const css = await readFile(new URL("home-leagues.css", root), "utf8");
  assert.match(css, /\.ranked-preview-grid:not\(\.is-expanded\) \.rank-loading\{display:none\}/);
  assert.doesNotMatch(css, /\.rank-loading\{height:19\dpx/);

  // The standings, or the message that they could not load, end the busy state.
  const home = await readFile(new URL("ranked/home.mjs", root), "utf8");
  assert.match(home, /body\.setAttribute\("aria-busy", "true"\);\s*try \{/);
  assert.match(home, /\} finally \{\s*body\.removeAttribute\("aria-busy"\);\s*\}/);
});

test("the placeholders shimmer with the site skeleton, which holds still for reduced motion", async () => {
  const rankings = await readFile(new URL("ranked/rankings.css", root), "utf8");
  assert.match(page, /href="\/ranked\/rankings\.css/);
  assert.match(rankings, /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton \{ animation: none;/);
  assert.match(placeholders()["pro-teams"], /class="skeleton league-skeleton-bar"/);
});
