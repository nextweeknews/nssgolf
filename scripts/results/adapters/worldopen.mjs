// World Open workbook: sign-ups, one results tab with every round side by
// side, and "Helper Round N" tabs that hold the typed draw for each round.
//
// A match cell on the results tab points at a helper tab, whose pairing is
// WRAPROWS(VLOOKUP(draw number, field)): match i plays the field entries the
// 2i-1th and 2ith draw numbers name. Each field entry is itself a cell on the
// results tab: a signed-up player, a player typed straight into a later
// round, or the winner cell of an earlier match. The adapter follows those
// references, so a pairing is stored as a link to the match that feeds it.

import { ResultsDocument, asDiscordId, isBlank, serialToIso } from "../document.mjs";
import { splitRef } from "../xlsx.mjs";
import { appear, isByeName, plainReference, readMatchScores, referencesIn } from "./common.mjs";

export const key = "worldopen";

const ROUNDS = [
  { code: "R1", a: "C", scoreA: "D", b: "E", scoreB: "F", winner: "H" },
  { code: "R2", a: "J", scoreA: "K", b: "L", scoreB: "M", winner: "O" },
  { code: "R32", a: "Q", scoreA: "R", b: "S", scoreB: "T", winner: "V" },
  { code: "R16", a: "X", scoreA: "Y", b: "Z", scoreB: "AA", winner: "AC" },
  { code: "QF", a: "AE", scoreA: "AF", b: "AG", scoreB: "AH", winner: "AJ" },
  { code: "SF", a: "AL", scoreA: "AM", b: "AN", scoreB: "AO", winner: "AQ" },
  { code: "F", a: "AS", scoreA: "AT", b: "AU", scoreB: "AV", winner: "AX" },
];

function findTab(workbook, pattern) {
  return workbook.sheetNames().find((candidate) => pattern.test(candidate)) ?? null;
}

