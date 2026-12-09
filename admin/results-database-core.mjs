// Pure logic for the results editor (admin/results-database.js).
// The page reads one edition with results_admin_edition and saves through the
// results_admin_* functions; nothing here touches the network.

// Every competition whose public page reads published_tournament_results.
export const COMPETITIONS = Object.freeze({
  proleague:Object.freeze({ key:"proleague", label:"Shotgun Pro League", editionLabel:"Season" }),
  superleague:Object.freeze({ key:"superleague", label:"Super League", editionLabel:"Season" }),
  worldopen:Object.freeze({ key:"worldopen", label:"World Open", editionLabel:"Year" }),
  lightningcup:Object.freeze({ key:"lightningcup", label:"Lightning Cup", editionLabel:"Year" }),
  noptational:Object.freeze({ key:"noptational", label:"The Noptational", editionLabel:"Year" }),
  championship:Object.freeze({ key:"championship", label:"World Championship", editionLabel:"Year" }),
  masters:Object.freeze({ key:"masters", label:"World Golf Masters", editionLabel:"Year" }),
  worldcup:Object.freeze({ key:"worldcup", label:"World Cup", editionLabel:"Year" }),
});
const DEFAULT_COMPETITION = "proleague";

// Editions are no longer locked; a finished one asks for confirmation instead (settledEditionNotice).
export const EDITION_STATUSES = Object.freeze(["draft", "published"]);
export const STROKE_SAVE_LIMIT = 200;
export const PLAYER_NAME_LIMIT = 64;
const SCORE_TEXT_LIMIT = 16;
const MATCH_SCORE_LIMITS = Object.freeze({ min:-999, max:999 });
const STROKE_SCORE_LIMITS = Object.freeze({ min:-99, max:199 });
const STANDING_LIMITS = Object.freeze({ min:-9999, max:9999 });
const GAME_KINDS = Object.freeze(["round", "set", "sudden_death"]);
const GAME_KIND_PREFIX = Object.freeze({ round:"R", set:"S", sudden_death:"SD" });

function cleanKey(value){
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text) ? text : "";
}

export function parseEditorRoute(search = ""){
  const params = new URLSearchParams(search);
  const requested = params.get("competition")?.trim() ?? "";
  return {
    competition:Object.hasOwn(COMPETITIONS, requested) ? requested : DEFAULT_COMPETITION,
    edition:cleanKey(params.get("edition")),
    stage:cleanKey(params.get("stage")),
    // A World Cup year has a Rosters tab beside its results.
    view:requested === "worldcup" && params.get("view") === "rosters" ? "rosters" : "",
  };
}

export function editorSearch({ competition, edition, stage, view }){
  const params = new URLSearchParams({ competition });
  if(edition) params.set("edition", edition);
  if(stage) params.set("stage", stage);
  if(view) params.set("view", view);
  return `?${params}`;
}

// A whole-number cell: blank is null; "E" is even par; "+2" and "-3" are numbers.
export function parseScoreInput(value, { min = MATCH_SCORE_LIMITS.min, max = MATCH_SCORE_LIMITS.max } = {}){
  const text = String(value ?? "").trim();
  if(text === "") return { ok:true, value:null };
  if(/^e$/i.test(text)) return { ok:true, value:0 };
  if(!/^[+-]?\d{1,4}$/.test(text)) return { ok:false, error:`"${text}" is not a whole number.` };
  const number = Number(text);
  if(number < min || number > max) return { ok:false, error:`${number} is outside ${min} to ${max}.` };
  return { ok:true, value:number };
}

export function parseStrokeScore(value){
  return parseScoreInput(value, STROKE_SCORE_LIMITS);
}

export function formatScore(value){
  return value === null || value === undefined ? "" : String(value);
}

// A match or game score cell as the sheets allowed it: a whole number, or a
// short text such as F, W or - that is kept beside a blank score.
// allowText is false in a stage scored by games, where the numbers decide the result.
export function parseResultCell(value, { allowText = true } = {}){
  const text = String(value ?? "").trim();
  if(text === "") return { ok:true, score:null, text:null };
  if(/^[+-]?\d{1,4}$/.test(text) || (!allowText && /^e$/i.test(text))){
    const parsed = parseScoreInput(text);
    return parsed.ok ? { ok:true, score:parsed.value, text:null } : { ok:false, error:parsed.error };
  }
  if(!allowText) return { ok:false, error:`"${text}" is not a whole number.` };
  if(text.length > SCORE_TEXT_LIMIT || /[\u0000-\u001f\u007f]/.test(text)){
    return { ok:false, error:`"${text}" is longer than ${SCORE_TEXT_LIMIT} characters.` };
  }
  return { ok:true, score:null, text };
}

// What a stored score shows in its cell: the typed text when there is one.
export function resultCellText(score, text){
  return text ?? formatScore(score);
}

function canonicalCell(value, options){
  const parsed = parseResultCell(value, options);
  return parsed.ok ? resultCellText(parsed.score, parsed.text) : null;
}

// The database refuses a stale save with PostgREST's custom code PT409 (HTTP 409).
export function isConflictError(error){
  return error?.code === "PT409";
}

export function rpcErrorMessage(error, fallback = "The save did not complete."){
  if(!error) return fallback;
  if(isConflictError(error)) return "Someone changed this since you loaded it. The latest values are shown; enter your change again.";
  if(error.code === "42501") return "Admin access is required.";
  return error.message || fallback;
}

function byId(rows){
  return new Map((rows ?? []).map((row) => [row.id, row]));
}

function orderedStages(payload){
  return (payload?.stages ?? []).slice().sort((left, right) => left.sort_order - right.sort_order || left.id - right.id);
}

// Stages that hold results. A field stage (Super League divisions) lists who
// plays where and has nothing to score.
export function editableStages(payload){
  return orderedStages(payload).filter((stage) => stage.format !== "field");
}

export function stageScreen(stage){
  if(!stage) return "";
  return stage.format === "stroke" ? "rounds" : "matches";
}

function entrantName(entrants, entrantId){
  return entrants.get(entrantId)?.display_name ?? "";
}

const LIGHTNING_CUP_REGIONS = Object.freeze({ 1:"Wii Plaza", 2:"Wedge Island", 3:"Spocco Square", 4:"Wuhu Island" });
const ROUND_GROUP_LABELS = Object.freeze({ sf:"Semifinal", f:"Final" });

