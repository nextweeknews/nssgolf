import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";

import { worldCupTeamData } from "../player-results.mjs";

// worldcup-data.js is a browser module with a .js name in a CommonJS
// package; load it as the module it is.
registerHooks({
  load(url, context, nextLoad){
    if(new URL(url).pathname.endsWith("/worldcup-data.js")) return { ...nextLoad(url, { ...context, format:"module" }), format:"module" };
    return nextLoad(url, context);
  },
});
const { readPublishedWorldCup } = await import("../published-worldcup.mjs");
const {
  WORLD_CUP_YEARS,
  baseWorldCupTeamName,
  worldCupFlagCodeForTeam,
  worldCupMatchHasScore,
  worldCupMatchesForTeam,
} = await import("../worldcup-data.js");

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

// A 2026-shaped edition, invented: one group of two teams, a bracket whose
// first round has an open wildcard slot and whose final is fed by winners.
function edition2026(){
  const teams = [
    { id:1, name:"USA 1", sort_order:1 }, { id:2, name:"Laos 1", sort_order:2 },
    { id:3, name:"Belgium 1", sort_order:3 }, { id:4, name:"Denmark 1", sort_order:4 },
  ];
  return {
    edition:{ competition_key:"worldcup", edition_key:"2026", label:"2026", status:"published" },
    stages:[
      { id:10, stage_key:"groups", label:"Group stage", format:"round_robin", rules:{ record_format:"W-L-T" } },
      { id:11, stage_key:"finals", label:"Final stage", format:"bracket", rules:{} },
    ],
    teams,
    entrants:[
      { id:21, team_id:1, display_name:"player-one", discord_user_id:"900000000000002601", sort_order:1 },
      { id:22, team_id:1, display_name:"player-two", discord_user_id:"900000000000002602", sort_order:2 },
    ],
    stage_entries:[
      { id:31, stage_id:10, team_id:1, group_key:"A", slot:1, typed_points:3, typed_diff:1, typed_record:"1-0-0", details:{} },
      { id:32, stage_id:10, team_id:2, group_key:"A", slot:2, typed_points:0, typed_diff:-1, typed_record:"0-1-0", details:{} },
    ],
    matches:[
      { id:41, stage_id:10, match_key:"a-md1-1", group_key:"A", week:1, round_code:"MD1", a_team_id:1, b_team_id:2, score_a:2, score_b:1, details:{} },
      { id:42, stage_id:11, match_key:"1", match_number:1, round_code:"SF", a_team_id:1, b_team_id:null, details:{ b_label:"Wildcard 1" } },
      { id:43, stage_id:11, match_key:"2", match_number:2, round_code:"SF", a_team_id:3, b_team_id:4, score_a:0, score_b:2, details:{} },
      { id:44, stage_id:11, match_key:"3", match_number:3, round_code:"F", a_team_id:null, b_team_id:null,
        a_from_match_id:42, a_from_outcome:"winner", b_from_match_id:43, b_from_outcome:"winner", details:{} },
    ],
    bracket_state:[
      { match_id:42, a_team_id:1, b_team_id:null, status:"pending" },
      { match_id:43, a_team_id:3, b_team_id:4, status:"played", winner_side:"b" },
      { match_id:44, a_team_id:null, b_team_id:4, a_pending_match_id:42, status:"pending" },
    ],
  };
}

test("2026 is the World Cup page's first year, before 2025 and 2024", () => {
  assert.deepEqual(WORLD_CUP_YEARS, [2026, 2025, 2024]);
});

test("every 2026 team shows its country's flag", () => {
  const flags = {
    "Australia 1":"au", "Belgium 1":"be", "Canada 2":"ca", "China 3":"cn", "Denmark 1":"dk", "England 3":"gb-eng",
    "Europe 1":"eu", "France 1":"fr", "Germany 1":"de", "Ireland 1":"ie", "India 1":"in", "Italy 1":"it",
    "Laos 1":"la", "Mexico 1":"mx", "Netherlands 1":"nl", "Taiwan 1":"tw", "USA 3":"us",
  };
  for(const [team, code] of Object.entries(flags)) assert.equal(worldCupFlagCodeForTeam(team), code, team);
  // Earlier years' lettered teams keep their flags.
  assert.equal(baseWorldCupTeamName("USA A"), "USA");
  assert.equal(worldCupFlagCodeForTeam("Taiwan B"), "tw");
  assert.equal(worldCupFlagCodeForTeam("Bye"), "");
});

test("the published reader resolves later rounds through feeders and keeps open slot labels", async () => {
  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return new Response(JSON.stringify(edition2026()), { status:200, headers:{ "Content-Type":"application/json" } });
  };
  try{
    const data = await readPublishedWorldCup(2026);
    assert.deepEqual(bodies, [{ p_competition:"worldcup", p_edition:"2026" }]);
    assert.equal(data.groups.length, 1);
    assert.deepEqual(data.groups[0].standings.map((row) => [row.team, row.points, row.record]), [["USA 1", "3", "1-0-0"], ["Laos 1", "0", "0-1-0"]]);
    assert.equal(data.rosterTeamMap.get("USA 1").players.length, 2);
    const [semi, other, final] = data.bracket;
    assert.deepEqual([semi.team1, semi.team2, semi.label2], ["USA 1", "", "Wildcard 1"]);
    assert.deepEqual([other.team2, other.score2], ["Denmark 1", "2"]);
    // The final names Denmark 1, who won their semifinal; the other side waits.
    assert.deepEqual([final.round, final.team1, final.team2], ["F", "", "Denmark 1"]);
    assert.equal(worldCupMatchHasScore(final), false, "an unplayed final names no champion");
    assert.equal(worldCupMatchHasScore(other), true);
    assert.deepEqual(worldCupMatchesForTeam(data, "Denmark 1").bracketMatches.map((match) => match.id), [2, 3]);
  }finally{
    globalThis.fetch = originalFetch;
  }
});