export function build(workbook) {
  const document = new ResultsDocument(key);
  const resultsTab = findTab(workbook, /Results$/i);
  if (!resultsTab) throw new Error("The World Open workbook has no Results tab.");
  const year = /([0-9]{4})/.exec(resultsTab)?.[1] ?? "2026";
  const signupsTab = findTab(workbook, /Sign-ups$/i);

  const competition = document.competition({
    key: "worldopen",
    name: "World Open",
    kind: "tournament",
    routePath: "/worldopen/",
    sortOrder: 40,
  });
  const edition = document.edition(competition, { key: year, label: year, ordinal: Number(year) });
  const results = workbook.sheet(resultsTab);
  document.importedTab(resultsTab);

  // "First to N" labels sit in row 1 above a round's columns.
  const firstTo = {};
  for (const round of ROUNDS) {
    for (const column of [round.a, round.scoreA, round.b, round.scoreB]) {
      const target = /First to\s*([0-9]+)/i.exec(results.text(`${column}1`) ?? "")?.[1];
      if (target) firstTo[round.code] = Number(target);
    }
  }
  // Winner formulas: a bye passes the other player through, otherwise both
  // scores are needed and a level score goes to the second player.
  const stage = document.stage(edition, {
    key: "bracket",
    label: "Bracket",
    format: "bracket",
    sortOrder: 1,
    rules: {
      score_required: "both", tie_winner: "b", first_to: firstTo,
      draw_released: {
        R1: /^yes$/i.test(results.text("F1")?.trim() || ""),
        R2: /^yes$/i.test(results.text("M1")?.trim() || ""),
      },
    },
  });

  if (signupsTab) {
    const signups = workbook.sheet(signupsTab);
    document.importedTab(signupsTab);
    for (let row = 2; row <= signups.lastRowInColumn("B", 2); row += 1) {
      const name = signups.value(`B${row}`);
      if (isBlank(name)) continue;
      document.entrant(edition, String(name), {
        details: {
          signup: {
            submitted_at: serialToIso(signups.value(`A${row}`)),
            time_zone: signups.text(`C${row}`) || null,
          },
        },
      });
    }
  }

  // Initial field, in sign-up order.
  for (let row = 2; row <= results.lastRowInColumn("A", 2); row += 1) {
    const name = results.value(`A${row}`);
    if (isBlank(name)) continue;
    const entrant = appear(document, edition, stage, String(name), { slot: row - 1 });
    if (results.isFormula(`A${row}`)) {
      document.expect(resultsTab, `A${row}`, name, {
        source: "raw_entry", ...stage, entry_key: `entrant:${entrant}`, field: "name",
      });
    }
  }

  // The field column is filled down past the last sign-up: those formulas
  // point at empty sign-up rows and show nothing.
  const emptyFieldRows = results.formulaCells()
    .filter((ref) => /^A[0-9]+$/.test(ref) && isBlank(results.value(ref)))
    .map((ref) => Number(ref.slice(1)));
  if (emptyFieldRows.length > 0) {
    document.explain(resultsTab, `A${Math.min(...emptyFieldRows)}:A${Math.max(...emptyFieldRows)}`,
      "field list filled down past the last sign-up: the sign-up row it points at is empty");
  }

  // Which match each winner cell belongs to, read from its own formula.
  const lastBracketRow = (column) => results.lastRowInColumn(column, 2, { includeFormulas: true });
  const matchRows = ROUNDS.map((round) => {
    const rows = [];
    const last = Math.max(lastBracketRow(round.a), lastBracketRow(round.b));
    for (let row = 2; row <= last; row += 1) {
      if (isBlank(results.value(`${round.a}${row}`)) && isBlank(results.value(`${round.b}${row}`))
        && !results.isFormula(`${round.a}${row}`) && !results.isFormula(`${round.b}${row}`)) continue;
      rows.push(row);
    }
    return rows;
  });
  const matchKey = (round, row) => `${round.code.toLowerCase()}-${row - 1}`;
  const winnerCells = new Map();
  ROUNDS.forEach((round, index) => {
    const last = lastBracketRow(round.winner);
    for (let row = 2; row <= last; row += 1) {
      const formula = results.formula(`${round.winner}${row}`);
      if (formula === null) continue;
      const scoreCell = referencesIn(formula).find((ref) => ref.sheet === null && ref.column === round.scoreA);
      if (scoreCell && matchRows[index].includes(scoreCell.row)) {
        winnerCells.set(`${round.winner}${row}`, { round, row: scoreCell.row });
      }
    }
  });

  // Follows a cell to what it finally names: an earlier match's winner, a
  // typed player, a bye, or nothing yet.
  const resolve = (tab, ref, depth = 0) => {
    if (depth > 8 || !workbook.has(tab)) return null;
    const sheet = workbook.sheet(tab);
    if (tab === resultsTab && winnerCells.has(ref)) {
      const source = winnerCells.get(ref);
      return { from: { stage_key: stage.stage_key, match_key: matchKey(source.round, source.row) }, outcome: "winner" };
    }
    const formula = sheet.formula(ref);
    const target = formula === null ? null : plainReference(formula);
    if (target) return resolve(target.sheet ?? tab, `${target.column}${target.row}`, depth + 1);

    const cell = splitRef(ref);
    if (/^Helper/i.test(tab) && (cell.column === "G" || cell.column === "H")) {
      // The pairing spill: find the WRAPROWS cell and its source range.
      const anchorRef = sheet.formulaCells().find((candidate) => /WRAPROWS/i.test(sheet.formula(candidate)));
      if (!anchorRef) return null;
      const anchor = splitRef(anchorRef);
      const source = /WRAPROWS\(\s*\$?([A-Z]+)\$?([0-9]+)/i.exec(sheet.formula(anchorRef));
      if (!source) return null;
      const position = (cell.row - anchor.row) * 2 + (cell.column === "G" ? 0 : 1);
      const drawRow = Number(source[2]) + position;
      const draw = sheet.value(`D${drawRow}`);
      if (typeof draw !== "number") return null;
      // VLOOKUP on the index column: the entry numbered `draw`.
      let fieldRow = null;
      for (let row = 1; row <= sheet.lastRowInColumn("A", 1); row += 1) {
        const index = sheet.value(`A${row}`);
        if (typeof index === "number" && index <= draw) fieldRow = row;
      }
      return fieldRow === null ? null : resolve(tab, `B${fieldRow}`, depth + 1);
    }

    const value = sheet.value(ref);
    if (isBlank(value)) return null;
    if (isByeName(value)) return { bye: true };
    const enters = tab === resultsTab ? ROUNDS.find((round, index) => index > 0 && ROUNDS[index - 1].winner === cell.column) : null;
    return {
      entrant: appear(document, edition, stage, String(value), enters ? { details: { enters_at: enters.code, field_order: cell.row - 1 } } : {}),
    };
  };

  let number = 0;
  ROUNDS.forEach((round, index) => {
    for (const row of matchRows[index]) {
      number += 1;
      const scores = readMatchScores(results.value(`${round.scoreA}${row}`), results.value(`${round.scoreB}${row}`));
      const id = document.match(stage, {
        key: matchKey(round, row),
        sortOrder: number,
        number,
        round: round.code,
        a: resolve(resultsTab, `${round.a}${row}`),
        b: resolve(resultsTab, `${round.b}${row}`),
        ...scores,
      });
      const query = { source: "bracket", ...stage, match_key: id, bye_label: "bye" };
      for (const [column, field] of [[round.a, "a_name"], [round.b, "b_name"]]) {
        if (results.isFormula(`${column}${row}`)) {
          document.expect(resultsTab, `${column}${row}`, results.value(`${column}${row}`), { ...query, field });
        }
      }
    }
  });
  for (const [ref, source] of winnerCells) {
    document.expect(resultsTab, ref, results.value(ref), {
      source: "bracket", ...stage, match_key: matchKey(source.round, source.row), field: "winner_name", bye_label: "bye",
    });
  }

  const idsTab = findTab(workbook, /^Discord IDs$/i);
  if (idsTab) {
    const ids = workbook.sheet(idsTab);
    document.importedTab(idsTab);
    for (let row = 1; row <= ids.lastRowInColumn("A", 1); row += 1) {
      const name = ids.value(`A${row}`);
      const discordId = asDiscordId(ids.value(`B${row}`));
      if (isBlank(name) || !discordId) continue;
      document.linkDiscordId(edition, String(name), discordId);
    }
  }

  for (const tab of workbook.sheetNames().filter((name) => /^Helper/i.test(name))) {
    document.skippedTab(tab, "pairing helper: its draw numbers are read to work out who plays whom, and the pairings are stored as match links");
  }

  return document;
}
