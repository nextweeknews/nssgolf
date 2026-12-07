"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");
const {
  DEFAULT_BASE_RATING,
  DEFAULT_PL_MAX_ITERATIONS,
  DEFAULT_PL_PRIOR_STRENGTH,
  DEFAULT_PL_RATING_SCALE,
  DEFAULT_PL_TOLERANCE,
  replayPlackettLuceGpi,
} = require("./internal-ranked-core");
const {
  PUBLIC_EDITION_STATUSES,
  loadBracketState,
  loadEdition,
  loadEntrants,
  loadMatchGameResults,
  loadMatches,
  loadStageEntries,
  loadStages,
  selectAll,
  stageNameLookup,
} = require("./results-database");

const CALCULATION_VERSION = "tournament-flat-pl-gpi-v3";
const defaultSupabaseUrl = "https://kwaprkwemtxizorpnrzq.supabase.co";
const syntheticStartMs = Date.UTC(2026, 0, 1, 0, 0, 0);
const tournamentMatchWeightMultiplier = 2;
const defaultTournamentPlShrinkageMatches = 20;
const replayableEventStatuses = new Set(["active", "historical"]);

const eventOrder = [
  { key: "super_league_s5", name: "Super League Season 5", status: "historical" },
  { key: "world_open_2026", name: "World Open", status: "historical" },
  { key: "lightning_cup_2026", name: "Lightning Cup", status: "historical" },
  { key: "super_league_s6", name: "Super League Season 6", status: "active" },
  { key: "world_championship_2026", name: "World Championship", status: "active" },
];

function isReplayableTournamentEvent(event) {
  return replayableEventStatuses.has(String(event?.status || "").toLowerCase()) &&
    !/qualifiers?/i.test(`${event?.key || ""} ${event?.name || ""} ${event?.phase || ""}`);
}

function isQualifierTournamentMatch(row) {
  return /qualifiers?/i.test(
    `${row?.event_key || ""} ${row?.event_name || ""} ${row?.round_label || ""}`
  );
}

function replayableEvents() {
  return eventOrder.filter(isReplayableTournamentEvent);
}

// Where each event's matches live in the results database. A Super League
// event key `super_league_s<N>` reads edition N, so a new season only needs
// its eventOrder entry. Qualifier stages are never read.
const resultsEventSources = {
  world_open_2026: { competitionKey: "worldopen", editionKey: "2026", format: "world_open", stageKeys: ["bracket"] },
  // The sheet feed took the Lightning Cup winner from its Winner column, which
  // names a winner for a forfeit (`F` / `W`) too, so a forfeit counts here. The
  // other feeds decided a match from two numeric scores and never counted one.
  lightning_cup_2026: {
    competitionKey: "lightningcup",
    editionKey: "2026",
    format: "lightning_cup",
    stageKeys: ["bracket"],
    countForfeits: true,
  },
  world_championship_2026: {
    competitionKey: "championship",
    editionKey: "2026",
    format: "championship",
    stageKeys: ["bracket"],
  },
};

function resultsSourceForEvent(event) {
  if (resultsEventSources[event?.key]) return resultsEventSources[event.key];
  const superLeague = /^super_league_s(\d+)$/.exec(String(event?.key || ""));
  if (superLeague) {
    return {
      competitionKey: "superleague",
      editionKey: superLeague[1],
      format: "super_league",
      stageKeys: ["regular", "playoffs"],
      optionalStageKeys: ["playoffs"],
    };
  }
  return null;
}

// World Open round codes in the database, with the ids and labels the sheet
// feed used. The first two rounds count only once their draw is released.
const worldOpenRounds = [
  { code: "R1", key: "r1", label: "First Round", drawFlag: true },
  { code: "R2", key: "r2", label: "Second Round", drawFlag: true },
  { code: "R32", key: "r3", label: "Round of 32" },
  { code: "R16", key: "r4", label: "Round of 16" },
  { code: "QF", key: "r5", label: "Quarterfinals" },
  { code: "SF", key: "r6", label: "Semi-Finals" },
  { code: "F", key: "r7", label: "Finals" },
];

// Super League playoff rows have no round name in the database. Their place
// under the season's matches (the sheet row kept as sort_order) names them,
// as on the public Super League page.
const superLeaguePlayoffLabels = [
  "Division 1 Semi-Final",
  "Division 1 Semi-Final",
  "Division 1 Championship",
  "Division 1 3rd Place",
  "Division 1/2 Playoff",
  "Division 2/3 Playoff",
];

