// Shape a published edition for the Super League and Championship page renderers.
export function superLeagueSeasonView(data) {
  const stageIds = new Map(data.stages.map(stage => [stage.stage_key, stage.id]));
  const entrants = new Map(data.entrants.map(entrant => [entrant.id, entrant]));
  const entries = new Map(data.stage_entries.filter(entry => entry.entrant_id != null)
    .map(entry => [entry.stage_id + "/" + entry.entrant_id, entry]));
  const entryFor = (stage, id) => entries.get(stage + "/" + id);
  const nameFor = (stage, id) => entryFor(stage, id)?.display_name ?? entrants.get(id)?.display_name ?? "";
  const matchesFor = key => data.matches.filter(match => match.stage_id === stageIds.get(key))
    .sort((a, b) => a.sort_order - b.sort_order);
  const standings = (stage, division) => data.round_robin_standings
    .filter(row => row.stage_id === stageIds.get(stage) && (!division || row.group_key === division))
    .sort((a, b) => a.slot - b.slot)
    .map(row => [nameFor(row.stage_id, row.entrant_id), row.match_wins, row.match_losses,
      row.games_won, row.games_lost, row.diff, row.withdrawn]);

  const games = new Map();
  for (const game of data.match_games) {
    if (!games.has(game.match_id)) games.set(game.match_id, []);
    games.get(game.match_id)[game.game_number - 1] = game;
  }
  const results = new Map(data.match_game_results.map(result => [result.match_id, result]));
  const score = (row, side) => row?.["score_" + side + "_text"] ?? row?.["score_" + side] ?? "";
  const states = new Map(data.bracket_state.map(state => [state.match_id, state]));
  const matchesById = new Map(data.matches.map(match => [match.id, match]));
  // A side fed by an earlier match (the Super League final and 3rd place) takes its seed
  // from the side of that match the player advanced from.
  function fedSeed(match, side) {
    const feeder = matchesById.get(match[side + "_from_match_id"]);
    const winner = states.get(feeder?.id)?.winner_side;
    if (!feeder || !winner) return "";
    const from = match[side + "_from_outcome"] === "loser" ? (winner === "a" ? "b" : "a") : winner;
    return feeder.details?.[from + "_seed"] ?? "";
  }
  function matchup(match) {
    const result = results.get(match.id);
    const rounds = games.get(match.id) ?? [];
    const sideCells = (side, other) => {
      const id = match[side + "_entrant_id"] ?? states.get(match.id)?.[side + "_entrant_id"] ?? null;
      const seed = match[side + "_from_match_id"] && id ? fedSeed(match, side) : "";
      return [match.details?.[side + "_seed"] ?? (seed || entryFor(match.stage_id, id)?.slot) ?? "",
        nameFor(match.stage_id, id) || match.details?.[side + "_label"] || "",
        ...[0, 1, 2].map(index => score(rounds[index], side)),
        result?.["games_won_" + side] ?? "", result?.["games_won_" + other] ?? "",
        result?.["diff_" + side] ?? "", result?.["result_" + side] ?? ""];
    };
    return [match.week ?? "", match.group_key ?? "", ...sideCells("a", "b"), ...sideCells("b", "a"), !!result?.is_void];
  }

  const playoffMatches = matchesFor("playoffs");
  // The archived playoff format reserves two semifinals, a final, third place,
  // and two promotion matches. Some editions have unfilled middle slots.
  const playoffs = playoffMatches.length ? Array.from({ length: 6 }, () => []) : [];
  const firstPlayoffRow = Number(data.edition.edition_key) >= 7 ? 138 : 87;
  for (const match of playoffMatches) {
    const slot = match.sort_order - firstPlayoffRow;
    // The final and 3rd place fed by the semi-finals hold slots 2 and 3 wherever they sit.
    const fed = match.a_from_match_id ? (match.a_from_outcome === "loser" ? 3 : 2) : null;
    const index = fed ?? (slot >= 0 && slot < 6 ? slot : match.match_number - 1);
    if (index >= 0) playoffs[index] = matchup(match);
  }

  const label = state => state?.display_number == null ? "BYE" :
    (state.stage_id === stageIds.get("qualifier-losers") ? "L" : "") + state.display_number;
  function bracketMatch(match) {
    const state = states.get(match.id);
    function sideCells(side) {
      const entrantId = state?.[side + "_entrant_id"];
      const pending = states.get(state?.[side + "_pending_match_id"]);
      const seed = entryFor(match.stage_id, entrantId)?.seed ?? entrants.get(entrantId)?.seed ?? "";
      let name = nameFor(match.stage_id, entrantId);
      if (state?.[side + "_is_bye"]) name = "BYE";
      else if (pending) name = (state[side + "_pending_outcome"] === "loser" ? "Loser" : "Winner") + " of " + label(pending);
      return [seed, name, score(match, side)];
    }
    return [label(state), match.round_code, ...sideCells("a"), ...sideCells("b")];
  }
  const winnerBracket = matchesFor("qualifier-winners").map(bracketMatch);
  const loserBracket = matchesFor("qualifier-losers").map(bracketMatch);
  const calculatedSeeds = data.entrant_seed_points.filter(row => row.calculated_seed != null);
  const seeds = calculatedSeeds.length
    ? calculatedSeeds.map(row => [row.calculated_seed, entrants.get(row.entrant_id)?.display_name])
    : data.entrants.filter(row => row.has_qualifier_signup && row.seed != null).map(row => [row.seed, row.display_name]);
  seeds.sort((a, b) => a[0] - b[0]);
  const placementsById = new Map(data.stage_placements.map(row => [row.stage_entry_id, row]));
  const placements = data.stage_entries.filter(entry => entry.stage_id === stageIds.get("divisions"))
    .sort((a, b) => a.slot - b.slot)
    .map(entry => {
      const row = placementsById.get(entry.id);
      const stage = states.get(entry.from_match_id)?.stage_id ?? entry.stage_id;
      const name = row?.is_bye ? "BYE" : nameFor(stage, row?.entrant_id ?? entry.entrant_id);
      return [entry.group_key, name, entry.details?.qualification ?? ""];
    });
  const identities = data.entrants.filter(row => row.discord_user_id).map(row => [row.discord_user_id, row.display_name]);
  for (const entry of data.stage_entries) {
    const entrant = entrants.get(entry.entrant_id);
    if (entrant?.discord_user_id && entry.display_name && entry.display_name !== entrant.display_name) {
      identities.push([entrant.discord_user_id, entry.display_name]);
    }
  }
  // Every name a player appears under, so pages can tell players from placeholders such as "Winner of 3".
  const playerNames = [...new Set([...data.entrants.map(row => row.display_name),
    ...data.stage_entries.filter(entry => entry.entrant_id != null).map(entry => entry.display_name)].filter(Boolean))];
  return {
    divisions: ["1", "2", "3"].map(division => standings("regular", division)),
    schedule: matchesFor("regular").filter(match => match.round_code !== "tiebreak").map(matchup),
    playoffs, identities, playerNames, seeds, placements, winnerBracket, loserBracket,
    winnerThirdPlace: winnerBracket.filter(row => /^3rd place$/i.test(row[1])),
    loserPlacement: loserBracket.filter(row => /^(?:L 3rd place|LL1)$/i.test(row[1])),
    promotionStandings: standings("promotions"),
    promotionSchedule: matchesFor("promotions").map(matchup),
  };
}

export async function readSuperLeagueSeason(seasonNumber) {
  const { readTournamentEdition } = await import("../tournament-results.mjs");
  const edition = await readTournamentEdition("superleague", String(seasonNumber));
  if (!edition) throw new Error("No published results for Season " + seasonNumber + ".");
  return superLeagueSeasonView(edition);
}
