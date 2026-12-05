// Helpers shared by the workbook adapters.

import { asInteger, isBlank, nameKey, parseScore } from "../document.mjs";

// A formula that is nothing but a reference to one cell, optionally on
// another tab: F2, $K$5, Field!B1, 'S7 Setup'!$B$5.
export function plainReference(formula) {
  if (typeof formula !== "string") return null;
  const match = /^=?\s*(?:(?:'((?:[^']|'')+)'|([A-Za-z0-9_ ]+))!)?\$?([A-Z]{1,3})\$?([0-9]+)\s*$/.exec(formula);
  if (!match) return null;
  return {
    sheet: match[1] !== undefined ? match[1].replaceAll("''", "'") : match[2] ?? null,
    column: match[3],
    row: Number(match[4]),
  };
}

// Every cell reference in a formula, in order, with its tab when qualified.
export function referencesIn(formula) {
  const references = [];
  if (typeof formula !== "string") return references;
  const pattern = /(?:(?:'((?:[^']|'')+)'|([A-Za-z0-9_]+))!)?\$?([A-Z]{1,3})\$?([0-9]+)(?![A-Za-z0-9_(])/g;
  const withoutStrings = formula.replace(/"(?:[^"]|"")*"/g, (text) => " ".repeat(text.length));
  for (const match of withoutStrings.matchAll(pattern)) {
    const before = match.index > 0 ? withoutStrings[match.index - 1] : "";
    if (/[A-Za-z0-9_.]/.test(before)) continue;
    references.push({
      sheet: match[1] !== undefined ? match[1].replaceAll("''", "'") : match[2] ?? null,
      column: match[3],
      row: Number(match[4]),
    });
  }
  return references;
}

export function isByeName(value) {
  return !isBlank(value) && nameKey(value) === "bye";
}

// Reads a pair of match-score cells. F and W typed into score cells become an
// explicit forfeit by the side marked F (or the side opposite a lone W).
export function readMatchScores(aValue, bValue) {
  const a = parseScore(aValue);
  const b = parseScore(bValue);
  const result = {
    scoreA: a.score,
    scoreB: b.score,
    scoreAText: a.text,
    scoreBText: b.text,
    outcome: "normal",
    forfeitSide: null,
  };
  const aText = a.text?.toUpperCase() ?? "";
  const bText = b.text?.toUpperCase() ?? "";
  if (aText === "F" && bText !== "F") {
    result.outcome = "forfeit";
    result.forfeitSide = "a";
  } else if (bText === "F" && aText !== "F") {
    result.outcome = "forfeit";
    result.forfeitSide = "b";
  } else if (aText === "W" && bText === "") {
    result.outcome = "forfeit";
    result.forfeitSide = "b";
  } else if (bText === "W" && aText === "") {
    result.outcome = "forfeit";
    result.forfeitSide = "a";
  }
  return result;
}

// Places a named player in a stage: makes sure the entrant exists and has a
// stage entry, and records the spelling this tab uses when it differs from
// the entrant's edition name.
export function appear(document, edition, stage, name, { discordId = null, seed = null, slot = null, groupKey = null, team = null, details = null, entrantDetails = null } = {}) {
  const shown = String(name).trim();
  const key = document.entrant(edition, shown, { discordId, details: entrantDetails });
  const entryKey = `entrant:${key}`;
  if (!document.hasStageEntry(stage, entryKey)) {
    const entrant = document.find("entrant", `${edition.competition_key}/${edition.edition_key}/${key}`);
    document.stageEntry(stage, {
      entrant: key,
      team,
      seed,
      slot,
      groupKey,
      displayName: entrant.display_name === shown ? null : shown,
      details: details ?? {},
    });
  }
  return key;
}

// Works out what a bracket slot holds from its cell: a typed name, a bye, or
// a formula pointing at a field cell or at the winner or loser cell of an
// earlier match row.
//
// `links` maps a referenced tab and column to what it means:
//   { sheet: null | "Tab", column: "T", outcome: "winner" | "loser", stage_key, matchKeyForRow }
// Any other single-cell reference is read as a direct entrant by its value.
export function bracketSide(sheet, ref, { links = [], resolveEntrant, allowEmpty = true }) {
  const value = sheet.value(ref);
  const formula = sheet.formula(ref);
  const target = formula === null ? null : plainReference(formula) ?? referencesIn(formula)[0] ?? null;
  if (target) {
    const link = links.find((candidate) =>
      candidate.column === target.column && (candidate.sheet ?? null) === (target.sheet ?? null));
    if (link) {
      const matchKey = link.matchKeyForRow(target.row);
      if (matchKey !== null && matchKey !== undefined) {
        return { from: { stage_key: link.stage_key, match_key: String(matchKey) }, outcome: link.outcome };
      }
    }
  }
  if (isBlank(value)) {
    if (allowEmpty) return null;
    throw new Error(`${sheet.name}!${ref} has no player.`);
  }
  if (isByeName(value)) return { bye: true };
  return { entrant: resolveEntrant(String(value)) };
}

export function integerOrWarn(document, sheet, ref) {
  const value = sheet.value(ref);
  if (isBlank(value)) return null;
  const number = asInteger(value);
  if (number === null) document.warn(`${sheet.name}!${ref}: "${value}" is not a whole number and was not imported.`);
  return number;
}

export function range(from, to) {
  const values = [];
  for (let value = from; value <= to; value += 1) values.push(value);
  return values;
}
