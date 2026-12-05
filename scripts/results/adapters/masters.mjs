// World Golf Masters workbook: Qualifiers, Bracket and Discord IDs tabs.

import { ResultsDocument, asDiscordId, isBlank } from "../document.mjs";
import { appear, bracketSide, integerOrWarn, readMatchScores } from "./common.mjs";

export const key = "masters";

const QUALIFIER_ROUNDS = [["K", "P"], ["L", "Q"], ["M", "R"]];
const BRACKET_ROUNDS = [["C", "K"], ["D", "L"], ["E", "M"], ["F", "N"], ["G", "O"]];

export function build(workbook) {
  const document = new ResultsDocument(key);
  const competition = document.competition({
    key: "masters",
    name: "World Golf Masters",
    kind: "tournament",
    routePath: "/masters.html",
    sortOrder: 70,
  });
  const edition = document.edition(competition, { key: "2026", label: "2026", ordinal: 2026 });
  // The winner formulas are IF(AND(a="",b=""),"",IF(a>b,p1,p2)): one score is
  // enough, a blank counts as 0, and a level score goes to player 2.
  const rules = { score_required: "either", tie_winner: "b" };
  const qualifiers = document.stage(edition, {
    key: "qualifiers", label: "Qualifiers", format: "bracket", sortOrder: 1, rules,
  });
  const bracket = document.stage(edition, {
    key: "bracket", label: "Bracket", format: "bracket", sortOrder: 2, rules,
  });

  const qualifierSheet = workbook.sheet("Qualifiers");
  const bracketSheet = workbook.sheet("Bracket");
  document.importedTab("Qualifiers");
  document.importedTab("Bracket");

  // Qualifier field: column F in seed order, with an optional ID in column E.
  for (let row = 2; row <= qualifierSheet.lastRowInColumn("F", 2); row += 1) {
    const name = qualifierSheet.value(`F${row}`);
    if (isBlank(name)) continue;
    appear(document, edition, qualifiers, name, {
      discordId: asDiscordId(qualifierSheet.value(`E${row}`)),
      seed: row - 1,
      slot: row - 1,
    });
  }

  const lastQualifierMatch = qualifierSheet.lastRowInColumn("H", 2);
  for (let row = 2; row <= lastQualifierMatch; row += 1) {
    const number = integerOrWarn(document, qualifierSheet, `H${row}`);
    if (number === null) continue;
    const links = [{
      sheet: null, column: "T", outcome: "winner", stage_key: "qualifiers",
      matchKeyForRow: (target) => integerOrWarn(document, qualifierSheet, `H${target}`),
    }];
    const resolveEntrant = (name) => appear(document, edition, qualifiers, name);
    const scores = readMatchScores(qualifierSheet.value(`N${row}`), qualifierSheet.value(`S${row}`));
    const matchKey = document.match(qualifiers, {
      key: number,
      sortOrder: row - 1,
      number,
      round: qualifierSheet.text(`I${row}`) || null,
      a: bracketSide(qualifierSheet, `J${row}`, { links, resolveEntrant }),
      b: bracketSide(qualifierSheet, `O${row}`, { links, resolveEntrant }),
      ...scores,
    });
    QUALIFIER_ROUNDS.forEach(([a, b], index) => {
      document.game(qualifiers, matchKey, {
        number: index + 1, a: qualifierSheet.value(`${a}${row}`), b: qualifierSheet.value(`${b}${row}`),
      });
    });
    const query = { source: "bracket", ...qualifiers, match_key: matchKey };
    if (qualifierSheet.isFormula(`J${row}`)) document.expect("Qualifiers", `J${row}`, qualifierSheet.value(`J${row}`), { ...query, field: "a_name" });
    if (qualifierSheet.isFormula(`O${row}`)) document.expect("Qualifiers", `O${row}`, qualifierSheet.value(`O${row}`), { ...query, field: "b_name" });
    if (qualifierSheet.isFormula(`T${row}`)) document.expect("Qualifiers", `T${row}`, qualifierSheet.value(`T${row}`), { ...query, field: "winner_name" });
  }

  // Main bracket: 15 rows, later rounds point at the Winner column.
  const lastBracketMatch = bracketSheet.lastRowInColumn("A", 2);
  for (let row = 2; row <= lastBracketMatch; row += 1) {
    if (isBlank(bracketSheet.value(`A${row}`))) continue;
    const links = [{
      sheet: null, column: "R", outcome: "winner", stage_key: "bracket",
      matchKeyForRow: (target) => target - 1,
    }];
    const resolveEntrant = (name) => appear(document, edition, bracket, name);
    const scores = readMatchScores(bracketSheet.value(`I${row}`), bracketSheet.value(`Q${row}`));
    const matchKey = document.match(bracket, {
      key: row - 1,
      sortOrder: row - 1,
      number: row - 1,
      round: bracketSheet.text(`A${row}`) || null,
      a: bracketSide(bracketSheet, `B${row}`, { links, resolveEntrant }),
      b: bracketSide(bracketSheet, `J${row}`, { links, resolveEntrant }),
      ...scores,
    });
    BRACKET_ROUNDS.forEach(([a, b], index) => {
      document.game(bracket, matchKey, {
        number: index + 1, a: bracketSheet.value(`${a}${row}`), b: bracketSheet.value(`${b}${row}`),
      });
    });
    document.game(bracket, matchKey, {
      kind: "sudden_death", number: 1, a: bracketSheet.value(`H${row}`), b: bracketSheet.value(`P${row}`),
    });
    const query = { source: "bracket", ...bracket, match_key: matchKey };
    if (bracketSheet.isFormula(`B${row}`)) document.expect("Bracket", `B${row}`, bracketSheet.value(`B${row}`), { ...query, field: "a_name" });
    if (bracketSheet.isFormula(`J${row}`)) document.expect("Bracket", `J${row}`, bracketSheet.value(`J${row}`), { ...query, field: "b_name" });
    if (bracketSheet.isFormula(`R${row}`)) document.expect("Bracket", `R${row}`, bracketSheet.value(`R${row}`), { ...query, field: "winner_name" });
  }

  // Discord IDs for the bracket names, then the qualification list, which may
  // spell a player differently and is matched to the bracket by Discord ID.
  if (workbook.has("Discord IDs")) {
    const ids = workbook.sheet("Discord IDs");
    document.importedTab("Discord IDs");
    for (let row = 1; row <= ids.lastRowInColumn("A", 1); row += 1) {
      const name = ids.value(`A${row}`);
      const discordId = asDiscordId(ids.value(`B${row}`));
      if (isBlank(name) || !discordId) continue;
      document.linkDiscordId(edition, String(name), discordId);
    }
  }
  for (let row = 2; row <= qualifierSheet.lastRowInColumn("B", 2); row += 1) {
    const name = qualifierSheet.value(`B${row}`);
    if (isBlank(name)) continue;
    document.annotateEntrant(edition, String(name), {
      discordId: asDiscordId(qualifierSheet.value(`A${row}`)),
      details: { qualification_order: row, qualification: qualifierSheet.text(`C${row}`) || null, qualification_list_name: String(name).trim() },
    });
  }

  return document;
}