const lightningRoundOrder = ["R64", "R32", "R16", "R8", "R4", "Final"];
const worldChampionshipRoundOrder = [...lightningRoundOrder, "3rd"];

function usage() {
  console.log(`
Usage:
  node bot/tournament-gpi.js fetch [options]
  node bot/tournament-gpi.js replay [options]
  node bot/tournament-gpi.js sync [options]

Commands:
  fetch   Read decided 1v1 matches from the Supabase results tables and
          upsert them into internal_tournament_matches.
  replay  Recalculate tournament GPI using flat-weighted Plackett-Luce.
  sync    Run fetch, then replay.

Options:
  --dry-run                Read and calculate only: write nothing. With sync,
                           the replay uses the matches just read.
  --fail-on-unresolved     Fail if any matchup cannot be mapped to Discord IDs.
  --base-rating <number>   PL base rating. Default: ${DEFAULT_BASE_RATING}
  --rating-scale <number>  PL log-skill to rating scale. Default: ${DEFAULT_PL_RATING_SCALE.toFixed(6)}
  --pl-prior <number>      PL population-average prior strength. Default: ${DEFAULT_PL_PRIOR_STRENGTH}
  --pl-shrinkage-matches <number>
                           Weighted match count for rating shrinkage. Default: ${defaultTournamentPlShrinkageMatches}
  --pl-iterations <number> Max PL fit iterations. Default: ${DEFAULT_PL_MAX_ITERATIONS}
  --pl-tolerance <number>  PL convergence tolerance. Default: ${DEFAULT_PL_TOLERANCE}

Environment:
  NSSGOLF_SUPABASE_URL or SUPABASE_URL
  NSSGOLF_SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SERVICE_ROLE_KEY
`);
}

function getArg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  if (index === -1 || index === process.argv.length - 1) return fallback;
  return process.argv[index + 1];
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function getNumberArg(name, fallback) {
  const rawValue = getArg(name, "");
  if (!rawValue) return fallback;
  const value = Number(rawValue);
  return Number.isFinite(value) ? value : fallback;
}

