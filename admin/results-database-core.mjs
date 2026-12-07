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
  };
}

export function editorSearch({ competition, edition, stage }){
  const params = new URLSearchParams({ competition });
  if(edition) params.set("edition", edition);
  if(stage) params.set("stage", stage);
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
  if(isConflictError(error)) return "Someone changed this since you loaded it. Reload to see the latest values, then enter your change again.";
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

function sideName(match, side, entrants, teams, bracket){
  const state = bracket.get(match.id);
  const entrantId = match[`${side}_entrant_id`] ?? state?.[`${side}_entrant_id`] ?? null;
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
  const matchIds = new Set(matches.map((match) => match.id));
  const stageGames = (payload.match_games ?? []).filter((game) => matchIds.has(game.match_id));
  const gamesByMatch = new Map();
  stageGames.forEach((game) => {
    if(!gamesByMatch.has(game.match_id)) gamesByMatch.set(game.match_id, []);
    gamesByMatch.get(game.match_id).push(game);
  });
  const columns = gameColumns(stageGames, scoring, extraGames, payload.edition?.competition_key, stage.stage_key, retainedColumns);
  const canEdit = payload.edition?.can_edit !== false;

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

export function matchRows(model){
  return (model?.groups ?? []).flatMap((group) => group.sections.flatMap((section) => section.matches));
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
        name:entry.display_name || entrant?.display_name || "",
        teamName:teamId ? teams.get(teamId)?.name ?? "" : "",
        slot:entry.slot,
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
  return { stage, rounds, groups, players, hasTeams:players.some((player) => player.teamName) };
}

// Cells whose typed value differs from what was loaded, as the RPC expects
// them. Each draft carries the version seen when the user first typed.
export function strokeChanges(model, edits){
  const changes = [];
  const errors = [];
  for(const [key, { text, version }] of edits){
    const separator = key.indexOf(":");
    const entrantId = Number(key.slice(0, separator));
    const roundKey = key.slice(separator + 1);
    const player = model.players.find((candidate) => candidate.entrantId === entrantId);
    const cell = player?.cells[roundKey];
    if(!cell){
      errors.push("This round is no longer present. Reload before editing.");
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
  stage_entry_added:"Player added",
  edition_status:"Status",
  edition_completion:"Completion",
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

// The Mark complete / Reopen control for a stroke-play event or season. The
// database decides readiness (results_admin_edition returns edition.completion);
// this only shapes it for the page. Null when the edition cannot be marked.
export function completionControl(edition){
  if(!edition?.completion?.eligible) return null;
  if(edition.completed_at){
    return { action:"reopen", label:"Reopen", enabled:true, hint:"Marked complete. Reopen it if it is still being played." };
  }
  return {
    action:"complete",
    label:"Mark complete",
    enabled:edition.completion.ready === true,
    hint:edition.completion.ready ? "Every stage has scores and the last round has been played." : edition.completion.reason ?? "",
  };
}
