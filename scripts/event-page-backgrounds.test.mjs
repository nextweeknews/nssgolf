import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Event, tournament and league pages sit on the site's plain background, not a tint of their theme colour.
const PAGES = [
  "championship.html",
  "lightningcup/index.html",
  "lightningcup/match/index.html",
  "masters.html",
  "worldcup.html",
  "worldopen/index.html",
  "ranked/index.html",
  "ranked/resort/index.html",
  "proleague/index.html",
  "superleague/index.html",
  "superleague/signup.html",
];

test("every band on the event and league pages uses the plain site background", async () => {
  for (const path of PAGES) {
    const page = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
    const bands = (page.match(/class="[^"]*"/g) ?? []).filter((attr) => /\bsite-band\b/.test(attr));
    assert.ok(bands.length, `${path} has a band`);
    for (const band of bands) assert.match(band, /\bis-plain\b/, `${path}: ${band}`);
  }
});

test("The Noptational's sticky-column fill matches the plain background", async () => {
  const page = await readFile(new URL("../noptational.html", import.meta.url), "utf8");
  assert.match(page, /--row-fill:var\(--bg\);/);
  assert.doesNotMatch(page, /color-mix\(in srgb,var\(--theme\) 4%,var\(--bg\)\)/);
});
