import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ResultsDocument, asDiscordId, asInteger, nameKey, parseScore, prefixCompetitionKeys, serialToIso, slug,
} from "./document.mjs";
import { bracketSide, plainReference, readMatchScores, referencesIn } from "./adapters/common.mjs";
import { workbookFromObject } from "./xlsx.mjs";

test("cell helpers read the sheets' conventions", () => {
  assert.equal(nameKey("  Sample_Name \n second "), "sample_name second");
  assert.equal(slug("Promotion to D1"), "promotion-to-d1");
  assert.equal(asInteger(2), 2);
  assert.equal(asInteger(2.5), null);
  assert.equal(asInteger("  (+)4"), 4);
  assert.equal(asInteger("-13"), -13);
  assert.equal(asInteger("+13"), 13);
  assert.equal(asInteger("DQ"), null);
  assert.deepEqual(parseScore("F"), { score: null, text: "F" });
  assert.deepEqual(parseScore(3), { score: 3, text: null });
  assert.deepEqual(parseScore(""), { score: null, text: null });
  assert.equal(asDiscordId("900000000000000101"), "900000000000000101");
  assert.equal(asDiscordId("not an id"), null);
  assert.equal(asDiscordId(9.000000000000001e17), null, "a float has lost digits and is not trusted");
  assert.equal(serialToIso(25569), "1970-01-01T00:00:00.000Z");
});

test("match scores: F and W become an explicit forfeit", () => {
  assert.deepEqual(readMatchScores(2, 0), { scoreA: 2, scoreB: 0, scoreAText: null, scoreBText: null, outcome: "normal", forfeitSide: null });
  assert.equal(readMatchScores("F", "W").forfeitSide, "a");
  assert.equal(readMatchScores(null, "f").forfeitSide, "b");
  assert.equal(readMatchScores("W", null).forfeitSide, "b");
  assert.equal(readMatchScores("-", "-").outcome, "normal");
});

test("formula references are found, with tab names and without text", () => {
  assert.deepEqual(plainReference("'S7 Setup'!$B$5"), { sheet: "S7 Setup", column: "B", row: 5 });
  assert.deepEqual(plainReference("AB3"), { sheet: null, column: "AB", row: 3 });
  assert.equal(plainReference("IF(A1=\"\",\"\",A1)"), null);
  assert.deepEqual(
    referencesIn("IF('S7 Winners Bracket'!K5=\"\",\"Loser of A1 \" & 'S7 Winners Bracket'!A5,K6)"),
    [
      { sheet: "S7 Winners Bracket", column: "K", row: 5 },
      { sheet: "S7 Winners Bracket", column: "A", row: 5 },
      { sheet: null, column: "K", row: 6 },
    ],
  );
  assert.deepEqual(referencesIn("SUM(LOG10(A1))"), [{ sheet: null, column: "A", row: 1 }]);
});

test("bracketSide tells a feeder link from a typed player and a bye", () => {
  const sheet = workbookFromObject({
    Bracket: { A1: "Ann", B1: { f: "T2", v: "Ann" }, C1: "BYE", D1: { f: "Field!B4", v: "Cy" }, E1: { f: "T9", v: "" } },
  }).sheet("Bracket");
  const links = [{ sheet: null, column: "T", outcome: "winner", stage_key: "bracket", matchKeyForRow: (row) => (row === 2 ? 7 : null) }];
  const resolveEntrant = (name) => `key:${name}`;
  assert.deepEqual(bracketSide(sheet, "A1", { links, resolveEntrant }), { entrant: "key:Ann" });
  assert.deepEqual(bracketSide(sheet, "B1", { links, resolveEntrant }), { from: { stage_key: "bracket", match_key: "7" }, outcome: "winner" });
  assert.deepEqual(bracketSide(sheet, "C1", { links, resolveEntrant }), { bye: true });
  assert.deepEqual(bracketSide(sheet, "D1", { links, resolveEntrant }), { entrant: "key:Cy" });
  assert.equal(bracketSide(sheet, "E1", { links, resolveEntrant }), null);
  assert.equal(bracketSide(sheet, "Z9", { links, resolveEntrant }), null);
});

