// Project the resolved bracket, including linked winners and losers, onto the
// two sides displayed by the individual tournament pages.
export function publishedBracket(data, { gameKind, gameCount = 0, byeLabel = "BYE" } = {}) {
  const bracket = data?.stages.find(stage => stage.stage_key === "bracket");
  if (!bracket) return [];
  const entrants = new Map(data.entrants.map(entrant => [entrant.id, entrant]));
  const entries = new Map(data.stage_entries.filter(entry => entry.stage_id === bracket.id)
    .map(entry => [entry.entrant_id, entry]));
  const states = new Map(data.bracket_state.map(state => [state.match_id, state]));
  const games = new Map();
  for (const game of data.match_games) {
    if (game.kind !== gameKind) continue;
    if (!games.has(game.match_id)) games.set(game.match_id, []);
    games.get(game.match_id)[game.game_number - 1] = game;
  }
  const score = (row, side) => String(row?.[`score_${side}_text`] ?? row?.[`score_${side}`] ?? "");
  return data.matches.filter(match => match.stage_id === bracket.id).map(match => {
    const state = states.get(match.id);
    const side = key => {
      const id = state[`${key}_entrant_id`];
      const entrant = entrants.get(id);
      const entry = entries.get(id);
      return {
        name: state[`${key}_is_bye`] ? byeLabel : entry?.display_name || entrant?.display_name || "",
        seed: entry?.seed ?? entrant?.seed ?? null,
        discordId: entrant?.discord_user_id ?? "",
        score: score(match, key),
        gameScores: Array.from({ length: gameCount }, (_, i) => score(games.get(match.id)?.[i], key)),
      };
    };
    const top = side("a");
    const bottom = side("b");
    const winner = state.winner_side === "a" ? top.name : state.winner_side === "b" ? bottom.name : "";
    return { id: match.match_number, round: match.round_code, region: Number(match.group_key) || 0,
      top, bottom, winner, winnerSide: state.winner_side, status: state.status };
  });
}