// The heading of a division, group, region, week or level key.
function groupLabel(key, competition = ""){
  if(!key) return "";
  if(ROUND_GROUP_LABELS[key]) return ROUND_GROUP_LABELS[key];
  const number = /^(?:division-)?(\d+)$/.exec(key);
  if(number){
    if(competition === "lightningcup") return LIGHTNING_CUP_REGIONS[number[1]] ?? `Region ${number[1]}`;
    return competition === "superleague" || key.startsWith("division-") ? `Division ${number[1]}` : `Group ${number[1]}`;
  }
  const week = /^w(\d+)$/.exec(key);
  if(week) return `Week ${week[1]}`;
  if(/^[a-z]$/i.test(key)) return `Group ${key.toUpperCase()}`;
  return key.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

// ---------------------------------------------------------------------------
// Matches: scored by games (Super League) or by a match score with optional
// games beside it (brackets, World Cup groups)
// ---------------------------------------------------------------------------

// The entrant a match side names, from the match or, in a bracket, from its live state.
function sideEntrantId(match, side, bracket){
  return match[`${side}_entrant_id`] ?? bracket.get(match.id)?.[`${side}_entrant_id`] ?? null;
}

function sideName(match, side, entrants, teams, bracket){
  const state = bracket.get(match.id);
  const entrantId = sideEntrantId(match, side, bracket);
  const teamId = match[`${side}_team_id`] ?? state?.[`${side}_team_id`] ?? null;
  if(entrantId) return entrantName(entrants, entrantId);
  if(teamId) return teams.get(teamId)?.name ?? "";
  if(match[`${side}_is_bye`] || state?.[`${side}_is_bye`]) return "Bye";
  if(match[`${side}_label`]) return match[`${side}_label`];
  const feederId = match[`${side}_from_match_id`];
  if(feederId){
    const feeder = bracket.get(feederId);
    const label = feeder?.display_number ?? feederId;
    return `${match[`${side}_from_outcome`] === "loser" ? "Loser" : "Winner"} of match ${label}`;
  }
  return "TBD";
}

// The game columns a stage shows: every game number already used for each
// kind, at least three rounds in a stage scored by games, plus any columns the
// admin added to enter a longer match.
function gameColumns(games, scoring, extraGames, competition, stageKey, retainedColumns){
  const highest = new Map();
  games.forEach((game) => highest.set(game.kind, Math.max(highest.get(game.kind) ?? 0, game.game_number)));
  if(scoring === "games") highest.set("round", Math.max(3, highest.get("round") ?? 0));
  if(competition === "masters" && stageKey === "bracket") highest.set("sudden_death", Math.max(1, highest.get("sudden_death") ?? 0));
  if(competition === "lightningcup") highest.set("set", Math.max(1, highest.get("set") ?? 0));
  // A reload can shrink the stored column set while a draft is still using it.
  for(const { kind, number } of retainedColumns){
    highest.set(kind, Math.max(highest.get(kind) ?? 0, number));
  }
  if(extraGames > 0){
    const kind = GAME_KINDS.find((candidate) => highest.has(candidate) && candidate !== "sudden_death") ?? "round";
    highest.set(kind, (highest.get(kind) ?? 0) + extraGames);
  }
  return GAME_KINDS.flatMap((kind) => Array.from({ length:highest.get(kind) ?? 0 }, (_, index) => ({
    kind,
    number:index + 1,
    key:`${kind}:${index + 1}`,
    label:`${GAME_KIND_PREFIX[kind]}${index + 1}`,
  })));
}

// A feeder edit advances every downstream version, even when the same players
// advance. Only a fully resolved pairing with identical saved results can be
// retried automatically. The next write still checks the fresh row version.
function bracketDraftBaseline(match, sides, games){
  if(!match.a_from_match_id && !match.b_from_match_id) return null;
  const pairing = ["a", "b"].map((side) => [
    sides?.[`${side}_entrant_id`], sides?.[`${side}_team_id`], sides?.[`${side}_is_bye`],
  ]);
  if(pairing.some((side) => !side.some(Boolean))) return null;
  const scores = (row) => [row.score_a, row.score_a_text, row.score_b, row.score_b_text];
  return JSON.stringify([
    pairing, match.a_from_match_id, match.a_from_outcome, match.b_from_match_id, match.b_from_outcome,
    match.outcome, match.forfeit_side, match.winner_override, scores(match),
    games.map((game) => [game.kind, game.game_number, ...scores(game)]),
  ]);
}

// A side of a bracket match whose team an admin places: one that names a team
// directly (no player, bye or earlier match) and is either still empty or
// labelled as a slot, such as a 2026 World Cup wildcard. Only in an edition
// with teams; a side already holding an unlabelled team is fixed.
function teamSlot(match, side, stage, hasTeams){
  if(stage.format !== "bracket" || !hasTeams) return null;
  if(match[`${side}_entrant_id`] || match[`${side}_from_match_id`] || match[`${side}_is_bye`]) return null;
  const teamId = match[`${side}_team_id`] ?? null;
  const label = String(match[`${side}_label`] ?? "").trim();
  if(teamId && !label) return null;
  return { teamId, label };
}

// A side of a Super League playoff match whose player an admin places: any
// side that is not fed by an earlier match (the final and 3rd place are), a
// bye or a team. A side holding a player can still change.
function playerSlot(match, side, hasLinkedPlayoffs){
  if(!hasLinkedPlayoffs) return null;
  if(match[`${side}_team_id`] || match[`${side}_from_match_id`] || match[`${side}_is_bye`]) return null;
  return { player:true, entrantId:match[`${side}_entrant_id`] ?? null, label:String(match[`${side}_label`] ?? "").trim() };
}

export function matchStageModel(payload, stageId, { extraGames = 0, retainedColumns = [] } = {}){
  const stage = (payload?.stages ?? []).find((candidate) => candidate.id === stageId);
  if(!stage || stage.format === "field" || stageScreen(stage) !== "matches") return null;
  const scoring = stage.rules?.match_scoring === "games" ? "games" : "score";
  const typedStandings = stage.format === "round_robin" && stage.rules?.standings === "typed";
  const entrants = byId(payload.entrants);
  const teams = byId(payload.teams);
  const bracket = new Map((payload.bracket_state ?? []).map((row) => [row.match_id, row]));
  const results = new Map((payload.match_game_results ?? []).map((row) => [row.match_id, row]));
  const entries = (payload.stage_entries ?? []).filter((entry) => entry.stage_id === stageId);
  const withdrawn = new Set(entries.filter((entry) => entry.withdrawn && entry.entrant_id).map((entry) => entry.entrant_id));
  const matches = (payload.matches ?? []).filter((match) => match.stage_id === stageId)
    .sort((left, right) => left.sort_order - right.sort_order || left.id - right.id);
  // In historical brackets every round names players directly, including repeat finalists.
  const hasLinkedPlayoffs = payload.edition?.competition_key === "superleague" && stage.stage_key === "playoffs"
    && stage.format === "bracket" && matches.some((match) => match.match_key === "final"
      && match.a_from_match_id && match.b_from_match_id && match.a_from_outcome === "winner" && match.b_from_outcome === "winner");
  const matchIds = new Set(matches.map((match) => match.id));
  const stageGames = (payload.match_games ?? []).filter((game) => matchIds.has(game.match_id));
  const gamesByMatch = new Map();
  stageGames.forEach((game) => {
    if(!gamesByMatch.has(game.match_id)) gamesByMatch.set(game.match_id, []);
    gamesByMatch.get(game.match_id).push(game);
  });
  const columns = gameColumns(stageGames, scoring, extraGames, payload.edition?.competition_key, stage.stage_key, retainedColumns);
  const canEdit = payload.edition?.can_edit !== false;
  const hasTeams = teams.size > 0;

  const rows = matches.map((match) => {
    const games = gamesByMatch.get(match.id) ?? [];
    const gameAt = (column) => games.find((game) => game.kind === column.kind && game.game_number === column.number) ?? null;
    const result = results.get(match.id) ?? null;
    const state = bracket.get(match.id) ?? null;
    const withdrawnSide = withdrawn.has(match.a_entrant_id) ? "a" : withdrawn.has(match.b_entrant_id) ? "b" : "";
    let status = "pending";
    let winnerSide = "";
    if(scoring === "games" && stage.format !== "bracket"){
      if(result && !result.is_pending && !result.is_void) status = "played";
      winnerSide = result?.result_a === "W" ? "a" : result?.result_b === "W" ? "b" : "";
    }else{
      status = state?.status ?? "pending";
      winnerSide = state?.winner_side ?? "";
    }
    if(withdrawnSide) status = "withdrawn";
    else if(match.outcome === "void") status = "void";
    else if(match.outcome === "forfeit") status = "forfeit";
    return {
      id:match.id,
      version:match.row_version,
      baseline:bracketDraftBaseline(match, state, games),
      matchKey:match.match_key,
      sortOrder:match.sort_order,
      roundCode:match.round_code ?? "",
      groupKey:match.group_key ?? "",
      week:match.week ?? null,
      aName:sideName(match, "a", entrants, teams, bracket),
      bName:sideName(match, "b", entrants, teams, bracket),
      aEntrantId:match.a_entrant_id,
      bEntrantId:match.b_entrant_id,
      aTeamId:match.a_team_id ?? null,
      bTeamId:match.b_team_id ?? null,
      slots:Object.fromEntries(["a", "b"].map((side) => [side,
        teamSlot(match, side, stage, hasTeams) ?? playerSlot(match, side, hasLinkedPlayoffs)])),
      // The entrants the side names show, including bracket sides filled by earlier results.
      aPlayerEntrantId:sideEntrantId(match, "a", bracket),
      bPlayerEntrantId:sideEntrantId(match, "b", bracket),
      outcome:match.outcome,
      forfeitSide:match.forfeit_side ?? "",
      winnerOverride:match.winner_override ?? "",
      notes:match.notes ?? "",
      score:{
        a:resultCellText(match.score_a, match.score_a_text),
        b:resultCellText(match.score_b, match.score_b_text),
      },
      cells:{
        a:columns.map((column) => { const game = gameAt(column); return resultCellText(game?.score_a, game?.score_a_text); }),
        b:columns.map((column) => { const game = gameAt(column); return resultCellText(game?.score_b, game?.score_b_text); }),
      },
      games,
      gamesWonA:result?.games_won_a ?? null,
      gamesWonB:result?.games_won_b ?? null,
      winnerSide,
      status,
      withdrawnSide,
      editable:canEdit && !withdrawnSide,
    };
  });

  const groupKeys = [...new Set([
    ...entries.map((entry) => entry.group_key ?? ""),
    ...rows.map((row) => row.groupKey),
  ])];
  const standings = new Map((payload.round_robin_standings ?? [])
    .filter((row) => row.stage_id === stageId)
    .map((row) => [row.stage_entry_id, row]));
  const showPlayers = stage.format === "round_robin";
  const groups = groupKeys.map((key) => {
    const groupRows = rows.filter((row) => row.groupKey === key);
    // A section per week, or per bracket round where the stage has no weeks.
    const sectionKeys = [...new Set(groupRows.map((row) => row.week ?? row.roundCode))];
    return {
      key,
      label:groupLabel(key, payload.edition?.competition_key) || (stage.format === "bracket" ? "Bracket" : "Matches"),
      players:!showPlayers ? [] : entries
        .filter((entry) => (entry.group_key ?? "") === key && (entry.entrant_id || entry.team_id))
        .map((entry) => {
          const standing = standings.get(entry.id);
          return {
            entryId:entry.id,
            version:entry.row_version,
            entrantId:entry.entrant_id,
            name:entry.display_name || entrantName(entrants, entry.entrant_id) || teams.get(entry.team_id)?.name || "",
            slot:entry.slot,
            withdrawn:entry.withdrawn,
            canWithdraw:scoring === "games" && Boolean(entry.entrant_id),
            typed:{
              points:formatScore(entry.typed_points),
              diff:formatScore(entry.typed_diff),
              record:entry.typed_record ?? "",
            },
            record:standing ? {
              wins:standing.match_wins,
              losses:standing.match_losses,
              gamesWon:standing.games_won,
              gamesLost:standing.games_lost,
              diff:standing.diff,
            } : null,
          };
        }),
      sections:sectionKeys.map((sectionKey) => {
        const sectionRows = groupRows.filter((row) => (row.week ?? row.roundCode) === sectionKey);
        const codes = [...new Set(sectionRows.map((row) => row.roundCode).filter(Boolean))];
        return {
          key:sectionKey,
          label:[typeof sectionKey === "number" ? `Week ${sectionKey}` : "", ...codes].filter(Boolean).join(" · "),
          matches:sectionRows,
        };
      }),
    };
  }).filter((group) => group.players.length || group.sections.some((section) => section.matches.length));

  return {
    stage,
    scoring,
    typedStandings,
    isRoundRobin:stage.format === "round_robin",
    isBracket:stage.format === "bracket",
    columns,
    groups,
  };
}

// The teams an admin can put into one slot: the one there now, and every team
// of the edition that has no place on a named side of this stage yet.
export function teamSlotOptions(payload, model, row, side){
  const slot = row?.slots?.[side];
  if(!slot) return [];
  const placed = new Set(matchRows(model).flatMap((candidate) => [candidate.aTeamId, candidate.bTeamId]).filter(Boolean));
  return (payload?.teams ?? [])
    .filter((team) => team.id === slot.teamId || !placed.has(team.id))
    .map((team) => ({ id:team.id, name:team.name, sortOrder:team.sort_order ?? 0 }))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity:"base", numeric:true }));
}

