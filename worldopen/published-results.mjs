import { publishedBracket } from "../published-bracket.mjs";

export const WORLD_OPEN_ROUNDS = [
  { key:"r1", code:"R1", title:"FIRST ROUND", fieldSize:64, matchSize:32 },
  { key:"r2", code:"R2", title:"SECOND ROUND", fieldSize:32, matchSize:16, pointsKey:"secondRound" },
  { key:"r3", code:"R32", title:"ROUND OF 32", fieldSize:16, byesSize:16, matchSize:16, pointsKey:"roundOf32" },
  { key:"r4", code:"R16", title:"ROUND OF 16", fieldSize:16, matchSize:8, pointsKey:"roundOf16" },
  { key:"r5", code:"QF", title:"QUARTERFINALS", fieldSize:8, matchSize:4, pointsKey:"quarterfinalist" },
  { key:"r6", code:"SF", title:"SEMI-FINALS", fieldSize:4, matchSize:2, pointsKey:"semifinalist" },
  { key:"r7", code:"F", title:"FINALS", fieldSize:2, matchSize:1, pointsKey:"runnerUp" },
];

export function worldOpenResults(data) {
  const stage = data?.stages.find(s => s.stage_key === "bracket");
  const entrants = new Map((data?.entrants ?? []).map(row => [row.id, row]));
  const entries = (data?.stage_entries ?? []).filter(row => row.stage_id === stage?.id);
  const nameOf = entry => entry.display_name || entrants.get(entry.entrant_id)?.display_name || "";
  const initial = entries.filter(row => row.slot != null).sort((a,b) => a.slot - b.slot).map(nameOf);
  const seeded = entries.filter(row => row.details?.enters_at === "R32")
    .sort((a,b) => a.details.field_order - b.details.field_order).map(nameOf);
  const bracket = publishedBracket(data, { byeLabel:"bye" });
  let advanced = [];
  const rounds = WORLD_OPEN_ROUNDS.map(round => {
    const matches = bracket.filter(match => match.round === round.code);
    const winners = matches.map(match => match.winner);
    const field = round.code === "R1" ? initial : round.code === "R32" ? seeded : advanced;
    const byes = round.code === "R32" ? advanced : [];
    advanced = winners;
    return {
      round, field, byes, champion: round.code === "F" ? winners[0] || "" : "",
      allowMatchups: ["R1", "R2"].includes(round.code) ? stage?.rules.draw_released?.[round.code] === true : true,
      matchups: matches.map(({ top, bottom }) => ({ p1:top.name, s1:top.score, p2:bottom.name, s2:bottom.score })),
    };
  });
  return { rounds, entrants:[...entrants.values()] };
}

export async function readWorldOpen(year = "2026") {
  const { readTournamentEdition } = await import("../tournament-results.mjs");
  const data = await readTournamentEdition("worldopen", year);
  if (!data) throw new Error("World Open results have not been published.");
  return worldOpenResults(data);
}
