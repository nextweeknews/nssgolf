import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { appendHiddenTournamentRows, proLeagueRosterBlocks } from "../championship-qualifier-state.mjs";
import { tournamentStandings2026 } from "../championship-2026-qualification.mjs";

test("preserves the approved 2026 ranks, cutoff and all six event breakdowns", () => {
  const events = ["lightningCup2026", "worldCup2025", "worldOpen", "noptational2026", "superLeagueS5", "superLeagueS6"];
  const rows = tournamentStandings2026.map(player => [
    player.discordId || player.name.toLowerCase(), player.rank, player.total, player.qualified,
    ...events.map(key => {
      const award = player.events[key];
      return award ? [award.points, award.result] : null;
    }),
  ]);
  // Captured independently from the original scoring page at 1ea683a, in published order.
  assert.equal(createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    "c63caa82cabd3b562b1990bf49b780f5ab59fcdec5e7810c5ea1d7d2c043e097");
  assert.equal(rows.length, 116);
  assert.equal(tournamentStandings2026.filter(row => row.qualified).length, 20);
  assert.deepEqual(tournamentStandings2026.slice(19, 21).map(row => [row.name, row.rank, row.total, row.qualified]), [
    ["Jay_DeChambeau", 20, 70, true], ["NSS Leo", 21, 70, false],
  ]);
});

test("appends scored hidden tournament players after visible rows for admins", () => {
  const visible = [{ name:"Visible", total:10, hidden:false, rank:1, rankLabel:"1", qualified:true }];
  const all = [
    { name:"Hidden", total:20, hidden:true, rank:1, rankLabel:"1" },
    ...visible,
    { name:"Unscored hidden", total:0, hidden:true, rank:3, rankLabel:"3" },
  ];

  assert.deepEqual(appendHiddenTournamentRows(visible, all, true), [
    visible[0],
    { name:"Hidden", total:20, hidden:true, rank:"", rankLabel:"", qualified:false },
  ]);
});

test("keeps hidden tournament rows out of the public list", () => {
  const visible = [{ name:"Visible", total:10 }];
  assert.equal(appendHiddenTournamentRows(visible, [{ name:"Hidden", total:20, hidden:true }], false), visible);
});

