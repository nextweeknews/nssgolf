import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const css = await readFile(new URL("../ranked/rankings.css", import.meta.url), "utf8");

test("the ranked standings' edge columns carry no page-margin padding", () => {
  assert.match(css, /\.season-table \.ranking-table :is\(th, td\):first-child \{ width: 44px; border-radius: 0; \}/);
  assert.match(css, /\.season-table \.ranking-table :is\(th, td\):last-child \{ border-radius: 0; \}/);
  assert.doesNotMatch(css, /\.season-table \.ranking-table[^{]*\{[^}]*var\(--band-pad-x\)/);
  // On phones the last column is still wide enough for its "Matches" heading.
  assert.match(css, /\.season-table \.ranking-table th:nth-child\(n\+3\):last-child \{ width: 50px; \}/);
});

test("on phones the Resort table keeps its rates on screen beside a pinned, narrow player column", () => {
  const phone = css.slice(css.indexOf("/* On phones the Resort player column"));
  assert.match(phone, /--player-column: clamp\(96px, 30vw, 150px\);/);
  assert.match(phone, /min-width: calc\(var\(--rank-column\) \+ var\(--player-column\) \+ 5 \* 41px \+ 50px \+ 3 \* 48px \+ 50px\);/);
  assert.match(phone, /\.season-table \.resort-stats-table th:nth-child\(2\) \{ width: var\(--player-column\); \}/);
  assert.match(phone, /\.season-table \.resort-stats-table th:nth-last-child\(-n\+4\) \{ width: 48px; \}/);
  // The pinned cells sit at the selector weight of the plain cells, so row colours still win over the page colour.
  assert.match(phone, /:where\(tr:not\(\.qualifier-cutoff, \.player-detail\)\) > :is\(th, td\):nth-child\(-n\+2\) \{\s*position: sticky;/);
  assert.match(phone, /\.qualifier-cutoff-note \{ position: sticky;/);
  assert.doesNotMatch(css, /min-width: 752px/);
});

test("on phones the season's end countdown is left out of the toolbar", () => {
  assert.match(css, /\.ranking-season-dates:has\(\.ranking-countdown\) \{ display: none; \}/);
});

test("homepage table rows hover square, with only the bottom row following the card's rounded corners", async () => {
  const css = await readFile(new URL("../home-leagues.css", import.meta.url), "utf8");
  assert.match(css, /\.league-dashboard \.league-panel\{--panel-radius:10px;[^}]*border:1px solid var\(--line\);border-radius:var\(--panel-radius\)/);
  assert.match(css, /\.league-dashboard :is\(\.ranking-table,\.super-table\) :is\(th,td\):is\(:first-child,:last-child\)\{border-radius:0\}/);
  assert.match(css, /\.league-dashboard :is\(\.ranking-table,\.super-table\) tbody tr\{border-radius:0\}/);
  assert.match(css, /\.league-panel\{--panel-radius:10px;--bottom-row-radius:calc\(var\(--panel-radius\) - 1px\);/);
  assert.match(css, /tbody tr:last-child>td:first-child\{border-bottom-left-radius:var\(--bottom-row-radius\)\}/);
  assert.match(css, /tbody tr:last-child>td:last-child\{border-bottom-right-radius:var\(--bottom-row-radius\)\}/);
  // The ranked tables end above the expand row, not at the card's corner, so their bottom row stays square.
  assert.match(css, /\.ranked-current-card\{--bottom-row-radius:0px;border-bottom:0\}/);
});

test("the homepage's two ranked games share one card that opens on the podiums with an expand row", async () => {
  const [index, homeCss, home] = await Promise.all([
    readFile(new URL("../index.html", import.meta.url), "utf8"),
    readFile(new URL("../home-leagues.css", import.meta.url), "utf8"),
    readFile(new URL("../ranked/home.mjs", import.meta.url), "utf8"),
  ]);
  assert.match(index, /<div class="ranked-preview-grid" id="rankedPreviewGrid">/);
  assert.match(index, /<button type="button" class="ranked-expand" id="rankedExpand" aria-expanded="false" aria-controls="rankedResortBody rankedNssBody"><span class="ranked-expand-label">Expand rankings<\/span><svg class="lucide lucide-chevron-down"/);
  // No gap and square inner corners, with one rule between the columns.
  assert.match(homeCss, /\.ranked-preview-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);grid-template-rows:auto auto auto;gap:0;/);
  assert.match(homeCss, /\.ranked-current-card\[data-preview="resort"\]\{border-radius:var\(--panel-radius\) 0 0 0\}/);
  assert.match(homeCss, /\.ranked-current-card\[data-preview="nss"\]\{border-left:0;border-radius:0 var\(--panel-radius\) 0 0\}/);
  assert.match(homeCss, /\.ranked-expand-row\{grid-column:1\/-1;[^}]*border-radius:0 0 10px 10px/);
  // Collapsed by default: tables hidden until the button adds is-expanded.
  assert.match(homeCss, /\.ranked-preview-grid:not\(\.is-expanded\) \.ranking-preview-body \.ranking-table\{display:none\}/);
  assert.match(home, /grid\.classList\.toggle\("is-expanded", expanded\);/);
  assert.match(home, /expand\.setAttribute\("aria-expanded", String\(expanded\)\);/);
});

test("collapsing the homepage rankings keeps the button where it was on screen", async () => {
  const home = await readFile(new URL("../ranked/home.mjs", import.meta.url), "utf8");
  const handler = home.slice(home.indexOf('expand.addEventListener("click"'));
  assert.ok(handler.indexOf("const before = expand.getBoundingClientRect().top;") < handler.indexOf('grid.classList.toggle("is-expanded", expanded);'));
  assert.match(handler, /if \(!expanded\) window\.scrollBy\(\{ top: expand\.getBoundingClientRect\(\)\.top - before, behavior: "instant" \}\);/);
});
