import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import sharp from "sharp";
import { SMALL_TEAM_LOGOS, smallTeamLogoSrc } from "../proleague/small-logos.mjs";
import { GOLF_SMALL_SIZE, TEAM_LOGO_SMALL_SIZE, teamLogoOriginals } from "./build-small-logos.mjs";

const root = new URL("../", import.meta.url);

test("every site team logo has a small copy, and only those are listed", async () => {
  const names = teamLogoOriginals().map((file) => file.replace(/\.png$/, ""));
  assert.deepEqual([...SMALL_TEAM_LOGOS].sort(), names);
  assert.deepEqual(
    readdirSync(new URL("proleague/logos/small/", root)).sort(),
    names.map((name) => `${name}.png`),
  );
  for(const name of names){
    const { width, height, format } = await sharp(new URL(`proleague/logos/small/${name}.png`, root).pathname).metadata();
    assert.equal(format, "png");
    assert.equal(Math.min(width, height), TEAM_LOGO_SMALL_SIZE, name);
  }
});

test("maps site team logos to their small copy and leaves other logos alone", () => {
  assert.equal(smallTeamLogoSrc("/proleague/logos/snipers.png"), "/proleague/logos/small/snipers.png");
  assert.equal(smallTeamLogoSrc("/proleague/logos/new-team.png"), "/proleague/logos/new-team.png");
  const uploaded = "https://example.supabase.co/storage/v1/object/public/team-logos/12/logo.png";
  assert.equal(smallTeamLogoSrc(uploaded), uploaded);
  assert.equal(smallTeamLogoSrc(""), "");
  assert.equal(smallTeamLogoSrc(undefined), "");
});

test("the homepage standings draw the small team logos", () => {
  const source = readFileSync(new URL("home-leagues.js", root), "utf8");
  assert.match(source, /import \{ smallTeamLogoSrc \} from "\/proleague\/small-logos\.mjs\?v=[0-9a-f]{12}";/);
  assert.match(source, /const logo = team \? smallTeamLogoSrc\(proLeagueTeamLogoSrc\(team\)\) : "";/);
});

test("the small golf logo exists at its built size", async () => {
  const path = new URL("logos/golf-small.png", root).pathname;
  assert.ok(existsSync(path));
  const { width, height } = await sharp(path).metadata();
  assert.deepEqual([width, height], [GOLF_SMALL_SIZE, GOLF_SMALL_SIZE]);
});