// The players an admin can put into a Super League playoff place: the one there
// now, and every player of the season's regular stage who has not withdrawn and
// has no place on a named side of this stage yet, by division and then name.
export function playerSlotOptions(payload, model, row, side){
  const slot = row?.slots?.[side];
  if(!slot?.player) return [];
  const regular = (payload?.stages ?? []).find((stage) => stage.stage_key === "regular");
  if(!regular) return [];
  const entrants = byId(payload.entrants);
  const placed = new Set(matchRows(model).flatMap((candidate) => [candidate.aEntrantId, candidate.bEntrantId]).filter(Boolean));
  return (payload.stage_entries ?? [])
    .filter((entry) => entry.stage_id === regular.id && entry.entrant_id
      && (entry.entrant_id === slot.entrantId || (!entry.withdrawn && !placed.has(entry.entrant_id))))
    .map((entry) => ({
      id:entry.entrant_id,
      name:entry.display_name || entrantName(entrants, entry.entrant_id),
      group:entry.group_key ?? "",
      groupLabel:groupLabel(entry.group_key ?? "", "superleague") || "Players",
    }))
    .sort((left, right) => left.group.localeCompare(right.group, undefined, { numeric:true })
      || left.name.localeCompare(right.name, undefined, { sensitivity:"base", numeric:true }));
}

// Whether a slot can change: the match has no saved result, as the database requires.
export function teamSlotLocked(row){
  return row.outcome !== "normal" || Boolean(row.score.a || row.score.b || row.winnerOverride)
    || row.games.length > 0 || !row.editable;
}

export function matchRows(model){
  return (model?.groups ?? []).flatMap((group) => group.sections.flatMap((section) => section.matches));
}

// Shows each entrant mapped to a Discord member under the member's name, in the standings and on both
// sides of every match. `nameOf` gives an entrant's member name, or nothing to keep the results name.
export function applyIdentityNames(model, nameOf){
  (model?.groups ?? []).forEach((group) => {
    group.players.forEach((player) => {
      const name = player.entrantId ? nameOf(player.entrantId) : "";
      if(name) player.name = name;
    });
    group.sections.forEach((section) => section.matches.forEach((row) => {
      const aName = row.aPlayerEntrantId ? nameOf(row.aPlayerEntrantId) : "";
      const bName = row.bPlayerEntrantId ? nameOf(row.bPlayerEntrantId) : "";
      if(aName) row.aName = aName;
      if(bName) row.bName = bName;
    }));
  });
  return model;
}

export function standingPlayers(model){
  return (model?.groups ?? []).flatMap((group) => group.players);
}

export function matchResultLabel(row, model){
  if(row.status === "withdrawn") return "Void · withdrawn";
  if(row.status === "void") return "Void";
  if(row.status === "forfeit") return `Forfeit by ${row.forfeitSide === "a" ? row.aName : row.bName}`;
  if(row.status === "bye") return "Bye";
  if(row.status !== "played") return "Pending";
  const winner = row.winnerSide === "a" ? row.aName : row.winnerSide === "b" ? row.bName : "";
  if(model?.scoring === "games"){
    if(row.roundCode === "tiebreak") return winner ? `${winner} wins tiebreak` : "Tiebreak level";
    return winner ? `${row.gamesWonA}–${row.gamesWonB} ${winner}` : `${row.gamesWonA}–${row.gamesWonB} level`;
  }
  return winner ? `${winner} wins` : "Played";
}

// The values typed into one match row, checked. text holds the raw inputs:
// Each side in text.cells is keyed by game kind and number, independent of display order.
export function matchEditFromInputs(row, model, { text, outcome = row.outcome, forfeitSide = row.forfeitSide, winnerOverride = row.winnerOverride } = {}){
  const errors = [];
  const allowText = model.scoring !== "games";
  const check = (value) => {
    const parsed = parseResultCell(value, { allowText });
    if(!parsed.ok) errors.push(parsed.error);
    return parsed.ok ? resultCellText(parsed.score, parsed.text) : String(value ?? "").trim();
  };
  const voided = outcome === "void";
  return {
    // A void match keeps no scores or games.
    score:{ a:voided ? "" : check(text?.score?.a ?? row.score.a), b:voided ? "" : check(text?.score?.b ?? row.score.b) },
    cells:{
      a:row.cells.a.map((original, index) => (voided ? "" : check(text?.cells?.a?.[model.columns[index].key] ?? original))),
      b:row.cells.b.map((original, index) => (voided ? "" : check(text?.cells?.b?.[model.columns[index].key] ?? original))),
    },
    outcome,
    forfeitSide:outcome === "forfeit" ? forfeitSide : "",
    winnerOverride,
    errors,
  };
}

