const normalizeText = value => String(value ?? "").trim();

function splitCsvLine(value){
  const text = normalizeText(value);
  if(!text) return [];
  const cells = [];
  let current = "";
  let inQuotes = false;
  for(let index = 0; index < text.length; index += 1){
    const char = text[index];
    const nextChar = text[index + 1];
    if(char === "\"" && inQuotes && nextChar === "\""){
      current += "\"";
      index += 1;
    }else if(char === "\""){
      inQuotes = !inQuotes;
    }else if(char === "," && !inQuotes){
      cells.push(current);
      current = "";
    }else{
      current += char;
    }
  }
  cells.push(current);
  return cells.map(normalizeText).filter(Boolean);
}

function splitQualifications(value){
  return normalizeText(value)
    .split(/\r?\n|;/)
    .flatMap(splitCsvLine)
    .filter(Boolean);
}

function normalizeBracketRound(value){
  const text = normalizeText(value);
  const normalized = text.toLowerCase().replace(/[\s_-]+/g, "");
  if(["r16", "roundof16", "16"].includes(normalized)) return "R16";
  if(["r8", "roundof8", "quarterfinal", "quarterfinals", "qf", "8"].includes(normalized)) return "R8";
  if(["r4", "roundof4", "semifinal", "semifinals", "sf", "4"].includes(normalized)) return "R4";
  if(["f", "final", "finals", "championship"].includes(normalized)) return "Final";
  return text;
}


export function mastersPageResults(data) {
  const entrants = new Map((data?.entrants ?? []).map(row => [row.id, row]));
  const qualifiers = [...entrants.values()].filter(player => player.details.qualification && player.discord_user_id)
    .sort((a, b) => (a.details.qualification_order ?? a.sort_order) - (b.details.qualification_order ?? b.sort_order))
    .map(player => ({
      discordId: player.discord_user_id, name: player.details.qualification_list_name || player.display_name,
      qualifications: splitQualifications(player.details.qualification),
    }));
  const qualifierBracketParticipants = [...entrants.values()].filter(row => row.discord_user_id)
    .map(row => ({ name: row.display_name, discordId: row.discord_user_id }));
  const stages = new Map((data?.stages ?? []).map(row => [row.id, row.stage_key]));
  const resolved = new Map((data?.bracket_state ?? []).map(row => [row.match_id, row]));
  const gamesByMatch = new Map();
  for (const game of data?.match_games ?? []) {
    if (!gamesByMatch.has(game.match_id)) gamesByMatch.set(game.match_id, []);
    gamesByMatch.get(game.match_id).push(game);
  }
  const qualifierBracketMatches = [], bracketMatches = [];
  for (const match of data?.matches ?? []) {
    const state = resolved.get(match.id);
    const games = gamesByMatch.get(match.id) ?? [];
    const side = key => {
      const player = entrants.get(state?.[key + "_entrant_id"]);
      const score = row => normalizeText(row?.["score_" + key + "_text"] ?? row?.["score_" + key]);
      return {
        seed: null, name: player?.display_name || (state?.[key + "_is_bye"] ? "BYE" : ""),
        discordId: player?.discord_user_id || "", score: score(match),
        gameScores: games.filter(row => row.kind === "round").map(score).filter(Boolean),
        suddenDeath: score(games.find(row => row.kind === "sudden_death")),
      };
    };
    const game = {
      id: String(match.match_number), round: normalizeBracketRound(match.round_code),
      top: side("a"), bottom: side("b"), winner: entrants.get(state?.winner_entrant_id)?.display_name || "",
    };
    if (stages.get(match.stage_id) === "qualifiers") qualifierBracketMatches.push(game);
    if (stages.get(match.stage_id) === "bracket") bracketMatches.push(game);
  }
  return { qualifiers, qualifierBracketParticipants, qualifierBracketMatches, bracketMatches };
}
