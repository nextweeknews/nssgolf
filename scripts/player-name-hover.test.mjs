import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

// Hovered player names brighten (with the pointer cursor) instead of underlining. Only these links,
// none of them a player's name, still underline on hover.
const ALLOWED_UNDERLINE_ON_HOVER = [
  ".ranked-teamup-link:hover",
  ".proleague-history :is(.season-entry-name,.stage-header) a:hover",
  ".tournament-title a:hover",
  ".league-more:hover,.teamup-credit:hover,.league-dashboard .view-rankings:hover",
  ".back-link:hover",
  ".view-rankings:hover",
  ".ranking-page .teamup-credit:hover",
  ".admin-url-table a:hover",
  ".site-link:hover",
  ".signup-banner .link:hover",
];

test("no player name underlines on hover", async () => {
  const files = execFileSync("git", ["ls-files", "*.css", "*.html"], { cwd: root, encoding: "utf8" })
    .split("\n").filter(file => file && !file.startsWith("dist/"));
  const offenders = [];
  for (const file of files) {
    let source;
    try { source = await readFile(new URL(file, root), "utf8"); } catch { continue; }
    for (const [, selector, body] of source.matchAll(/([^{}]*:hover[^{}]*)\{([^{}]*)\}/g)) {
      if (!/text-decoration\s*:\s*underline/.test(body)) continue;
      const name = selector.trim().split("\n").map(line => line.trim()).join(" ");
      if (!ALLOWED_UNDERLINE_ON_HOVER.includes(name)) offenders.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("hovered player names brighten to white", async () => {
  const read = file => readFile(new URL(file, root), "utf8");
  const [theme, rankings, home, superleague, proleague] = await Promise.all(
    ["site-theme.css", "ranked/rankings.css", "home-leagues.css", "superleague/index.html", "proleague/index.html"].map(read),
  );
  assert.match(theme, /\.site-player:any-link\{cursor:pointer\}\n\.site-player:any-link:hover span\{color:#fff\}/);
  assert.match(rankings, /\.ranking-player:any-link:hover span, \.podium-player:any-link:hover \.podium-name \{ color: #fff; \}/);
  assert.match(home, /\.league-dashboard \.super-table a\.super-player-link:hover \.super-player-name\{color:#fff\}/);
  assert.match(superleague, /\.player-btn:hover\{color:#fff\}/);
  assert.match(proleague, /\.team-cell\.player-cell:hover \.pro-player-name\{color:#fff\}/);
});