function sameList(left, right){
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function resultChanged(row, edit){
  return row.outcome !== edit.outcome
    || (row.forfeitSide || "") !== (edit.forfeitSide || "")
    || (row.winnerOverride || "") !== (edit.winnerOverride || "")
    || row.score.a !== edit.score.a
    || row.score.b !== edit.score.b;
}

function gamesChanged(row, edit){
  return !sameList(row.cells.a, edit.cells.a) || !sameList(row.cells.b, edit.cells.b);
}

export function matchIsDirty(row, edit){
  // Voiding a match with no result changes only its outcome.
  if(edit.outcome === "void") return row.outcome !== "void";
  return resultChanged(row, edit) || gamesChanged(row, edit);
}

// The games to send for an edited match: every column with a value on either side.
export function gamesPayload(model, edit){
  const allowText = model.scoring !== "games";
  const games = [];
  model.columns.forEach((column, index) => {
    const a = parseResultCell(edit.cells.a[index], { allowText });
    const b = parseResultCell(edit.cells.b[index], { allowText });
    const game = { kind:column.kind, game_number:column.number, score_a:a.score, score_b:b.score };
    if(a.text) game.score_a_text = a.text;
    if(b.text) game.score_b_text = b.text;
    if(game.score_a === null && game.score_b === null && !a.text && !b.text) return;
    games.push(game);
  });
  return games;
}

// Ordered RPC calls that save one edited match. The match result goes first;
// a void match keeps no games, so a void save is the only call. A later call
// uses the version returned by the call before it (expectedVersion "previous").
export function planMatchSave(row, model, edit){
  const calls = [];
  if(resultChanged(row, edit)){
    const args = {
      p_match_id:row.id,
      p_expected_version:row.version,
      p_outcome:edit.outcome,
      p_forfeit_side:edit.outcome === "forfeit" ? edit.forfeitSide || null : null,
      p_winner_override:edit.winnerOverride || null,
    };
    if(model.scoring !== "games" && edit.outcome !== "void"){
      const a = parseResultCell(edit.score.a);
      const b = parseResultCell(edit.score.b);
      Object.assign(args, { p_score_a:a.score, p_score_b:b.score, p_score_a_text:a.text, p_score_b_text:b.text });
    }
    calls.push({ fn:"results_admin_set_match_result", args });
  }
  if(edit.outcome !== "void" && gamesChanged(row, edit)){
    calls.push({
      fn:"results_admin_set_match_games",
      args:{
        p_match_id:row.id,
        p_expected_version:calls.length ? "previous" : row.version,
        p_games:gamesPayload(model, edit),
      },
    });
  }
  return calls;
}

// Each successful RPC commits separately. Keep its acknowledged version on
// the draft so a retry can save any remaining changes against that revision.
export async function saveResultCalls(calls, draft, rpc){
  for(const { fn, args } of calls){
    const expected = args.p_expected_version === "previous" ? draft.version : args.p_expected_version;
    const result = await rpc(fn, { ...args, p_expected_version:expected });
    draft.version = result.row_version;
  }
}

// A user can enter the final before the semifinal. Visit feeders (including
// unedited intermediate rounds) first so the final is saved for the right sides.
export function orderedMatchDrafts(matches, drafts){
  const byMatch = byId(matches);
  const visited = new Set();
  const ordered = [];
  function visit(id){
    if(!id || visited.has(id)) return;
    visited.add(id);
    const match = byMatch.get(id);
    visit(match?.a_from_match_id);
    visit(match?.b_from_match_id);
    if(drafts.has(id)) ordered.push([id, drafts.get(id)]);
  }
  for(const id of drafts.keys()) visit(id);
  return ordered;
}

export async function saveMatchDraft(row, model, draft, rpc, reloadModel){
  const conflict = "This match changed. Your draft is still here. Discard the draft to use the current players and scores.";
  async function save(current, currentModel){
    if(!current?.editable || (current.version !== draft.version && (!draft.baseline || current.baseline !== draft.baseline))){
      throw new Error(conflict);
    }
    const edit = matchEditFromInputs(current, currentModel, draft);
    if(edit.errors.length) throw new Error(edit.errors.join(" "));
    await saveResultCalls(planMatchSave(current, currentModel, edit), draft, rpc);
  }
  const initialVersion = draft.version;
  try{
    await save(row, model);
  }catch(error){
    if(!isConflictError(error)) throw error;
    if(!draft.baseline || draft.version !== initialVersion) throw new Error(conflict);
    const latest = await reloadModel();
    const current = matchRows(latest).find((candidate) => candidate.id === row.id);
    await save(current, latest);
  }
}

// Typed standings (World Cup groups): points and difference are whole numbers,
// the record is the text shown on the page. Returns the RPC arguments, the
// errors, and whether anything differs from what was loaded.
export function standingEdit(player, text = {}){
  const errors = [];
  const number = (value, label) => {
    const parsed = parseScoreInput(value, STANDING_LIMITS);
    if(!parsed.ok) errors.push(`${label}: ${parsed.error}`);
    return parsed.ok ? parsed.value : null;
  };
  const points = number(text.points ?? player.typed.points, "Points");
  const diff = number(text.diff ?? player.typed.diff, "Difference");
  const record = String(text.record ?? player.typed.record).trim();
  if(record.length > SCORE_TEXT_LIMIT) errors.push(`Record: "${record}" is longer than ${SCORE_TEXT_LIMIT} characters.`);
  const dirty = errors.length > 0
    || formatScore(points) !== player.typed.points
    || formatScore(diff) !== player.typed.diff
    || record !== player.typed.record;
  return {
    errors,
    dirty,
    args:{
      p_stage_entry_id:player.entryId,
      p_expected_version:player.version,
      p_points:points,
      p_diff:diff,
      p_record:record || null,
    },
  };
}

// ---------------------------------------------------------------------------
// Stroke rounds (Pro League, The Noptational)
// ---------------------------------------------------------------------------

export function strokeStageModel(payload, stageId){
  const stage = (payload?.stages ?? []).find((candidate) => candidate.id === stageId);
  if(!stage || stageScreen(stage) !== "rounds") return null;
  const entrants = byId(payload.entrants);
  const teams = byId(payload.teams);
  const rounds = (payload.stage_rounds ?? [])
    .filter((round) => round.stage_id === stageId)
    .sort((left, right) => left.round_order - right.round_order);
  const groups = [];
  rounds.forEach((round) => {
    const key = round.round_group ?? "";
    const last = groups.at(-1);
    if(last && last.key === key) last.rounds.push(round);
    else groups.push({ key, label:groupLabel(key) || "Rounds", rounds:[round] });
  });
  const cells = new Map();
  (payload.stroke_rounds ?? []).filter((round) => round.stage_id === stageId).forEach((round) => {
    cells.set(`${round.entrant_id}:${round.round_key}`, { score:round.score, version:round.row_version });
  });
  const totals = new Map((payload.stroke_player_totals ?? [])
    .filter((total) => total.stage_id === stageId)
    .map((total) => [total.entrant_id, total]));
  const players = (payload.stage_entries ?? [])
    .filter((entry) => entry.stage_id === stageId && entry.entrant_id)
    .map((entry) => {
      const entrant = entrants.get(entry.entrant_id);
      const total = totals.get(entry.entrant_id);
      const teamId = entry.team_id ?? entrant?.team_id ?? null;
      return {
        entrantId:entry.entrant_id,
        entryId:entry.id,
        entryVersion:entry.row_version ?? null,
        name:entry.display_name || entrant?.display_name || "",
        teamId,
        teamName:teamId ? teams.get(teamId)?.name ?? "" : "",
        slot:entry.slot,
        isCaptain:entry.is_captain === true,
        teamCountingRounds:entry.team_counting_rounds ?? null,
        total:total?.total ?? null,
        rank:total?.total_rank ?? null,
        listPosition:total?.list_position ?? null,
        cells:Object.fromEntries(rounds.map((round) => [
          round.round_key,
          cells.get(`${entry.entrant_id}:${round.round_key}`) ?? { score:null, version:null },
        ])),
      };
    })
    // The order of the public page: each stage lists its players by slot.
    .sort((left, right) => (left.slot ?? Number.MAX_SAFE_INTEGER) - (right.slot ?? Number.MAX_SAFE_INTEGER)
      || left.name.localeCompare(right.name));
  // Teams that play in this stage: each has its own team entry, in list order.
  const stageTeams = (payload.stage_entries ?? [])
    .filter((entry) => entry.stage_id === stageId && !entry.entrant_id && !entry.from_match_id && entry.team_id && teams.has(entry.team_id))
    .sort((left, right) => (left.slot ?? Number.MAX_SAFE_INTEGER) - (right.slot ?? Number.MAX_SAFE_INTEGER) || left.id - right.id)
    .map((entry) => ({
      ...strokeTeam(teams.get(entry.team_id)),
      entryId:entry.id,
      entryVersion:entry.row_version ?? null,
      slot:entry.slot ?? null,
      seed:entry.seed ?? null,
    }));
  return {
    stage, rounds, groups, players, stageTeams,
    // The edition's settings: the championship's ticked winners.
    settings:payload.edition?.settings ?? {},
    teams:new Map([...teams.values()].map((team) => [team.id, strokeTeam(team)])),
    hasTeams:stageTeams.length > 0 || players.some((player) => player.teamName),
  };
}

// A team of the edition with its branding: colours as #rrggbb and its logo's path.
function strokeTeam(team){
  return {
    id:team.id,
    name:team.name,
    colorBg:team.color_bg ?? null,
    colorFg:team.color_fg ?? null,
    logoPath:team.logo_path ?? null,
    brandVersion:team.brand_version ?? null,
  };
}

// The Pro League table's sortable columns. `sort` is { key, direction } or
// null for the list order of the public page. Players without a value (no
// team, no total, no rank) stay last in either direction; ties keep list order.
export const STROKE_SORT_KEYS = Object.freeze(["team", "player", "total", "rank"]);

export function sortStrokePlayers(players, sort, nameOf = (player) => player.name){
  const listed = [...players];
  if(!sort || !STROKE_SORT_KEYS.includes(sort.key)) return listed;
  const sign = sort.direction === "desc" ? -1 : 1;
  const valueOf = {
    team:(player) => player.teamName || null,
    player:(player) => nameOf(player) || null,
    total:(player) => player.total ?? null,
    rank:(player) => player.rank ?? null,
  }[sort.key];
  const order = new Map(listed.map((player, index) => [player, index]));
  return listed.sort((left, right) => {
    const [a, b] = [valueOf(left), valueOf(right)];
    if(a === null || b === null) return (a === null) - (b === null) || order.get(left) - order.get(right);
    const compared = typeof a === "number" ? a - b : a.localeCompare(b, undefined, { sensitivity:"base", numeric:true });
    return sign * compared || order.get(left) - order.get(right);
  });
}

// The next sort after a header click: ascending, then descending, then the list order.
export function nextStrokeSort(current, key){
  if(current?.key !== key) return { key, direction:"asc" };
  return current.direction === "asc" ? { key, direction:"desc" } : null;
}

// A stage rule that is a whole number, as the stroke views read it.
function wholeRule(value){
  return /^[0-9]+$/.test(String(value ?? "")) ? Number(value) : null;
}

// A player's stage total from their round scores, as results_stroke_player_totals
// computes it: the lowest counting_rounds scores (every score without the rule),
// 0 when require_counting_rounds is short, blank with blank_unplayed_total and no
// rounds, and blank throughout when total_scoring is none.
export function strokeTotal(scores, rules = {}, { countingRounds } = {}){
  if((rules?.total_scoring ?? "counting") === "none") return null;
  const counting = wholeRule(rules?.counting_rounds);
  // A player's team_counting_rounds changes how many rounds count, not the rules for a short or blank total.
  const counted = countingRounds === undefined || countingRounds === null ? counting : wholeRule(countingRounds);
  const played = scores.filter((score) => typeof score === "number");
  if(String(rules?.require_counting_rounds) === "true" && played.length < (counting ?? 0)) return 0;
  if(String(rules?.blank_unplayed_total) === "true" && !played.length) return null;
  const lowest = played.sort((left, right) => left - right);
  return (counted === null ? lowest : lowest.slice(0, counted)).reduce((sum, score) => sum + score, 0);
}

// rank() over the totals that are not blank, lowest first; blank totals have no rank.
function rankTotals(totals){
  const values = [...totals.values()].filter((total) => total !== null).sort((left, right) => left - right);
  return new Map([...totals].map(([key, total]) => [key, total === null ? null : values.indexOf(total) + 1]));
}

// The score a round cell has with the unsaved edits typed over it. A cell
// whose edit is not a valid score keeps its saved score.
function editedScore(player, roundKey, edits){
  const edit = edits?.get(`${player.entrantId}:${roundKey}`);
  if(edit){
    const parsed = parseStrokeScore(edit.text);
    if(parsed.ok) return parsed.value;
  }
  return player.cells[roundKey]?.score ?? null;
}

// Each player's and each team's total and rank in a stroke stage, with the
// unsaved edits applied. A team's total is the sum of its players' team
// totals (their rounds counted by team_counting_rounds when it is set), as
// results_stroke_team_totals computes it.
export function strokeStandings(model, edits = new Map()){
  const rules = model?.stage?.rules ?? {};
  const scoresOf = (player) => (model.rounds ?? []).map((round) => editedScore(player, round.round_key, edits));
  const playerTotals = new Map((model?.players ?? []).map((player) => [player.entrantId, strokeTotal(scoresOf(player), rules)]));
  const teamTotals = new Map(strokeTeams(model).map((team) => [team.id, rules.total_scoring === "none" ? null : 0]));
  (model?.players ?? []).forEach((player) => {
    const total = strokeTotal(scoresOf(player), rules, { countingRounds:player.teamCountingRounds });
    if(player.teamId && teamTotals.get(player.teamId) !== null && total !== null){
      teamTotals.set(player.teamId, teamTotals.get(player.teamId) + total);
    }
  });
  const ranked = (totals) => {
    const ranks = rankTotals(totals);
    return new Map([...totals].map(([key, total]) => [key, { total, rank:ranks.get(key) }]));
  };
  return { players:ranked(playerTotals), teams:ranked(teamTotals) };
}

// The teams of a stroke stage: those with a team entry, then any other team a player is on.
function strokeTeams(model){
  const teams = new Map((model?.stageTeams ?? []).map((team) => [team.id, team]));
  (model?.players ?? []).forEach((player) => {
    if(player.teamId && !teams.has(player.teamId)) teams.set(player.teamId, model.teams?.get(player.teamId) ?? { id:player.teamId, name:player.teamName });
  });
  return [...teams.values()];
}

// The default view of a stroke stage with teams: each team's section, best
// team first, then the solo players. Teams and players are listed by rank,
// blank last, then by name. It is ordered by the saved scores, so typing a
// score changes the totals shown but not the order until it is saved.
export function strokeDefaultSections(model, nameOf = (player) => player.name){
  const standings = strokeStandings(model);
  const byName = (left, right) => left.localeCompare(right, undefined, { sensitivity:"base", numeric:true });
  const byRank = (left, right) => (left === null) - (right === null) || (left ?? 0) - (right ?? 0);
  const players = (list) => [...list].sort((left, right) => byRank(
    standings.players.get(left.entrantId)?.rank ?? null,
    standings.players.get(right.entrantId)?.rank ?? null,
  ) || byName(nameOf(left) || "", nameOf(right) || ""));
  // A championship lists its teams in bracket order: each semifinal's two teams together.
  const bracket = isChampionshipStage(model?.stage) ? championshipBracket(model) : null;
  const bracketIndex = (team) => {
    const index = bracket?.order.findIndex((candidate) => candidate.id === team.id) ?? -1;
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  const sections = strokeTeams(model)
    .sort((left, right) => (bracket ? bracketIndex(left) - bracketIndex(right) : 0)
      || byRank(standings.teams.get(left.id)?.rank ?? null, standings.teams.get(right.id)?.rank ?? null)
      || byName(left.name, right.name))
    .map((team) => ({ team, players:players(model.players.filter((player) => player.teamId === team.id)) }));
  // Each championship seed without a team keeps its place in the bracket, empty.
  if(bracket){
    const seeded = new Set(bracket.order.map((team) => team.seed));
    CHAMPIONSHIP_SEED_ORDER.forEach((seed, index) => {
      if(!seeded.has(seed)) sections.splice(index, 0, { team:null, seed, players:[] });
    });
  }
  const solo = model?.players?.filter((player) => !player.teamId) ?? [];
  if(solo.length) sections.push({ team:null, players:players(solo) });
  return sections;
}

// The Pro League championship: two semifinal weeks ("sf") and the final ("f").
export function isChampionshipStage(stage){
  return stage?.format === "stroke" && stage?.stage_key === "championship";
}

// The seeds top to bottom: seed 1 plays seed 4, seed 2 plays seed 3.
export const CHAMPIONSHIP_SEED_ORDER = Object.freeze([1, 4, 2, 3]);

// Each player's and each team's score for each week (round group), with the
// unsaved edits applied, as results_stroke_player_group_totals and
// results_stroke_team_group_totals compute them: a player's week is their
// lowest round with group_scoring "min", else the sum of their rounds; a
// team's week is the sum of its players' weeks. A player who has not played
// that week, and a team none of whose players has, is blank here.
export function strokeGroupTotals(model, edits = new Map()){
  const lowest = model?.stage?.rules?.group_scoring === "min";
  const players = new Map();
  const teams = new Map();
  (model?.players ?? []).forEach((player) => {
    const weeks = new Map();
    (model.groups ?? []).forEach((group) => {
      const played = group.rounds.map((round) => editedScore(player, round.round_key, edits)).filter((score) => typeof score === "number");
      const score = !played.length ? null : lowest ? Math.min(...played) : played.reduce((sum, value) => sum + value, 0);
      weeks.set(group.key, score);
      if(player.teamId && score !== null){
        const team = teams.get(player.teamId) ?? new Map();
        team.set(group.key, (team.get(group.key) ?? 0) + score);
        teams.set(player.teamId, team);
      }
    });
    players.set(player.entrantId, weeks);
  });
  return { players, teams };
}

// The championship bracket from the stage's seeded teams and the winners the
// editor ticked (results_editions.settings.championship, by team name):
// `order` lists the seeded teams in CHAMPIONSHIP_SEED_ORDER; each team's
// `status` is "champion", "runner-up", "finalist", "out" (lost its
// semifinal) or "" while its semifinal is undecided.
export function championshipBracket(model, settings = model?.settings){
  const championship = settings?.championship ?? {};
  const seeded = (model?.stageTeams ?? []).filter((team) => [1, 2, 3, 4].includes(team.seed));
  const named = new Map(seeded.map((team) => [team.name, team]));
  const finalists = new Set((Array.isArray(championship.finalists) ? championship.finalists : [])
    .map((name) => named.get(name)?.id).filter(Boolean));
  const champion = named.get(championship.champion)?.id ?? null;
  const bySeed = new Map(seeded.map((team) => [team.seed, team]));
  const opponent = (team) => bySeed.get(5 - team.seed) ?? null;
  const status = new Map(seeded.map((team) => {
    if(champion === team.id) return [team.id, "champion"];
    if(finalists.has(team.id)) return [team.id, champion ? "runner-up" : "finalist"];
    const other = opponent(team);
    return [team.id, other && finalists.has(other.id) ? "out" : ""];
  }));
  return {
    order:CHAMPIONSHIP_SEED_ORDER.map((seed) => bySeed.get(seed)).filter(Boolean),
    finalists,
    champion,
    status,
    opponent:(teamId) => {
      const team = seeded.find((candidate) => candidate.id === teamId);
      return team ? opponent(team) : null;
    },
  };
}

// Summarises results_admin_stage_team_import_preview for the confirm dialog:
// each team of the source stage with its players and what the import does to
// them ("add", "move" onto the team, or "keep"), and the counts it changes.
export function teamImportSummary(preview){
  const source = preview?.source ?? null;
  const players = preview?.players ?? [];
  const teams = (preview?.teams ?? []).map((team) => ({
    name:team.name,
    listed:Boolean(team.listed),
    players:players.filter((player) => player.team === team.name).map((player) => ({
      name:player.name,
      action:player.action,
      captain:Boolean(player.captain),
      assignCaptain:Boolean(player.assign_captain),
    })),
  }));
  const counts = {
    teamsAdded:teams.filter((team) => !team.listed).length,
    playersAdded:players.filter((player) => player.action === "add").length,
    playersMoved:players.filter((player) => player.action === "move").length,
    captainsAssigned:players.filter((player) => player.assign_captain).length,
  };
  return {
    kind:preview?.kind ?? "",
    snapshot:preview?.snapshot ?? null,
    source,
    sourceLabel:source ? `${source.edition_label} ${source.stage_label}` : "",
    teams,
    counts,
    changes:counts.teamsAdded + counts.playersAdded + counts.playersMoved + counts.captainsAssigned,
  };
}

// A Pro League stage that holds teams: "regular" for a regular-season stage,
// "championship" for the championship, "" for any other stage.
export function teamStageKind(stage, competition = "proleague"){
  if(competition !== "proleague" || stage?.format !== "stroke") return "";
  if(stage.stage_key === "championship") return "championship";
  return /^(season|stage-\d+)$/.test(stage.stage_key ?? "") ? "regular" : "";
}

// A numbered Pro League season (not an All-Stars event).
export function isNumberedSeason(edition){
  return /^\d+$/.test(String(edition?.edition_key ?? ""));
}

// The number results_admin_add_season gives the next Pro League season.
export function nextSeasonNumber(editions = []){
  return editions.filter(isNumberedSeason)
    .reduce((highest, edition) => Math.max(highest, Number(edition.edition_key)), 0) + 1;
}

// What the Delete button deletes in a Pro League season: the stage on screen
// while the season has another stage, else the whole season. A deleted
// numbered stage moves each later numbered stage up a number, as
// results_admin_delete_stage does; openStageKey is the stage to show after:
// the one before the deleted stage, or else the one that takes its number.
export function deleteTarget(payload, stage){
  const edition = payload?.edition;
  if(!isNumberedSeason(edition) || !stage) return null;
  const stages = payload.stages ?? [];
  if(stages.length < 2) return { kind:"season", name:edition.label, button:"Delete season", moves:[] };
  const number = (key) => Number(/^stage-(\d+)$/.exec(key ?? "")?.[1] ?? NaN);
  const gone = number(stage.stage_key);
  const renumbered = (key) => number(key) > gone ? `stage-${number(key) - 1}` : key;
  const others = stages.filter((candidate) => candidate.id !== stage.id)
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const next = others.filter((candidate) => candidate.sort_order < stage.sort_order).at(-1) ?? others[0];
  const moves = others.filter((candidate) => number(candidate.stage_key) > gone)
    .sort((a, b) => number(a.stage_key) - number(b.stage_key))
    .map((candidate) => `${candidate.label} becomes Stage ${number(candidate.stage_key) - 1}`);
  return {
    kind:"stage", name:`${edition.label}, ${stage.label}`, button:"Delete stage",
    openStageKey:renumbered(next.stage_key), moves,
  };
}

// The stages results_admin_add_stage can add to a season: the next numbered
// regular-season stage, and the championship if the season has none.
export function stageAddOptions(payload){
  const stages = payload?.stages ?? [];
  const numbers = stages.map((stage) => /^stage-(\d+)$/.exec(stage.stage_key ?? "")?.[1]).filter(Boolean).map(Number);
  const editionKey = payload?.edition?.edition_key;
  const singleStage = (isNumberedSeason(payload?.edition) && Number(editionKey) < 6)
    || stages.some((stage) => stage.stage_key === "season");
  const singleStageReason = "This season is played as a single stage.";
  const regularNumber = Math.max(0, ...numbers) + 1;
  return {
    regular:{
      number:regularNumber,
      label:`Stage ${regularNumber}`,
      available:!singleStage && regularNumber <= 99,
      reason:singleStage ? singleStageReason : regularNumber > 99 ? "This season has reached Stage 99." : "",
    },
    championship:(() => {
      const exists = stages.some((stage) => stage.stage_key === "championship");
      return {
        label:"Championship",
        available:!singleStage && !exists,
        reason:singleStage ? singleStageReason : exists ? "This season already has a championship." : "",
      };
    })(),
  };
}

// The teams of a season an empty championship seed can take: those not yet in
// the championship, by name.
export function championshipTeamChoices(payload, model){
  const taken = new Set((model?.stageTeams ?? []).map((team) => team.id));
  return [...(payload?.teams ?? [])]
    .filter((team) => !taken.has(team.id))
    .map((team) => ({ id:team.id, name:team.name }))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity:"base", numeric:true }));
}

