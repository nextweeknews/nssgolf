import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { tournamentEditionFromSearch } from "../tournament-edition-url.mjs";
import { mastersPageResults } from "../masters-results.mjs";

const mastersPath = new URL("../masters.html", import.meta.url);

function element(){
  return {
    className:"",
    dataset:{},
    hidden:false,
    innerHTML:"",
    textContent:"",
  };
}

test("Masters keeps published results visible when member enrichment fails", async () => {
  const html = await readFile(mastersPath, "utf8");
  const scripts = [...html.matchAll(/<script type="module"(?:\s+src="[^"]+")?>([\s\S]*?)<\/script>/g)];
  const source = scripts.at(-1)?.[1] || "";

  assert.match(source, /from "\/auth\/supabase-auth\.js\?v=20260817-singleton"/);

  const ids = [
    "mastersEdition",
    "qualifiersStatus",
    "defendingChampionMount",
    "qualifiersTableWrap",
    "qualifiersTableBody",
    "qualifiersPanel",
    "bracketPanel",
    "qualifierTournamentBracketGrid",
    "mastersBracketGrid",
  ];
  const elements = new Map(ids.map(id => [id, element()]));
  const document = {
    getElementById:id => elements.get(id) || null,
    querySelectorAll:() => [],
  };
  const window = {
    addEventListener:() => {},
    history:{ pushState:() => {}, replaceState:() => {} },
    location:{
      hash:"",
      href:"https://nssgolf.com/masters?view=bracket",
      pathname:"/masters",
      search:"?view=bracket&year=2027",
    },
  };
  const readTournamentEdition = async (competition, edition) => {
    assert.equal(competition, "masters");
    assert.equal(edition, "2027");
    return {
      stages: [{ id: 1, stage_key: "bracket" }],
      entrants: [
        { id: 10, display_name: "Hunter", discord_user_id: "77777", details: { qualification: "Ranked" } },
        { id: 11, display_name: "Jonas", discord_user_id: "88888", details: {} },
      ],
      matches: [{ id: 12, stage_id: 1, match_number: 1, round_code: "R16", score_a: 1, score_b: 0 }],
      match_games: [],
      bracket_state: [{ match_id: 12, a_entrant_id: 10, b_entrant_id: 11, winner_entrant_id: 10 }],
    };
  };
  const warnings = [];
  const testConsole = {
    error:() => {},
    warn:(...args) => warnings.push(args),
  };
  const createBrowserSupabaseClient = () => ({
    from:() => ({
      select(){ return this; },
      async in(){ return { data:null, error:new Error("member lookup unavailable") }; },
    }),
  });
  const runnableSource = source.replace(/^\s*import[^;]+;/gm, "");
  const run = new Function("document", "window", "readTournamentEdition", "console", "createBrowserSupabaseClient", "mastersPageResults", "tournamentEditionFromSearch", runnableSource);

  run(document, window, readTournamentEdition, testConsole, createBrowserSupabaseClient, mastersPageResults, tournamentEditionFromSearch);
  for(let attempt = 0; attempt < 10 && !elements.get("mastersBracketGrid").innerHTML.includes("Hunter"); attempt += 1){
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  assert.match(elements.get("mastersBracketGrid").innerHTML, /Hunter/);
  assert.equal(elements.get("bracketPanel").hidden, false);
  assert.equal(warnings.length, 1);
});