test("entrants merge on the case-folded name and keep the first spelling", () => {
  const document = new ResultsDocument("test");
  const edition = document.edition(document.competition({ key: "masters", name: "Masters", kind: "tournament" }), {
    key: "2026", label: "2026", ordinal: 2026,
  });
  const first = document.entrant(edition, "Tester", { discordId: "900000000000000001" });
  const second = document.entrant(edition, " TESTER ", { seed: 4, details: { note: "x" } });
  assert.equal(first, second);
  assert.equal(document.entrants.length, 1);
  assert.equal(document.entrants[0].display_name, "Tester");
  assert.equal(document.entrants[0].seed, 4);
  assert.deepEqual(document.entrants[0].details, { note: "x" });

  // A second Discord ID for the same name is refused, and so is a taken ID.
  document.entrant(edition, "Tester", { discordId: "900000000000000002" });
  document.entrant(edition, "Other", { discordId: "900000000000000001" });
  assert.equal(document.entrants[0].discord_user_id, "900000000000000001");
  assert.equal(document.entrants[1].discord_user_id, null);
  assert.equal(document.warnings.length, 2);

  // A different spelling is matched through the Discord ID and kept as an alias.
  const alias = document.annotateEntrant(edition, "Tester11", { discordId: "900000000000000001", details: { qualification: "Winner" } });
  assert.equal(alias, "tester");
  assert.deepEqual(document.entrants[0].details.aliases, ["Tester11"]);
  assert.equal(document.entrants.length, 2);

  // A lookup tab only links players who are in the results.
  assert.equal(document.linkDiscordId(edition, "Nobody", "900000000000000009"), null);
  assert.equal(document.entrants.length, 2);
});

test("stages, matches and stage entries refuse duplicates", () => {
  const document = new ResultsDocument("test");
  const edition = document.edition(document.competition({ key: "c", name: "C", kind: "league" }), { key: "1", label: "1", ordinal: 1 });
  const stage = document.stage(edition, { key: "bracket", label: "Bracket", format: "bracket" });
  assert.throws(() => document.stage(edition, { key: "bracket", label: "Again", format: "bracket" }), /twice/);
  document.match(stage, { key: 1, sortOrder: 1 });
  assert.throws(() => document.match(stage, { key: "1", sortOrder: 2 }), /twice/);
  const entrant = document.entrant(edition, "Ann");
  document.stageEntry(stage, { entrant });
  assert.throws(() => document.stageEntry(stage, { entrant }), /twice/);
  assert.equal(document.hasStageEntry(stage, "entrant:ann"), true);
  // Empty games are not stored; a dash is kept as text.
  document.game(stage, "1", { number: 1, a: null, b: "" });
  document.game(stage, "1", { number: 2, a: "-", b: -12 });
  assert.equal(document.matchGames.length, 1);
  assert.deepEqual([document.matchGames[0].score_a, document.matchGames[0].score_a_text, document.matchGames[0].score_b], [null, "-", -12]);
});

test("expectations, explanations and the synthetic prefix", () => {
  const document = new ResultsDocument("test");
  const edition = document.edition(document.competition({ key: "c", name: "C", kind: "league" }), { key: "1", label: "1", ordinal: 1 });
  document.expect("Tab", "B2", "", { source: "bracket", ...edition, stage_key: "s", field: "winner_name" });
  assert.equal(document.expectations[0].expected, null);
  document.explain("Tab", "K5:AB5", "empty row");
  document.explain("Tab", "G", "label");
  assert.equal(document.explanationFor("Tab", "L5"), "empty row");
  assert.equal(document.explanationFor("Tab", "AC5"), null);
  assert.equal(document.explanationFor("Tab", "G99"), "label");
  assert.equal(document.explanationFor("Other", "G99"), null);
  document.archivedRanking("c", { season: 1, position: 1, player_name: "Ann" });
  prefixCompetitionKeys(document, "synthetic-");
  assert.equal(document.competitions[0].competition_key, "synthetic-c");
  assert.equal(document.editions[0].competition_key, "synthetic-c");
  assert.equal(document.expectations[0].competition_key, "synthetic-c");
  assert.equal(document.archivedRankings[0].competition_key, "synthetic-c");
  assert.equal("index" in JSON.parse(JSON.stringify(document)), false);
});