function decodeJwtPayload(tokenValue) {
  const parts = tokenValue.split(".");
  if (parts.length !== 3) return null;
  try {
    const normalizedPayload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const paddedPayload = normalizedPayload.padEnd(
      normalizedPayload.length + ((4 - (normalizedPayload.length % 4)) % 4),
      "="
    );
    return JSON.parse(Buffer.from(paddedPayload, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function assertSupabaseElevatedKey(keyValue) {
  const trimmedKey = String(keyValue || "").trim();
  if (trimmedKey.startsWith("sb_publishable_")) {
    throw new Error("NSSGOLF_SUPABASE_SERVICE_ROLE_KEY is a publishable key. Use a service-role key.");
  }
  if (trimmedKey.startsWith("sb_secret_")) return;
  const jwtPayload = decodeJwtPayload(trimmedKey);
  if (!jwtPayload || jwtPayload.role !== "service_role") {
    throw new Error("NSSGOLF_SUPABASE_SERVICE_ROLE_KEY must be a Supabase service_role key.");
  }
}

function createSupabaseServiceClient() {
  const supabaseUrl =
    process.env.NSSGOLF_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    defaultSupabaseUrl;
  const supabaseServiceRoleKey =
    process.env.NSSGOLF_SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error("Missing NSSGOLF_SUPABASE_URL or NSSGOLF_SUPABASE_SERVICE_ROLE_KEY.");
  }

  assertSupabaseElevatedKey(supabaseServiceRoleKey);
  return createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function normalizeName(value) {
  return String(value || "").trim();
}

function normalizeAliasKey(value) {
  return normalizeName(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function normalizeDiscordId(value) {
  const raw = normalizeName(value);
  const mentionMatch = raw.match(/^<@!?(\d+)>$/);
  const clean = mentionMatch ? mentionMatch[1] : raw;
  return /^[0-9]{15,25}$/.test(clean) ? clean : "";
}

function hashText(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function chunkRows(rows, size = 500) {
  const chunks = [];
  for (let index = 0; index < rows.length; index += size) {
    chunks.push(rows.slice(index, index + size));
  }
  return chunks;
}

function roundRating(value) {
  return Number(value.toFixed(4));
}

function roundPercentage(value) {
  return Number(value.toFixed(6));
}

function roundMetric(value) {
  return Number(value.toFixed(8));
}

function createEmptyIdentityMap() {
  return {
    exact: new Map(),
    key: new Map(),
    ambiguousKeys: new Set(),
  };
}

function addIdentity(identityMap, name, discordUserId, source) {
  const cleanName = normalizeName(name);
  const cleanDiscordId = normalizeDiscordId(discordUserId);
  if (!cleanName || !cleanDiscordId) return;

  identityMap.exact.set(cleanName, { discordUserId: cleanDiscordId, displayName: cleanName, source });
  const aliasKey = normalizeAliasKey(cleanName);
  const previous = identityMap.key.get(aliasKey);
  if (previous && previous.discordUserId !== cleanDiscordId) {
    identityMap.ambiguousKeys.add(aliasKey);
    return;
  }
  identityMap.key.set(aliasKey, { discordUserId: cleanDiscordId, displayName: cleanName, source });
}

function cloneIdentityMap(identityMap) {
  return {
    exact: new Map(identityMap.exact),
    key: new Map(identityMap.key),
    ambiguousKeys: new Set(identityMap.ambiguousKeys),
  };
}

function resolveIdentity(identityMap, name) {
  const cleanName = normalizeName(name);
  if (!cleanName) return null;
  const exact = identityMap.exact.get(cleanName);
  if (exact) return exact;
  const aliasKey = normalizeAliasKey(cleanName);
  if (!aliasKey || identityMap.ambiguousKeys.has(aliasKey)) return null;
  return identityMap.key.get(aliasKey) || null;
}

async function loadInternalAliasIdentities(supabase, identityMap) {
  const { data, error } = await supabase
    .from("player_league_aliases")
    .select("league_player_name,discord_user_id,active")
    .eq("active", true);

  if (error) {
    console.warn(`Could not load player_league_aliases: ${error.message}`);
    return;
  }

  for (const row of data || []) {
    addIdentity(identityMap, row.league_player_name, row.discord_user_id, "player_league_aliases");
  }
}

// An entrant row that carries its own Discord ID needs no name lookup.
function identityFromDiscordId(discordUserId, name) {
  const cleanDiscordId = normalizeDiscordId(discordUserId);
  if (!cleanDiscordId) return null;
  return { discordUserId: cleanDiscordId, displayName: normalizeName(name), source: "results_entrants" };
}

function rawMatchFromSides({ timestampMs, playerA, playerB, winnerSide }) {
  return {
    timestamp: timestampMs,
    versus: "1v1",
    team_sizes: [1, 1],
    results: [
      {
        place: winnerSide === "a" ? 1 : 2,
        players: [{ player_id: playerA.discordUserId, display_name: playerA.displayName }],
      },
      {
        place: winnerSide === "b" ? 1 : 2,
        players: [{ player_id: playerB.discordUserId, display_name: playerB.displayName }],
      },
    ].sort((left, right) => left.place - right.place),
  };
}

function tournamentMatchHash(match) {
  return hashText(stableJson({
    event_key: match.event_key,
    source_match_id: match.source_match_id,
    player_a: match.player_a_discord_user_id,
    player_b: match.player_b_discord_user_id,
    winner: match.winner_discord_user_id,
    match_order: match.match_order,
  }));
}

function buildTournamentMatch({
  event,
  eventIndex,
  localOrder,
  sourceMatchId,
  roundLabel,
  playerAName,
  playerBName,
  scoreA = "",
  scoreB = "",
  winnerSide,
  identityMap,
  rawSource,
  playerADiscordUserId = "",
  playerBDiscordUserId = "",
}) {
  const playerAIdentity = identityFromDiscordId(playerADiscordUserId, playerAName) ||
    resolveIdentity(identityMap, playerAName);
  const playerBIdentity = identityFromDiscordId(playerBDiscordUserId, playerBName) ||
    resolveIdentity(identityMap, playerBName);
  const missing = [];
  if (!playerAIdentity) missing.push(playerAName);
  if (!playerBIdentity) missing.push(playerBName);
  if (!winnerSide) {
    return {
      row: null,
      warning: {
        event_key: event.key,
        source_match_id: sourceMatchId,
        players: [playerAName, playerBName],
        reason: "missing winner",
      },
    };
  }

  if (missing.length) {
    return {
      row: null,
      warning: {
        event_key: event.key,
        source_match_id: sourceMatchId,
        players: [playerAName, playerBName],
        reason: `unresolved player identity: ${missing.join(", ")}`,
      },
    };
  }

  const timestampMs = syntheticStartMs + eventIndex * 1_000_000 + localOrder * 1000;
  const playerA = { discordUserId: playerAIdentity.discordUserId, displayName: playerAName };
  const playerB = { discordUserId: playerBIdentity.discordUserId, displayName: playerBName };
  const winnerDiscordUserId =
    winnerSide === "a" ? playerAIdentity.discordUserId : playerBIdentity.discordUserId;
  const rawMatch = rawMatchFromSides({ timestampMs, playerA, playerB, winnerSide });
  const row = {
    match_hash: "",
    event_key: event.key,
    event_name: event.name,
    event_order: eventIndex + 1,
    match_order: localOrder,
    source_match_id: String(sourceMatchId),
    round_label: roundLabel,
    timestamp_ms: timestampMs,
    played_at: new Date(timestampMs).toISOString(),
    player_a_discord_user_id: playerAIdentity.discordUserId,
    player_a_name: playerAName,
    player_a_score: normalizeName(scoreA),
    player_b_discord_user_id: playerBIdentity.discordUserId,
    player_b_name: playerBName,
    player_b_score: normalizeName(scoreB),
    winner_discord_user_id: winnerDiscordUserId,
    raw_match: rawMatch,
    raw_source: rawSource,
  };
  row.match_hash = tournamentMatchHash(row);
  return {
    row,
    warning: null,
  };
}

function normalizeWorldChampionshipRound(value) {
  const text = normalizeName(value);
  const normalized = text.toLowerCase().replace(/[\s_-]+/g, "");
  if (["r64", "roundof64", "64"].includes(normalized)) return "R64";
  if (["r32", "roundof32", "32"].includes(normalized)) return "R32";
  if (["r16", "roundof16", "16"].includes(normalized)) return "R16";
  if (["r8", "roundof8", "quarterfinal", "quarterfinals", "qf", "8"].includes(normalized)) return "R8";
  if (["r4", "roundof4", "semifinal", "semifinals", "sf", "4"].includes(normalized)) return "R4";
  if (["f", "final", "finals", "championship"].includes(normalized)) return "Final";
  if (["3rd", "third", "thirdplace", "3rdplace", "bronze"].includes(normalized)) return "3rd";
  return text;
}

function compareMatchKeys(left, right) {
  const leftNumber = Number(left.match_key);
  const rightNumber = Number(right.match_key);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber !== rightNumber) {
    return leftNumber - rightNumber;
  }
  return (left.sort_order - right.sort_order) || String(left.match_key).localeCompare(String(right.match_key));
}

function matchScoreText(match, side) {
  const text = match?.[`score_${side}_text`];
  if (text != null && text !== "") return String(text);
  const score = match?.[`score_${side}`];
  return score == null ? "" : String(score);
}

function superLeaguePlayoffIndex(match, seasonNumber) {
  const firstPlayoffRow = seasonNumber >= 7 ? 138 : 87;
  const slot = Number(match.sort_order) - firstPlayoffRow;
  if (Number.isInteger(slot) && slot >= 0 && slot < superLeaguePlayoffLabels.length) return slot;
  return Number.isInteger(match.match_number) && match.match_number > 0 ? match.match_number - 1 : null;
}

// Turns one edition's rows into the event's decided 1v1 matches, in feed
// order. A match counts when results_bracket_state calls it played with a
// winner; a forfeit counts only where the source says so. Pending, void
// (decision 7) and bye matches are left out.
function buildEventMatchCandidates(source, data) {
  const stagesByKey = new Map(data.stages.map((stage) => [stage.stage_key, stage]));
  const stages = source.stageKeys
    .map((stageKey) => stagesByKey.get(stageKey))
    .filter((stage) => stage && !/qualifiers?/i.test(`${stage.stage_key} ${stage.label || ""}`));
  for (const key of source.stageKeys) {
    if (!stages.some((stage) => stage.stage_key === key) && !source.optionalStageKeys?.includes(key)) {
      throw new Error(`Missing required stage ${key} in ${source.competitionKey} ${source.editionKey}.`);
    }
  }
  const stateByMatchId = new Map((data.bracketState || []).map((state) => [Number(state.match_id), state]));
  const gamesByMatchId = new Map((data.gameResults || []).map((row) => [Number(row.match_id), row]));
  const entrantsById = new Map(data.entrants.map((entrant) => [Number(entrant.id), entrant]));
  const nameFor = stageNameLookup(data.entrants, data.stageEntries || []);
  const seasonNumber = Number(data.edition?.edition_key);
  const candidates = [];

  // Both players of a match, once each side is a named player.
  function namedSides(match) {
    const state = stateByMatchId.get(Number(match.id));
    if (!state) return null;
    if (state.a_is_bye || state.b_is_bye || state.a_entrant_id == null || state.b_entrant_id == null) return null;
    const sides = [Number(state.a_entrant_id), Number(state.b_entrant_id)].map((entrantId) => ({
      entrantId,
      name: normalizeName(nameFor(match.stage_id, entrantId)),
      discordUserId: entrantsById.get(entrantId)?.discord_user_id || "",
    }));
    if (sides.some((side) => !side.name || /^(bye|seed\b)/i.test(side.name))) return null;
    return { state, playerA: sides[0], playerB: sides[1] };
  }

  function hasWinner(state) {
    const counted = state.status === "played" || (source.countForfeits === true && state.status === "forfeit");
    return counted && (state.winner_side === "a" || state.winner_side === "b");
  }

  function decidedSides(match) {
    const sides = namedSides(match);
    return sides && hasWinner(sides.state) ? sides : null;
  }

  function push(match, stage, decided, sourceMatchId, roundLabel, scoreA, scoreB) {
    candidates.push({
      sourceMatchId,
      roundLabel,
      playerA: decided.playerA,
      playerB: decided.playerB,
      scoreA,
      scoreB,
      // Empty for a World Open pairing without a result yet.
      winnerSide: hasWinner(decided.state) ? decided.state.winner_side : "",
      rawSource: {
        type: "results_database",
        competition_key: source.competitionKey,
        edition_key: String(data.edition?.edition_key ?? source.editionKey),
        stage_key: stage.stage_key,
        match_key: match.match_key,
        match_id: match.id,
        status: decided.state.status,
        winner_side: decided.state.winner_side,
      },
    });
  }

  for (const stage of stages) {
    const matches = data.matches
      .filter((match) => Number(match.stage_id) === Number(stage.id))
      .sort((left, right) => (left.sort_order - right.sort_order) || (left.id - right.id));

    if (source.format === "super_league") {
      for (const match of matches) {
        if (stage.stage_key === "regular" && (match.week == null || !normalizeName(match.group_key))) continue;
        const decided = decidedSides(match);
        if (!decided) continue;
        const games = gamesByMatchId.get(Number(match.id));
        const scoreA = games?.games_won_a == null ? "" : String(games.games_won_a);
        const scoreB = games?.games_won_b == null ? "" : String(games.games_won_b);
        const order = candidates.length + 1;
        if (stage.stage_key === "regular") {
          push(match, stage, decided, `week-${match.week}-${match.group_key}-${order}`,
            `Week ${match.week} ${match.group_key}`, scoreA, scoreB);
        } else {
          const index = superLeaguePlayoffIndex(match, seasonNumber);
          const sourceMatchId = index == null ? `playoff-${match.match_key}` : `playoff-${index + 1}`;
          const roundLabel = index == null ? `Playoff ${match.match_key}` :
            superLeaguePlayoffLabels[index] || `Playoff ${index + 1}`;
          push(match, stage, decided, sourceMatchId, roundLabel, scoreA, scoreB);
        }
      }
    } else if (source.format === "world_open") {
      const positions = new Map();
      for (const match of matches) {
        const round = worldOpenRounds.find((candidate) => candidate.code === match.round_code);
        if (!round) continue;
        const position = (positions.get(round.code) || 0) + 1;
        positions.set(round.code, position);
        if (round.drawFlag && stage.rules?.draw_released?.[round.code] !== true) continue;
        // As in the sheet feed, a pairing of two named players takes its place
        // in the order before it has a result, and is reported until it does.
        const decided = namedSides(match);
        if (!decided) continue;
        const keyedPosition = Number(/-(\d+)$/.exec(String(match.match_key))?.[1]);
        const index = Number.isInteger(keyedPosition) && keyedPosition > 0 ? keyedPosition : position;
        push(match, stage, decided, `${round.key}-${index}`, round.label,
          matchScoreText(match, "a"), matchScoreText(match, "b"));
      }
    } else if (source.format === "lightning_cup" || source.format === "championship") {
      const roundOrder = source.format === "lightning_cup" ? lightningRoundOrder : worldChampionshipRoundOrder;
      const roundOf = (match) => source.format === "lightning_cup"
        ? normalizeName(match.round_code)
        : normalizeWorldChampionshipRound(match.round_code);
      const ordered = matches
        .filter((match) => roundOrder.includes(roundOf(match)))
        .sort((left, right) => (roundOrder.indexOf(roundOf(left)) - roundOrder.indexOf(roundOf(right))) ||
          compareMatchKeys(left, right));
      for (const match of ordered) {
        const decided = decidedSides(match);
        if (!decided) continue;
        push(match, stage, decided, String(match.match_key), roundOf(match),
          matchScoreText(match, "a"), matchScoreText(match, "b"));
      }
    } else {
      throw new Error(`Unknown results format ${source.format}.`);
    }
  }

  return candidates;
}

function buildEventMatches(event, eventIndex, candidates, identityMap) {
  const matches = [];
  const warnings = [];
  candidates.forEach((candidate, index) => {
    const { row, warning } = buildTournamentMatch({
      event,
      eventIndex,
      localOrder: index + 1,
      sourceMatchId: candidate.sourceMatchId,
      roundLabel: candidate.roundLabel,
      playerAName: candidate.playerA.name,
      playerBName: candidate.playerB.name,
      playerADiscordUserId: candidate.playerA.discordUserId,
      playerBDiscordUserId: candidate.playerB.discordUserId,
      scoreA: candidate.scoreA,
      scoreB: candidate.scoreB,
      winnerSide: candidate.winnerSide,
      identityMap,
      rawSource: candidate.rawSource,
    });
    if (row) matches.push(row);
    if (warning) warnings.push(warning);
  });
  return { matches, warnings };
}

// Names linked to a Discord ID in a published edition resolve an entrant
// that has no ID of its own in this edition, as the workbook-wide `Discord
// IDs` tabs did. player_league_aliases stay underneath.
async function loadCompetitionIdentityMap(supabase, competitionKey, baseIdentityMap) {
  const editions = await selectAll(supabase, "results_editions", "id,edition_key", {
    competition_key: competitionKey,
    status: PUBLIC_EDITION_STATUSES,
  });
  const identityMap = cloneIdentityMap(baseIdentityMap);
  if (!editions.length) return identityMap;
  const entrants = await loadEntrants(supabase, editions.map((edition) => edition.id));
  for (const entrant of entrants) {
    addIdentity(identityMap, entrant.display_name, entrant.discord_user_id, "results_entrants");
  }
  return identityMap;
}

async function loadEventResults(supabase, source) {
  const edition = await loadEdition(supabase, source.competitionKey, source.editionKey);
  const stages = await loadStages(supabase, edition.id);
  const readStageIds = stages
    .filter((stage) => source.stageKeys.includes(stage.stage_key))
    .map((stage) => stage.id);
  const [entrants, stageEntries, matches, bracketState, gameResults] = await Promise.all([
    loadEntrants(supabase, [edition.id]),
    loadStageEntries(supabase, readStageIds),
    loadMatches(supabase, edition.id),
    loadBracketState(supabase, edition.id),
    source.format === "super_league"
      ? loadMatchGameResults(supabase, { edition_id: edition.id })
      : Promise.resolve([]),
  ]);
  return { edition, stages, entrants, stageEntries, matches, bracketState, gameResults };
}

async function collectTournamentMatches(supabase, events = replayableEvents()) {
  const internalIdentityMap = createEmptyIdentityMap();
  await loadInternalAliasIdentities(supabase, internalIdentityMap);

  const missingSources = events.filter((event) => !resultsSourceForEvent(event));
  if (missingSources.length) {
    throw new Error(
      `No results database source for ${missingSources.map((event) => event.key).join(", ")}. Add it to resultsEventSources.`
    );
  }

  const identityMaps = new Map();
  const results = [];
  for (const event of events) {
    const eventIndex = eventOrder.indexOf(event);
    const source = resultsSourceForEvent(event);
    console.log(`Reading ${event.name} from results ${source.competitionKey} ${source.editionKey}`);
    if (!identityMaps.has(source.competitionKey)) {
      identityMaps.set(
        source.competitionKey,
        await loadCompetitionIdentityMap(supabase, source.competitionKey, internalIdentityMap)
      );
    }
    const data = await loadEventResults(supabase, source);
    const candidates = buildEventMatchCandidates(source, data);
    results.push(buildEventMatches(event, eventIndex, candidates, identityMaps.get(source.competitionKey)));
  }

  return {
    matches: results.flatMap((result) => result.matches),
    warnings: results.flatMap((result) => result.warnings),
  };
}

async function upsertTournamentMatches(supabase, rows, events = replayableEvents()) {
  for (const event of events) {
    const { error } = await supabase
      .from("internal_tournament_matches")
      .delete()
      .eq("event_key", event.key);
    if (error) throw new Error(`${event.name}: stale match delete failed: ${error.message}`);
  }

  for (const chunk of chunkRows(rows, 250)) {
    const { error } = await supabase
      .from("internal_tournament_matches")
      .upsert(chunk, { onConflict: "match_hash" });
    if (error) throw new Error(`Tournament match upsert failed: ${error.message}`);
  }
}

async function fetchAndUpsert(options, supabase = createSupabaseServiceClient()) {
  const events = options.events || replayableEvents();
  const { matches, warnings } = await collectTournamentMatches(supabase, events);

  for (const warning of warnings) {
    console.warn(`${warning.event_key} ${warning.source_match_id}: ${warning.reason}`);
  }
  if (warnings.length && options.failOnUnresolved) {
    throw new Error(
      `Tournament fetch found ${warnings.length} unresolved or incomplete matchups. Add aliases/Discord IDs or rerun without --fail-on-unresolved to skip them.`
    );
  }

  if (options.dryRun) {
    const counts = new Map();
    for (const row of matches) counts.set(row.event_key, (counts.get(row.event_key) || 0) + 1);
    for (const event of events) {
      console.log(`${event.key}: ${counts.get(event.key) || 0} matches`);
    }
    console.log(`Tournament fetch dry run: ${matches.length} valid 1v1 matches; warnings ${warnings.length}. Nothing was written.`);
    return matches;
  }

  await upsertTournamentMatches(supabase, matches, events);
  console.log(`Tournament fetch complete: upserted ${matches.length} valid 1v1 matches; warnings ${warnings.length}.`);
  return matches;
}

async function loadStoredTournamentMatches(supabase) {
  const rows = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from("internal_tournament_matches")
      .select("match_hash,event_key,event_name,event_order,match_order,round_label,timestamp_ms,played_at,raw_match")
      .order("event_order", { ascending: true })
      .order("match_order", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Stored tournament match lookup failed: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return toReplayMatches(rows);
}

function toReplayMatches(rows) {
  return rows.filter((row) => !isQualifierTournamentMatch(row)).map((row) => ({
    match_hash: row.match_hash,
    season: row.event_order,
    timestamp_ms: row.timestamp_ms,
    played_at: row.played_at,
    raw_match: row.raw_match,
    event_key: row.event_key,
    event_name: row.event_name,
  }));
}

async function insertRows(supabase, tableName, rows, context) {
  for (const chunk of chunkRows(rows, 500)) {
    const { error } = await supabase.from(tableName).insert(chunk);
    if (error) throw new Error(`${context}: ${error.message}`);
  }
}

async function replayStoredTournamentMatches(
  options,
  supabase = createSupabaseServiceClient(),
  { matches } = {}
) {
  const storedMatches = matches ? toReplayMatches(matches) : await loadStoredTournamentMatches(supabase);
  if (!storedMatches.length) {
    throw new Error("No stored tournament matches found. Run tournament-gpi fetch first.");
  }

  const replay = replayPlackettLuceGpi(storedMatches, {
    baseRating: options.baseRating,
    ratingScale: options.ratingScale,
    priorStrength: options.plPrior,
    shrinkageMatches: options.plShrinkageMatches,
    maxIterations: options.plIterations,
    tolerance: options.plTolerance,
    recencyMode: "none",
    participantWeightScale: 0,
    maxParticipantWeight: 1,
    matchWeightMultiplier: tournamentMatchWeightMultiplier,
    reliabilityBasis: "weighted_matches",
  });

  const eligibleEvents = replayableEvents();
  if (options.dryRun) {
    console.log(
      `Tournament GPI dry run: ${replay.matchCount} matches, ${replay.finalRatings.length} players, ${replay.iterations} PL iterations, converged=${replay.converged}. Nothing was written.`
    );
    for (const row of replay.finalRatings.slice(0, 10)) {
      console.log(`${row.rank}. ${row.display_name || row.discord_user_id} ${roundRating(row.rating)}`);
    }
    return null;
  }
  const { data: runRow, error: runError } = await supabase
    .from("internal_tournament_gpi_runs")
    .insert({
      calculation_version: CALCULATION_VERSION,
      model: "flat_pl",
      base_rating: options.baseRating,
      rating_scale: options.ratingScale,
      event_start: eligibleEvents[0].key,
      event_end: eligibleEvents[eligibleEvents.length - 1].key,
      match_count: replay.matchCount,
      player_count: replay.finalRatings.length,
      latest_match_at: replay.latestTimestampMs
        ? new Date(replay.latestTimestampMs).toISOString()
        : null,
      config: {
        model: "flat_pl",
        event_order: eligibleEvents,
        rating_formula: "flat-weighted full-history Plackett-Luce tournament rating",
        recency_weighting: { mode: "none", basis: "flat_all_tournament_history" },
        match_weight_multiplier: tournamentMatchWeightMultiplier,
        participant_weighting: {
          mode: "fixed",
          weight_per_match: tournamentMatchWeightMultiplier,
          reason: "solo_1v1_tournament_matches_count_twice_as_much_as_ranked_league_matches",
        },
        prior_strength: options.plPrior,
        shrinkage_matches: options.plShrinkageMatches,
        shrinkage_basis:
          "weighted_tournament_matches_reaches_full_reliability_at_20_so_10_raw_matches_are_fully_reliable_with_2x_weight",
        rating_scale: options.ratingScale,
        convergence: {
          max_iterations: options.plIterations,
          tolerance: options.plTolerance,
          iterations: replay.iterations,
          converged: replay.converged,
          max_change: replay.maxChange,
        },
      },
    })
    .select("id")
    .single();
  if (runError) throw new Error(`Tournament GPI run insert failed: ${runError.message}`);
  const runId = runRow.id;

  const ratingRows = replay.finalRatings.map((row) => ({
    run_id: runId,
    discord_user_id: row.discord_user_id,
    display_name: row.display_name,
    rating: roundRating(row.rating),
    raw_rating: roundRating(row.raw_rating),
    ability: roundMetric(row.ability),
    skill_log: roundMetric(row.skill_log),
    reliability: roundPercentage(row.reliability),
    matches_played: row.matches_played,
    weighted_matches: roundMetric(row.weighted_matches),
    average_match_weight: roundPercentage(row.average_match_weight),
    pairwise_wins: row.pairwise_wins,
    pairwise_losses: row.pairwise_losses,
    pairwise_ties: row.pairwise_ties,
    pairwise_games: row.pairwise_games,
    first_place_finishes: row.first_place_finishes,
    outcome_win_percentage: roundPercentage(row.outcome_win_percentage),
    match_win_percentage: roundPercentage(row.match_win_percentage),
    placement_score_average: roundPercentage(row.placement_score_average),
    weighted_placement_score: roundPercentage(row.weighted_placement_score),
    first_played_at: row.first_played_at,
    last_played_at: row.last_played_at,
    rank: row.rank,
  }));

  await insertRows(
    supabase,
    "internal_tournament_gpi_ratings",
    ratingRows,
    "Final tournament GPI rating insert failed"
  );

  console.log(
    `Tournament GPI replay complete: run ${runId}, ${replay.matchCount} matches, ${ratingRows.length} players, ${replay.iterations} PL iterations, converged=${replay.converged}.`
  );
  console.log("Top 10:");
  for (const row of ratingRows.slice(0, 10)) {
    console.log(`${row.rank}. ${row.display_name || row.discord_user_id} (${row.discord_user_id}) ${row.rating}`);
  }
  return runId;
}

function parseOptions() {
  return {
    dryRun: hasFlag("--dry-run"),
    failOnUnresolved: hasFlag("--fail-on-unresolved"),
    baseRating: getNumberArg("--base-rating", DEFAULT_BASE_RATING),
    ratingScale: getNumberArg("--rating-scale", DEFAULT_PL_RATING_SCALE),
    plPrior: getNumberArg("--pl-prior", DEFAULT_PL_PRIOR_STRENGTH),
    plShrinkageMatches: getNumberArg("--pl-shrinkage-matches", defaultTournamentPlShrinkageMatches),
    plIterations: getNumberArg("--pl-iterations", DEFAULT_PL_MAX_ITERATIONS),
    plTolerance: getNumberArg("--pl-tolerance", DEFAULT_PL_TOLERANCE),
  };
}

async function main() {
  const command = process.argv[2] || "help";
  if (command === "help" || command === "--help" || command === "-h") {
    usage();
    return;
  }

  const options = parseOptions();
  if (command === "fetch") {
    await fetchAndUpsert(options);
  } else if (command === "replay") {
    await replayStoredTournamentMatches(options);
  } else if (command === "sync") {
    const supabase = createSupabaseServiceClient();
    const matches = await fetchAndUpsert(options, supabase);
    await replayStoredTournamentMatches(options, supabase, options.dryRun ? { matches } : {});
  } else {
    usage();
    throw new Error(`Unknown command: ${command}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error?.stack || error?.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  buildEventMatchCandidates,
  collectTournamentMatches,
  defaultTournamentPlShrinkageMatches,
  eventOrder,
  fetchAndUpsert,
  isQualifierTournamentMatch,
  isReplayableTournamentEvent,
  normalizeAliasKey,
  normalizeDiscordId,
  normalizeWorldChampionshipRound,
  replayStoredTournamentMatches,
  resolveIdentity,
  resultsSourceForEvent,
};
