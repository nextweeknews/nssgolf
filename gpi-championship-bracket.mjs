import { publishedBracket } from "./published-bracket.mjs";

// The GPI prediction page projects the World Championship bracket from the
// published edition: the same resolved bracket the Championship page shows.
export const CHAMPIONSHIP_ROUND_ORDER = ["R64", "R32", "R16", "R8", "R4", "Final"];

export function normalizeChampionshipRound(value){
  const text = String(value ?? "").trim();
  const normalized = text.toLowerCase().replace(/[\s_-]+/g, "");
  if(["r64", "roundof64", "64"].includes(normalized)) return "R64";
  if(["r32", "roundof32", "32"].includes(normalized)) return "R32";
  if(["r16", "roundof16", "16"].includes(normalized)) return "R16";
  if(["r8", "roundof8", "quarterfinal", "quarterfinals", "qf", "8"].includes(normalized)) return "R8";
  if(["r4", "roundof4", "semifinal", "semifinals", "sf", "4"].includes(normalized)) return "R4";
  if(["f", "final", "finals", "championship"].includes(normalized)) return "Final";
  return text;
}

// Each side: seed, name, Discord ID and series score. The winner is the side
// the database decided (scores, forfeit or override); a pending match has none.
// `slotKey` gives the identity key the projection uses for a side.
export function championshipProjectionMatches(data, slotKey){
  return publishedBracket(data, { gameKind: "round" })
    .map(match => {
      const side = ({ seed, name, discordId, score }) => ({ seed: seed ?? null, name, discordId, score });
      const top = side(match.top);
      const bottom = side(match.bottom);
      const winner = match.winnerSide === "a" ? top : match.winnerSide === "b" ? bottom : null;
      return {
        id: Number(match.id),
        round: normalizeChampionshipRound(match.round),
        top,
        bottom,
        winnerKey: winner ? slotKey(winner) : "",
      };
    })
    .filter(match => Number.isFinite(match.id) && CHAMPIONSHIP_ROUND_ORDER.includes(match.round))
    .sort((left, right) => left.id - right.id);
}