test("routes every player-hide control through the audited admin visibility RPC", async () => {
  const sources = await Promise.all([
    "../championship.html",
    "../gpi.html",
    "../records.html",
    "../player-profile.js",
  ].map(async path => readFile(new URL(path, import.meta.url), "utf8")));

  for(const source of sources){
    assert.match(source, /import \{ setAdminVisibility \}/);
    assert.match(source, /await setAdminVisibility\(supabase,/);
  }

  assert.match(sources[0], /surfaceKey:"championship-qualifiers"/);
  assert.match(sources[1], /surfaceKey:"gpi"/);
  assert.match(sources[2], /surfaceKey:"global-ranks"/);
  assert.match(sources[3], /surfaceKey:"global-ranks"/);
});

test("World Cup helpers read no sheet and work on the published results", async () => {
  const source = await readFile(new URL("../worldcup-data.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /fetch\(|spreadsheets|workers\.dev|sheetId/i);
  const published = await readFile(new URL("../published-worldcup.mjs", import.meta.url), "utf8");
  assert.match(published, /readTournamentEdition\("worldcup", year\)/);

  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const worldCupData = await import(moduleUrl);
  assert.deepEqual(worldCupData.WORLD_CUP_YEARS, [2026, 2025, 2024]);
  assert.equal(worldCupData.fetchWorldCupValues, undefined);
  assert.equal(worldCupData.parseWorldCupSheet, undefined);

  // The shape readPublishedWorldCup builds from a published edition.
  const group = {
    name:"Group A",
    standings:[{ rank:1, team:"Canada", points:"3", differential:"2", record:"1-0-0" }],
    games:[{ id:"Group A-1-1", group:"Group A", block:1, team1:"Canada", score1:"2", team2:"Japan", score2:"1" }],
  };
  const data = {
    rosterPlayers:[{ team:"Canada", playerName:"Player", discordId:"123456" }],
    groupByTeam:new Map([["Canada", { group, standing:group.standings[0] }]]),
    bracket:[{ id:1, round:"F", team1:"Canada", score1:"W", team2:"Japan", score2:"F" }],
  };
  assert.deepEqual(worldCupData.findWorldCupTeamNamesForDiscordId(data, "<@123456>"), ["Canada"]);
  const { groupEntry, groupMatches, bracketMatches } = worldCupData.worldCupMatchesForTeam(data, "Canada");
  assert.equal(groupEntry.standing.record, "1-0-0");
  assert.equal(worldCupData.getWorldCupMatchOutcome(groupMatches[0], "Canada").score, "2-1");
  assert.equal(bracketMatches[0].round, "Final");
  assert.equal(worldCupData.getWorldCupMatchOutcome(bracketMatches[0], "Japan").outcome, "loss");
  assert.equal(worldCupData.worldCupFlagForTeam("Canada B"), "ca");
});

test("the Lightning Cup distinguishes an advancing bye from a scored bracket pick", async () => {
  const { lightningCupResults } = await import("../lightningcup/published-results.mjs");
  const bracket = {
    stages:[{ id:1, stage_key:"bracket" }],
    entrants:[{ id:2, display_name:"Player", discord_user_id:"12345", details:{} }],
    stage_entries:[{ stage_id:1, entrant_id:2, seed:3, slot:1 }],
    matches:[{ id:7, stage_id:1, round_code:"R64", match_number:1, group_key:"1" }],
    bracket_state:[{ match_id:7, a_entrant_id:2, b_is_bye:true, winner_side:"a", status:"bye" }],
    match_games:[],
  };
  const results = lightningCupResults(bracket);
  assert.equal(results.seedDiscordMap.get("Player"), "12345");
  const [match] = results.actualMatches;
  assert.equal(match.winner, "");
  assert.deepEqual(match.top, { name:"Player", seed:3, score:null, setScores:["", "", ""] });
  assert.equal(match.bottom.name, "BYE");
});

test("the World Open preserves direct qualifier field order and early draw releases", async () => {
  const { worldOpenResults } = await import("../worldopen/published-results.mjs");
  const bracket = {
    stages:[{ id:1, stage_key:"bracket", rules:{ draw_released:{ R1:true, R2:false } } }],
    entrants:[{ id:2, display_name:"First" }, { id:3, display_name:"Second" }],
    stage_entries:[
      { stage_id:1, entrant_id:3, details:{ enters_at:"R32", field_order:2 } },
      { stage_id:1, entrant_id:2, details:{ enters_at:"R32", field_order:1 } },
    ],
    matches:[], bracket_state:[], match_games:[],
  };
  const { rounds } = worldOpenResults(bracket);
  assert.equal(rounds[0].allowMatchups, true);
  assert.equal(rounds[1].allowMatchups, false);
  assert.deepEqual(rounds[2].field, ["First", "Second"]);
});

test("Championship qualifiers keep each Pro League player in the correct five-row team block", () => {
  const teams = ["North", "N1", "", "N3", "N4", "South", "S1", "S2", "S3", "S4"];
  for(const nameColumn of [0, 2]){
    const rows = teams.map(name => name ? [...Array(nameColumn).fill(""), name] : []);
    const header = [...Array(nameColumn).fill(""), "Team/Player"];
    for(const input of [rows, [header, ...rows]]){
      const blocks = proLeagueRosterBlocks(input, nameColumn);
      assert.deepEqual(blocks.map(({ teamName, players }) => [teamName, players]), [
        ["North", ["N1", "N3", "N4"]],
        ["South", ["S1", "S2", "S3", "S4"]],
      ]);
      assert.equal(blocks[1].teamRow, rows[5]);
    }
  }
});
