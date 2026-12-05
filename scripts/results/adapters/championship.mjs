// World Championship workbook: Field (seed, name, Discord ID) and Bracket.

import { ResultsDocument, asDiscordId, isBlank } from "../document.mjs";
import { appear, bracketSide, integerOrWarn, readMatchScores } from "./common.mjs";

export const key = "championship";

const PLAYER_ONE_ROUNDS = ["F", "G", "H", "I", "J", "K", "L", "M", "N"];
const PLAYER_TWO_ROUNDS = ["R", "S", "T", "U", "V", "W", "X", "Y", "Z"];

export function build(workbook) {
  const document = new ResultsDocument(key);
  const competition = document.competition({
    key: "championship",
    name: "World Championship",
    kind: "tournament",
    routePath: "/championship.html",
    sortOrder: 60,
  });
  const edition = document.edition(competition, { key: "2026", label: "2026", ordinal: 2026 });
  // Winner formula: IF(OR(a="",b=""),"",IF(a>b,p1,p2)).
  const bracket = document.stage(edition, {
    key: "bracket",
    label: "Bracket",
    format: "bracket",
    sortOrder: 1,
    rules: { score_required: "both", tie_winner: "b" },
  });

  const field = workbook.sheet("Field");
  const sheet = workbook.sheet("Bracket");
  document.importedTab("Field");
  document.importedTab("Bracket");

  for (let row = 1; row <= field.lastRowInColumn("B", 1); row += 1) {
    const name = field.value(`B${row}`);
    if (isBlank(name)) continue;
    const seed = integerOrWarn(document, field, `A${row}`);
    appear(document, edition, bracket, name, {
      discordId: asDiscordId(field.value(`C${row}`)),
      seed,
      slot: row,
    });
    document.entrant(edition, name, { seed });
  }

  const matchKeyForRow = (row) => integerOrWarn(document, sheet, `A${row}`);
  const links = [
    { sheet: null, column: "AB", outcome: "winner", stage_key: "bracket", matchKeyForRow },
    { sheet: null, column: "AA", outcome: "winner", stage_key: "bracket", matchKeyForRow },
    { sheet: null, column: "AC", outcome: "loser", stage_key: "bracket", matchKeyForRow },
  ];
  const resolveEntrant = (name) => appear(document, edition, bracket, name);

  for (let row = 3; row <= sheet.lastRowInColumn("A", 3); row += 1) {
    const number = matchKeyForRow(row);
    if (number === null) continue;
    const scores = readMatchScores(sheet.value(`E${row}`), sheet.value(`Q${row}`));
    const matchKey = document.match(bracket, {
      key: number,
      sortOrder: number,
      number,
      round: sheet.text(`B${row}`) || null,
      a: bracketSide(sheet, `D${row}`, { links, resolveEntrant }),
      b: bracketSide(sheet, `P${row}`, { links, resolveEntrant }),
      ...scores,
    });
    PLAYER_ONE_ROUNDS.forEach((column, index) => {
      document.game(bracket, matchKey, {
        number: index + 1, a: sheet.value(`${column}${row}`), b: sheet.value(`${PLAYER_TWO_ROUNDS[index]}${row}`),
      });
    });
    const query = { source: "bracket", ...bracket, match_key: matchKey };
    const expectations = [
      ["C", "a_seed"], ["D", "a_name"], ["O", "b_seed"], ["P", "b_name"],
      ["AA", "winner_name"], ["AB", "winner_name"], ["AC", "loser_name"],
    ];
    for (const [column, fieldName] of expectations) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect("Bracket", `${column}${row}`, sheet.value(`${column}${row}`), { ...query, field: fieldName });
      }
    }
  }

  return document;
}