// public.normalize_player_alias_key: lowercase letters and digits only.
export function normalizePlayerAliasKey(name){
  return String(name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// Each Discord member's best row: a current member first, then the latest update.
export function bestMemberRows(members){
  const best = new Map();
  (members ?? []).forEach((member) => {
    const id = String(member?.discord_user_id ?? "");
    if(!id) return;
    const current = best.get(id);
    const better = !current
      || (Boolean(member.is_current_member) !== Boolean(current.is_current_member)
        ? Boolean(member.is_current_member)
        : String(member.updated_at ?? "") > String(current.updated_at ?? ""));
    if(better) best.set(id, member);
  });
  return best;
}

// Entrant identities from public data, shaped like results_admin_entrant_identities:
// a Pro League player's active league alias (matched as the database matches
// it) and that member's server name and avatar. Used when the editor function
// cannot be called, such as before its migration is released or in the
// read-only owner preview. Without row versions these cannot be used to map.
export function aliasIdentities(entrants, aliases, members){
  const byKey = new Map();
  [...(aliases ?? [])]
    .sort((left, right) => String(right.updated_at ?? "").localeCompare(String(left.updated_at ?? "")))
    .forEach((alias) => {
      if(alias?.discord_user_id && alias.league_player_key && !byKey.has(alias.league_player_key)) byKey.set(alias.league_player_key, String(alias.discord_user_id));
    });
  const memberRows = bestMemberRows(members);
  const identities = new Map();
  (entrants ?? []).forEach((entrant) => {
    const discordId = byKey.get(normalizePlayerAliasKey(entrant.display_name)) ?? null;
    const member = discordId ? memberRows.get(discordId) : null;
    identities.set(entrant.id, {
      entrant_id:entrant.id,
      row_version:null,
      discord_user_id:null,
      resolved_discord_user_id:discordId,
      mapped_by:discordId ? "alias" : null,
      member_display_name:member?.display_name ?? null,
      member_username:member?.username ?? null,
      avatar_url:member ? member.server_avatar_url || member.avatar_url || null : null,
    });
  });
  return identities;
}

// Entrant identities from public data for a competition that maps players on the entrant itself, such
// as the Super League: each entrant's published Discord ID (`discordIds`, by entrant id) and that member's
// server name and avatar, shaped like aliasIdentities.
export function entrantIdentities(entrants, discordIds, members){
  const memberRows = bestMemberRows(members);
  const identities = new Map();
  (entrants ?? []).forEach((entrant) => {
    const discordId = discordIds?.get(entrant.id) ?? null;
    const member = discordId ? memberRows.get(discordId) : null;
    identities.set(entrant.id, {
      entrant_id:entrant.id,
      row_version:null,
      discord_user_id:discordId,
      resolved_discord_user_id:discordId,
      mapped_by:discordId ? "entrant" : null,
      member_display_name:member?.display_name ?? null,
      member_username:member?.username ?? null,
      avatar_url:member ? member.server_avatar_url || member.avatar_url || null : null,
    });
  });
  return identities;
}

// A member search typed by an admin, reduced to characters that are safe in
// a PostgREST or-filter (letters, digits, spaces, dots, dashes, underscores).
export function memberSearchTerm(text){
  return String(text ?? "").normalize("NFKC").replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
}

// Server members found by a search, closest first: a display name equal to
// the term, then one starting with it, then a username starting with it, then
// a word of the display name starting with it, then any other match; by
// display name within each.
export function rankMemberMatches(members, text){
  const term = String(text ?? "").trim().toLowerCase();
  const score = (member) => {
    const name = String(member?.display_name ?? "").toLowerCase();
    const username = String(member?.username ?? "").toLowerCase();
    if(name === term) return 0;
    if(name.startsWith(term)) return 1;
    if(username.startsWith(term)) return 2;
    if(name.split(/[\s._-]+/).some((word) => word.startsWith(term))) return 3;
    return 4;
  };
  return [...(members ?? [])]
    .map((member) => ({ member, score:score(member) }))
    .sort((left, right) => left.score - right.score
      || String(left.member.display_name ?? "").localeCompare(String(right.member.display_name ?? ""), undefined, { sensitivity:"base" }))
    .map(({ member }) => member);
}

// Names in a sentence: "A", "A and B", "A, B and C".
export function joinNames(names){
  const list = [...(names ?? [])].map(String);
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

// Whether a table row shows under the chip filter: every row with no chips,
// otherwise a row naming one of the chosen players.
export function rowMatchesPlayerFilter(rowNames, selected){
  if(!selected?.size) return true;
  return rowNames.some((name) => selected.has(String(name).toLowerCase()));
}

// Cells whose typed value differs from what was loaded, as the RPC expects
// them. Each draft carries the version seen when the user first typed.
export function strokeChanges(model, edits){
  const changes = [];
  const errors = [];
  for(const [key, { text, version }] of edits){
    // A new player's scores are saved with the player (newPlayerSaves).
    if(isNewPlayerEdit(key)) continue;
    const separator = key.indexOf(":");
    const entrantId = Number(key.slice(0, separator));
    const roundKey = key.slice(separator + 1);
    const player = model.players.find((candidate) => candidate.entrantId === entrantId);
    const cell = player?.cells[roundKey];
    if(!cell){
      errors.push("This round was removed since you loaded it. Cancel to see the latest results.");
      continue;
    }
    const parsed = parseStrokeScore(text);
    if(!parsed.ok){
      errors.push(`${player.name}, ${roundKey}: ${parsed.error}`);
      continue;
    }
    if(parsed.value === cell.score) continue;
    changes.push({ entrant_id:entrantId, round_key:roundKey, expected_version:version, score:parsed.value });
  }
  return { changes, errors };
}

// New players: server members chosen in the player filter of a Pro League
// regular-season stage who are not in it yet. Each has a row of its own until
// changes are saved; its scores are edits keyed by its own id, new-<Discord ID>.
export const NEW_PLAYER_PREFIX = "new-";

export function newPlayerId(member){
  return `${NEW_PLAYER_PREFIX}${member.discord_user_id}`;
}

export function isNewPlayerEdit(key){
  return String(key).startsWith(NEW_PLAYER_PREFIX);
}

// The rows of the new players, shaped as the stage's players are, with blank
// rounds. A member's teamId is the team chosen for them, not yet saved.
export function newPlayerRows(model, members){
  return [...(members ?? [])].map((member) => {
    const teamId = model?.stageTeams?.some((team) => team.id === member.teamId) ? member.teamId : null;
    return {
      entrantId:newPlayerId(member),
      entryId:null,
      entryVersion:null,
      isNew:true,
      member,
      name:String(member.display_name ?? ""),
      teamId,
      teamName:teamId ? model.teams?.get(teamId)?.name ?? "" : "",
      slot:null,
      isCaptain:false,
      teamCountingRounds:null,
      total:null,
      rank:null,
      listPosition:null,
      cells:Object.fromEntries((model?.rounds ?? []).map((round) => [round.round_key, { score:null, version:null }])),
    };
  });
}

// What Save does with the new players: one with a score or a team joins the
// stage, on that team or as a solo player, with the scores typed for it. One
// with neither is dropped.
export function newPlayerSaves(model, members, edits){
  const plans = [];
  const dropped = [];
  const errors = [];
  for(const row of newPlayerRows(model, members)){
    const scores = [];
    for(const round of model?.rounds ?? []){
      const edit = edits?.get(`${row.entrantId}:${round.round_key}`);
      if(!edit) continue;
      const parsed = parseStrokeScore(edit.text);
      if(!parsed.ok) errors.push(`${row.name}, ${round.label}: ${parsed.error}`);
      else if(parsed.value !== null) scores.push({ round_key:round.round_key, score:parsed.value });
    }
    if(scores.length || row.teamId) plans.push({ member:row.member, teamId:row.teamId, scores });
    else dropped.push(row.member);
  }
  return { plans, dropped, errors };
}

export function chunk(list, size = STROKE_SAVE_LIMIT){
  const parts = [];
  for(let index = 0; index < list.length; index += size) parts.push(list.slice(index, index + size));
  return parts;
}

// The name of a player to add to a stroke stage, as the database will store it.
export function parsePlayerName(value, model){
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  if(!name) return { ok:false, error:"Enter the player's name." };
  if(name.length > PLAYER_NAME_LIMIT) return { ok:false, error:`A name is at most ${PLAYER_NAME_LIMIT} characters.` };
  const key = name.normalize("NFKC").toLowerCase();
  const listed = (model?.players ?? []).find((player) => player.name.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase() === key);
  if(listed) return { ok:false, error:`${listed.name} is already entered in ${model.stage.label}.` };
  return { ok:true, name };
}

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------

const ACTION_LABELS = Object.freeze({
  match_result:"Match result",
  match_games:"Games",
  stroke_rounds:"Round scores",
  entry_withdrawal:"Withdrawal",
  entry_standings:"Standings",
  match_team:"Bracket team",
  stage_entry_added:"Player added",
  edition_status:"Status",
  edition_completion:"Completion",
  entry_team:"Team",
  player_alias:"Player mapping",
  team_details:"Team branding",
  entry_captain:"Captain",
  edition_added:"Season added",
  stage_added:"Stage added",
  stage_deleted:"Stage deleted",
  edition_deleted:"Season deleted",
  team_added:"Team added",
  team_removed:"Team removed",
  teams_imported:"Teams imported",
  championship_winner:"Winner",
  undo:"Undo",
});

export function actionLabel(action){
  return ACTION_LABELS[action?.action_type] ?? "Change";
}

export function actionTimestamp(value, locale = undefined){
  const date = new Date(value);
  if(Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(locale, { dateStyle:"medium", timeStyle:"short" });
}

// ---------------------------------------------------------------------------
// Past seasons, finished events and past stages
// ---------------------------------------------------------------------------

const DECIDED_MATCH_STATUSES = new Set(["played", "forfeit", "void", "bye"]);

// Editions of one competition form series by key: "7" and "2026" are the main
// series, "all-stars-2026" is the All-Stars series. Ordinals compare only within a series.
export function editionSeries(editionKey){
  return String(editionKey ?? "").replace(/(^|-)\d+$/, "");
}

// The edition the editor opens on: the newest of the main series.
export function defaultEditionKey(editions = []){
  const newest = (list) => list.slice().sort((left, right) => right.ordinal - left.ordinal)[0];
  const main = editions.filter((edition) => editionSeries(edition.edition_key) === "");
  return (newest(main) ?? newest(editions))?.edition_key ?? "";
}

function editionNoun(edition){
  return /^season\b/i.test(edition?.label ?? "") ? "season" : "event";
}

function stageHasResults(payload, stage){
  if(stage.format === "stroke"){
    return (payload.stroke_rounds ?? []).some((round) => round.stage_id === stage.id);
  }
  return (payload.bracket_state ?? []).some((match) => match.stage_id === stage.id && (match.status === "played" || match.status === "forfeit"));
}

function stageIsComplete(payload, stage){
  if(stage.format === "stroke"){
    const rounds = (payload.stage_rounds ?? []).filter((round) => round.stage_id === stage.id);
    const players = (payload.stage_entries ?? []).filter((entry) => entry.stage_id === stage.id && entry.entrant_id && !entry.withdrawn);
    if(!rounds.length || !players.length) return false;
    const entered = new Set((payload.stroke_rounds ?? [])
      .filter((round) => round.stage_id === stage.id)
      .map((round) => `${round.entrant_id}:${round.round_key}`));
    return players.every((entry) => rounds.every((round) => entered.has(`${entry.entrant_id}:${round.round_key}`)));
  }
  const matches = (payload.bracket_state ?? []).filter((match) => match.stage_id === stage.id);
  return matches.length > 0
    && matches.every((match) => DECIDED_MATCH_STATUSES.has(match.status))
    && matches.some((match) => match.status === "played" || match.status === "forfeit");
}

// The stage the editor opens on: the one asked for when the edition has it,
// otherwise the last stage that has results, otherwise the first stage.
export function defaultStage(payload, preferredKey = ""){
  const stages = editableStages(payload);
  return stages.find((stage) => stage.stage_key === preferredKey)
    ?? [...stages].reverse().find((stage) => stageHasResults(payload, stage))
    ?? stages[0]
    ?? null;
}

// Why an edit to this edition and stage needs confirmation, or null when it is the
// current one. Seasons and events are not locked; this is the guard instead:
//   1. a newer edition of the same competition (and series) exists;
//   2. the edition is finished: an admin marked it complete (stroke-play events),
//      its champion is recorded, or its last stage holds every result (every
//      match decided, or every round of every active player);
//   3. a later stage of the same edition already has results.
export function settledEditionNotice({ editions = [], payload, stageId = null }){
  const edition = payload?.edition;
  if(!edition) return null;
  const noun = editionNoun(edition);
  const series = editionSeries(edition.edition_key);
  const newer = editions
    .filter((candidate) => candidate.edition_key !== edition.edition_key
      && editionSeries(candidate.edition_key) === series
      && candidate.ordinal > edition.ordinal)
    .sort((left, right) => right.ordinal - left.ordinal)[0];
  if(newer){
    return { kind:"past", message:`${edition.label} is a past ${noun}; ${newer.label} is the current one.` };
  }
  if(edition.completed_at){
    const date = actionDate(edition.completed_at);
    return { kind:"finished", message:`${edition.label} was marked complete${date ? ` on ${date}` : ""}.` };
  }
  const stages = editableStages(payload);
  const last = [...stages].reverse().find((stage) => stage.format !== "stroke" || (payload.stage_rounds ?? []).some((round) => round.stage_id === stage.id));
  if(edition.settings?.championship?.champion || (last && stageIsComplete(payload, last))){
    return { kind:"finished", message:`${edition.label} is finished: every result is in.` };
  }
  const stage = stages.find((candidate) => candidate.id === stageId);
  if(stage){
    const later = stages.find((candidate) => candidate.sort_order > stage.sort_order && stageHasResults(payload, candidate));
    if(later){
      return { kind:"past-stage", message:`${stage.label} is a past stage of ${edition.label}; ${later.label} already has results.` };
    }
  }
  return null;
}

export function settledConfirmPrompt(notice, action = "Save these changes"){
  return notice ? `${notice.message}\n\n${action} anyway?` : "";
}

function actionDate(value, locale = undefined){
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(locale, { dateStyle:"medium" });
}

// ---------------------------------------------------------------------------
// World Cup rosters: the Rosters tab of a World Cup year
// ---------------------------------------------------------------------------

const ROSTER_NAME_SORT = { sensitivity:"base", numeric:true };

// Each team of a year as the tab shows it: its stored flag, or the flag its
// name gives (years imported before flags were stored), and its players by
// their Discord member's server name and avatar where the member is known.
export function worldCupRosterTeams(rosters, { identities = new Map(), flagFor = () => "" } = {}){
  return (rosters ?? []).map((team) => ({
    id:team.id,
    name:team.name,
    flag:team.flag || flagFor(team.name) || "",
    players:(team.players ?? []).map((player) => {
      const identity = identities.get(player.entrant_id);
      return {
        entrantId:player.entrant_id,
        discordUserId:player.discord_user_id ?? "",
        name:identity?.member_display_name || player.display_name,
        username:identity?.member_username || "",
        avatar:identity?.avatar_url || "",
        known:Boolean(identity?.member_display_name),
      };
    }),
  }));
}

// The next team of a country in a year: "Japan 1", then "Japan 2", and so on.
export function nextWorldCupTeamName(teams, country){
  const base = String(country ?? "").trim();
  if(!base) return "";
  const prefix = base.toLowerCase();
  const numbers = (teams ?? []).map((team) => {
    const match = /^(.*\S)\s+(\d{1,2})$/.exec(String(team.name ?? "").trim());
    return match && match[1].toLowerCase() === prefix ? Number(match[2]) : 0;
  });
  return `${base} ${Math.max(0, ...numbers) + 1}`;
}

// Discord members already on a team of the year, by user ID, with their team.
export function worldCupRosterPlaces(teams){
  const places = new Map();
  (teams ?? []).forEach((team) => team.players.forEach((player) => {
    if(player.discordUserId) places.set(player.discordUserId, team.name);
  }));
  return places;
}

// What still stops a new team from being created.
export function worldCupTeamDraftErrors(draft, teams = []){
  const errors = [];
  if(!draft?.country || !draft?.flag) errors.push("Choose the team's country.");
  const players = (draft?.players ?? []).filter(Boolean);
  if(players.length < 2) errors.push("Choose both players.");
  else if(players[0].discord_user_id === players[1].discord_user_id) errors.push("Choose two different players.");
  const places = worldCupRosterPlaces(teams);
  players.forEach((player) => {
    const team = places.get(player.discord_user_id);
    if(team) errors.push(`${player.display_name} is already on ${team}.`);
  });
  return errors;
}

// The year after the latest World Cup year.
export function nextWorldCupYear(editions){
  const years = (editions ?? []).map((edition) => Number(edition.edition_key)).filter((year) => Number.isInteger(year) && year >= 2000);
  return years.length ? Math.max(...years) + 1 : null;
}

export function sortWorldCupCountries(countries){
  return [...(countries ?? [])].sort((left, right) => left.name.localeCompare(right.name, undefined, ROSTER_NAME_SORT));
}
