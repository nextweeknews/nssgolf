// The importer's intermediate form: the raw-input rows one workbook produces,
// keyed by natural keys only (no database ids), plus the list of sheet cells
// whose formula results the database has to reproduce.

import { columnIndex, splitRef } from "./xlsx.mjs";

// Case-folded, whitespace-collapsed name: the natural key of an entrant or
// team inside one edition. The sheets' own lookups are case-insensitive.
export function nameKey(name) {
  return String(name ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

export function slug(text) {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isBlank(value) {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

// A whole number typed into a cell, or null. Sheets exports whole numbers as
// floats (2.0), and The Noptational writes over-par scores as "(+)1".
export function asInteger(value) {
  if (isBlank(value)) return null;
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  const text = String(value).trim();
  const overPar = /^\(\+\)\s*([0-9]+)$/.exec(text);
  if (overPar) return Number(overPar[1]);
  if (/^[+-]?[0-9]+(\.0+)?$/.test(text)) return Number.parseInt(text, 10);
  return null;
}

// Splits a score cell into its integer and any literal text (F, W, -).
export function parseScore(value) {
  if (isBlank(value)) return { score: null, text: null };
  const score = asInteger(value);
  if (score !== null) return { score, text: null };
  return { score: null, text: String(value).trim() };
}

export function asDiscordId(value) {
  if (isBlank(value)) return null;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  const text = String(value).trim();
  return /^[0-9]{5,25}$/.test(text) ? text : null;
}

// Google Sheets date serial (days since 1899-12-30) to an ISO timestamp.
export function serialToIso(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return isBlank(value) ? null : String(value);
  return new Date(Math.round((value - 25569) * 86400 * 1000)).toISOString();
}

function inRange(ref, range) {
  const cell = splitRef(ref);
  const [start, end = start] = range.split(":");
  const from = /^([A-Z]+)([0-9]*)$/.exec(start);
  const to = /^([A-Z]+)([0-9]*)$/.exec(end);
  if (!from || !to) throw new Error(`Bad range: ${range}`);
  const column = columnIndex(cell.column);
  if (column < columnIndex(from[1]) || column > columnIndex(to[1])) return false;
  if (from[2] && cell.row < Number(from[2])) return false;
  if (to[2] && cell.row > Number(to[2])) return false;
  return true;
}

export class ResultsDocument {
  constructor(adapterKey) {
    this.adapter = adapterKey;
    this.competitions = [];
    this.editions = [];
    this.stages = [];
    this.stageRounds = [];
    this.teams = [];
    this.entrants = [];
    this.stageEntries = [];
    this.matches = [];
    this.matchGames = [];
    this.strokeRounds = [];
    this.archivedRankings = [];
    this.expectations = [];
    this.explanations = [];
    this.importedTabs = [];
    this.skippedTabs = [];
    this.warnings = [];
    this.index = new Map();
  }

  warn(message) {
    this.warnings.push(message);
  }

  remember(kind, key, row) {
    this.index.set(`${kind}|${key}`, row);
    return row;
  }

  find(kind, key) {
    return this.index.get(`${kind}|${key}`);
  }

  competition({ key, name, kind, routePath = null, sortOrder = 0 }) {
    const existing = this.find("competition", key);
    if (existing) return key;
    this.competitions.push(this.remember("competition", key, {
      competition_key: key,
      display_name: name,
      kind,
      route_path: routePath,
      sort_order: sortOrder,
    }));
    return key;
  }

  edition(competitionKey, { key, label, ordinal, status = "draft", settings = {} }) {
    const ref = { competition_key: competitionKey, edition_key: key };
    if (!this.find("edition", `${competitionKey}/${key}`)) {
      this.editions.push(this.remember("edition", `${competitionKey}/${key}`, {
        ...ref,
        label,
        ordinal,
        status,
        settings,
      }));
    }
    return ref;
  }

  stage(edition, { key, label, format, sortOrder = 0, rules = {} }) {
    const ref = { ...edition, stage_key: key };
    const id = `${edition.competition_key}/${edition.edition_key}/${key}`;
    if (this.find("stage", id)) throw new Error(`Stage ${id} was added twice.`);
    this.stages.push(this.remember("stage", id, { ...ref, label, format, sort_order: sortOrder, rules }));
    return ref;
  }

  stageRound(stage, { key, group = null, order, label }) {
    this.stageRounds.push({ ...stage, round_key: key, round_group: group, round_order: order, label });
  }

  team(edition, name, { sortOrder = 0, details = {} } = {}) {
    const teamKey = nameKey(name);
    if (!teamKey) throw new Error("A team needs a name.");
    const id = `${edition.competition_key}/${edition.edition_key}/${teamKey}`;
    if (!this.find("team", id)) {
      this.teams.push(this.remember("team", id, {
        ...edition,
        team_key: teamKey,
        name: String(name).trim(),
        sort_order: sortOrder,
        details,
      }));
    }
    return teamKey;
  }

  // Adds an entrant, or merges into the one already known by the same
  // case-folded name in this edition. The first spelling seen is kept as the
  // edition display name.
  entrant(edition, displayName, { discordId = null, team = null, seed = null, sortOrder = null, details = null } = {}) {
    const key = nameKey(displayName);
    if (!key) throw new Error("An entrant needs a name.");
    const scope = `${edition.competition_key}/${edition.edition_key}`;
    let row = this.find("entrant", `${scope}/${key}`);
    if (!row) {
      row = this.remember("entrant", `${scope}/${key}`, {
        ...edition,
        name_key: key,
        display_name: String(displayName).trim(),
        discord_user_id: null,
        team_key: null,
        seed: null,
        sort_order: this.entrants.filter((entrant) =>
          entrant.competition_key === edition.competition_key && entrant.edition_key === edition.edition_key).length + 1,
        details: {},
      });
      this.entrants.push(row);
    }
    if (discordId) {
      if (row.discord_user_id && row.discord_user_id !== discordId) {
        this.warn(`Entrant "${row.display_name}" in ${scope} has two different Discord IDs; kept the first.`);
      } else if (!row.discord_user_id) {
        const holder = this.find("discord", `${scope}/${discordId}`);
        if (holder && holder !== row) {
          this.warn(`Discord ID of "${row.display_name}" in ${scope} already belongs to "${holder.display_name}"; left unlinked.`);
        } else {
          row.discord_user_id = discordId;
          this.remember("discord", `${scope}/${discordId}`, row);
        }
      }
    }
    if (team && !row.team_key) row.team_key = team;
    if (seed !== null && row.seed === null) row.seed = seed;
    if (sortOrder !== null) row.sort_order = sortOrder;
    if (details) row.details = { ...row.details, ...details };
    return key;
  }

  hasEntrant(edition, name) {
    return Boolean(this.find("entrant", `${edition.competition_key}/${edition.edition_key}/${nameKey(name)}`));
  }

  entrantRow(edition, key) {
    return this.find("entrant", `${edition.competition_key}/${edition.edition_key}/${key}`);
  }

  stageEntryRow(stage, entryKey) {
    return this.find("entry", `${stage.competition_key}/${stage.edition_key}/${stage.stage_key}/${entryKey}`);
  }

  // Attaches a Discord ID from a lookup tab to the entrant of that name. A
  // name on the lookup tab that never appears in the results is left out.
  linkDiscordId(edition, name, discordId) {
    if (!this.hasEntrant(edition, name)) return null;
    return this.entrant(edition, name, { discordId });
  }

  // Adds details to an entrant found by name or, failing that, by Discord ID
  // (the same player spelled differently on another tab, recorded as an
  // alias). Creates the entrant when neither matches.
  annotateEntrant(edition, name, { discordId = null, details = null } = {}) {
    const scope = `${edition.competition_key}/${edition.edition_key}`;
    const key = nameKey(name);
    const byName = this.find("entrant", `${scope}/${key}`);
    const byDiscord = discordId ? this.find("discord", `${scope}/${discordId}`) : null;
    if (!byName && byDiscord) {
      const aliases = new Set(byDiscord.details.aliases ?? []);
      aliases.add(String(name).trim());
      byDiscord.details = { ...byDiscord.details, ...(details ?? {}), aliases: [...aliases] };
      return byDiscord.name_key;
    }
    return this.entrant(edition, name, { discordId, details });
  }

  stageEntry(stage, {
    entryKey,
    entrant = null,
    team = null,
    from = null,
    groupKey = null,
    seed = null,
    slot = null,
    displayName = null,
    withdrawn = false,
    typedPoints = null,
    typedDiff = null,
    typedRecord = null,
    details = {},
  }) {
    const key = entryKey ?? (entrant ? `entrant:${entrant}` : `team:${team}`);
    const id = `${stage.competition_key}/${stage.edition_key}/${stage.stage_key}/${key}`;
    if (this.find("entry", id)) throw new Error(`Stage entry ${id} was added twice.`);
    this.stageEntries.push(this.remember("entry", id, {
      ...stage,
      entry_key: key,
      entrant,
      team,
      from,
      group_key: groupKey,
      seed,
      slot,
      display_name: displayName,
      withdrawn,
      typed_points: typedPoints,
      typed_diff: typedDiff,
      typed_record: typedRecord,
      details,
    }));
    return key;
  }

  hasStageEntry(stage, entryKey) {
    return Boolean(this.find("entry", `${stage.competition_key}/${stage.edition_key}/${stage.stage_key}/${entryKey}`));
  }

  // A side is { entrant }, { team }, { bye: true }, { from: { stage_key,
  // match_key }, outcome: "winner" | "loser" }, or null for an empty slot.
  match(stage, {
    key,
    sortOrder,
    number = null,
    round = null,
    groupKey = null,
    week = null,
    a = null,
    b = null,
    scoreA = null,
    scoreB = null,
    scoreAText = null,
    scoreBText = null,
    outcome = "normal",
    forfeitSide = null,
    winnerOverride = null,
    notes = null,
    details = {},
  }) {
    const id = `${stage.competition_key}/${stage.edition_key}/${stage.stage_key}/${key}`;
    if (this.find("match", id)) throw new Error(`Match ${id} was added twice.`);
    this.matches.push(this.remember("match", id, {
      ...stage,
      match_key: String(key),
      sort_order: sortOrder,
      match_number: number,
      round_code: round,
      group_key: groupKey,
      week,
      a,
      b,
      score_a: scoreA,
      score_b: scoreB,
      score_a_text: scoreAText,
      score_b_text: scoreBText,
      outcome,
      forfeit_side: forfeitSide,
      winner_override: winnerOverride,
      notes,
      details,
    }));
    return String(key);
  }

  game(stage, matchKey, { kind = "round", number, a, b }) {
    const left = parseScore(a);
    const right = parseScore(b);
    if (left.score === null && right.score === null && left.text === null && right.text === null) return;
    this.matchGames.push({
      ...stage,
      match_key: String(matchKey),
      kind,
      game_number: number,
      score_a: left.score,
      score_b: right.score,
      score_a_text: left.text,
      score_b_text: right.text,
    });
  }

  strokeRound(stage, entrant, roundKey, score) {
    this.strokeRounds.push({ ...stage, entrant, round_key: roundKey, score });
  }

  archivedRanking(competitionKey, row) {
    this.archivedRankings.push({ competition_key: competitionKey, ...row });
  }

  // Records that the sheet shows `expected` in `cell`, and how to ask the
  // database for the same value.
  expect(tab, cell, expected, query) {
    this.expectations.push({ tab, cell, expected: isBlank(expected) ? null : expected, ...query });
  }

  // Declares why formula cells in a range are not compared (helper columns,
  // presentation lookups, or a calculation that is out of scope).
  explain(tab, range, reason) {
    this.explanations.push({ tab, range, reason });
  }

  importedTab(tab) {
    if (!this.importedTabs.includes(tab)) this.importedTabs.push(tab);
  }

  skippedTab(tab, reason) {
    this.skippedTabs.push({ tab, reason });
  }

  explanationFor(tab, ref) {
    return this.explanations.find((entry) => entry.tab === tab && inRange(ref, entry.range))?.reason ?? null;
  }

  counts() {
    return {
      competitions: this.competitions.length,
      editions: this.editions.length,
      stages: this.stages.length,
      stage_rounds: this.stageRounds.length,
      teams: this.teams.length,
      entrants: this.entrants.length,
      stage_entries: this.stageEntries.length,
      matches: this.matches.length,
      match_games: this.matchGames.length,
      stroke_rounds: this.strokeRounds.length,
      archived_rankings: this.archivedRankings.length,
      expectations: this.expectations.length,
    };
  }

  toJSON() {
    const { index, ...rest } = this;
    return rest;
  }
}

// Rewrites every competition key, so synthetic fixtures can be loaded beside
// real data and removed again without touching it.
export function prefixCompetitionKeys(document, prefix) {
  const rename = (row) => {
    if (row && typeof row === "object" && typeof row.competition_key === "string") {
      row.competition_key = `${prefix}${row.competition_key}`;
    }
  };
  for (const list of [
    document.competitions,
    document.editions,
    document.stages,
    document.stageRounds,
    document.teams,
    document.entrants,
    document.stageEntries,
    document.matches,
    document.matchGames,
    document.strokeRounds,
    document.archivedRankings,
    document.expectations,
  ]) {
    list.forEach(rename);
  }
  return document;
}