test("published World Cup forfeits and overrides determine the champion and highlighted side", async () => {
  const { worldCupBracketHtml, worldCupChampion } = await import("../worldcup-stages.mjs");
  const originalFetch = globalThis.fetch;
  try{
    for(const [year, outcome, left, right, winnerSide] of [
      [2030, "forfeit", null, null, "b"], [2031, "normal", 2, 2, "a"],
      [2032, "normal", 5, 1, "b"], [2033, "void", 5, 1, null],
    ]){
      const edition = edition2026();
      const final = edition.matches.at(-1);
      Object.assign(final, { outcome, score_a:left, score_b:right, winner_override:outcome === "normal" ? winnerSide : null });
      Object.assign(edition.bracket_state.at(-1), { a_team_id:1, b_team_id:4, status:outcome === "normal" ? "played" : outcome, winner_side:winnerSide });
      globalThis.fetch = async () => Response.json(edition);
      const expected = winnerSide === "a" ? "USA 1" : winnerSide === "b" ? "Denmark 1" : "";
      for(const data of [await readPublishedWorldCup(year), worldCupTeamData(edition)]){
        assert.equal(worldCupChampion(data), expected);
        const finalOnly = { ...data, bracket:[data.bracket.at(-1)] };
        const winningRows = [...worldCupBracketHtml(finalOnly).matchAll(/class="wc-match-row is-winner"[^]*?class="wc-team-label-text">([^<]+)/g)];
        assert.deepEqual(winningRows.map(row => row[1]), expected ? [expected] : []);
      }
    }
  }finally{
    globalThis.fetch = originalFetch;
  }
});

test("a player's profile reads the same feeder-resolved bracket", () => {
  const data = worldCupTeamData(edition2026());
  assert.equal(data.year, 2026);
  assert.deepEqual(data.bracket.map((match) => [match.id, match.team1, match.team2]), [[1, "USA 1", ""], [2, "Belgium 1", "Denmark 1"], [3, "", "Denmark 1"]]);
  assert.equal(data.bracket[0].label2, "Wildcard 1");
});

test("the page shows open slots and leaves an undecided final without a champion", async () => {
  const page = await read("worldcup.html");
  // worldcup.html draws its bracket with the shared worldcup-stages.mjs, its cards sized to the window.
  assert.match(page, /panels\.bracket\.innerHTML = worldCupBracketHtml\(data, bracketSpacing\(bracketMatchHeight\)\);/);
  assert.match(page, /window\.addEventListener\("resize"/);
  const { worldCupBracketHtml, worldCupBracketRounds, worldCupChampion } = await import("../worldcup-stages.mjs");
  const data = worldCupTeamData(edition2026());
  const bracket = worldCupBracketHtml(data);
  assert.match(bracket, /wc-match-row is-open"><span class="wc-team-name"><span class="wc-team-label"><span class="wc-team-label-text">Wildcard 1</);
  assert.match(bracket, /--wc-match-height:64px/);
  assert.match(worldCupBracketHtml(data, { matchHeight:48, gap:4 }), /--wc-match-height:48px/);
  // A slot with no team and no label is left blank, and the final is marked for its connector.
  assert.doesNotMatch(bracket, /TBD/);
  assert.match(bracket, /wc-match-row is-open"><span class="wc-team-name"><span class="wc-team-label"><span class="wc-team-label-text"><\/span>/);
  assert.equal(bracket.match(/class="wc-bracket-match[^"]*\bis-final\b/g)?.length, 1);
  assert.deepEqual(worldCupBracketRounds(data.bracket, data.year).map(round => round.label), ["Semifinals", "Final"]);
  assert.equal(worldCupChampion(data), "");
  const final = data.bracket.find(match => match.round === "F");
  assert.equal(worldCupChampion({ ...data, bracket: [...data.bracket.filter(match => match !== final), { ...final, team1: "USA 1", score1: "1", score2: "3" }] }), "Denmark 1");
  const { getWorldCupMatchWinnerLoser } = await import("../worldcup-data.js");
  const tied = { team1:"USA 1", team2:"Denmark 1", score1:"2", score2:"2" };
  assert.equal(getWorldCupMatchWinnerLoser(tied, true).winner, "USA 1", "legacy sheet order breaks the tie");
  assert.equal(getWorldCupMatchWinnerLoser({ ...tied, winnerSide:null }, true).winner, "", "a published unresolved match has no winner");
});

test("navigation and the 2026 calendar point to the 2026 World Cup", async () => {
  const home = await read("index.html");
  const row = /<div class="calendar-row" id="calendar-event-2026-10-world-cup"[^>]*>[\s\S]*?<\/a>/.exec(home)?.[0] ?? "";
  assert.match(row, /data-winner-loader="worldCup2026"/);
  assert.match(row, /href="\/worldcup\.html\?year=2026"/);
  assert.match(home, /worldCup2026:\(\) => loadWorldCupWinner\(2026\)/);
  // Earlier years keep their own links.
  assert.match(home, /href="\/worldcup\.html\?year=2025"/);
  const events = await read("site-events.js");
  assert.match(events, /\["World Cup", "NOV", "\/worldcup\.html\?year=2026", "#5cabd8"\]/);
});
