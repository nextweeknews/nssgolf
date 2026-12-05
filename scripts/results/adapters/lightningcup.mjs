// Lightning Cup workbook: sign-up form answers, the rank-to-points scale, the
// seed list the sheet sorts out of the answers, and a 64-player bracket.

import { ResultsDocument, asDiscordId, isBlank, nameKey, serialToIso } from "../document.mjs";
import { appear, bracketSide, integerOrWarn, readMatchScores } from "./common.mjs";

export const key = "lightningcup";

const SET_COLUMNS = [["O", "R"], ["P", "S"], ["Q", "T"]];

export function build(workbook) {
  const document = new ResultsDocument(key);
  const competition = document.competition({
    key: "lightningcup",
    name: "Lightning Cup",
    kind: "tournament",
    routePath: "/lightningcup/",
    sortOrder: 30,
  });

  // Peak-rank label to points, used by the seed-points formula.
  const scale = {};
  if (workbook.has("Global Ratings")) {
    const ratings = workbook.sheet("Global Ratings");
    document.importedTab("Global Ratings");
    for (let row = 1; row <= ratings.lastRowInColumn("A", 1); row += 1) {
      const label = ratings.text(`A${row}`);
      const points = ratings.value(`B${row}`);
      if (label && typeof points === "number") scale[label.trim()] = points;
    }
  }

  const sheet = workbook.sheet("Bracket");
  const locked = /^yes$/i.test((sheet.text("I1") ?? "").trim());
  const edition = document.edition(competition, {
    key: "2026",
    label: "2026",
    ordinal: 2026,
    settings: { global_rating_scale: scale, bracket_locked: locked },
  });
  // Winner (type): IF(OR(a="",b=""),"",IF(a>b,p1,p2)).
  const bracket = document.stage(edition, {
    key: "bracket",
    label: "Bracket",
    format: "bracket",
    sortOrder: 1,
    rules: { score_required: "both", tie_winner: "b" },
  });

  if (workbook.has("Form Responses")) {
    const form = workbook.sheet("Form Responses");
    document.importedTab("Form Responses");
    for (let row = 2; row <= form.lastRowInColumn("B", 2); row += 1) {
      const name = form.value(`B${row}`);
      if (isBlank(name)) continue;
      if (document.hasEntrant(edition, name)) {
        document.warn(`Form Responses!B${row}: a second answer under the same name replaces the first.`);
      }
      const entrant = document.entrant(edition, String(name), {
        discordId: asDiscordId(form.value(`H${row}`)),
        details: {
          signup: {
            submitted_at: serialToIso(form.value(`A${row}`)),
            nine_hole_best: form.value(`C${row}`),
            eighteen_hole_best: form.value(`D${row}`),
            best_rating: form.value(`E${row}`),
            peak_rank: form.text(`F${row}`)?.trim() ?? null,
          },
        },
      });
      if (form.isFormula(`G${row}`)) {
        document.expect("Form Responses", `G${row}`, form.value(`G${row}`), {
          source: "seed_points", ...edition, entrant, field: "seed_points",
        });
      }
    }
  }

  // Seeds: columns B:E are the sheet's sort of the form answers (derived);
  // the regional seed in A and the region in F are typed.
  if (workbook.has("Seeds")) {
    const seeds = workbook.sheet("Seeds");
    document.importedTab("Seeds");
    for (let row = 1; row <= seeds.lastRowInColumn("C", 1); row += 1) {
      const name = seeds.value(`C${row}`);
      if (isBlank(name)) continue;
      const position = integerOrWarn(document, seeds, `B${row}`);
      if (position === null) continue; // a header row
      const region = seeds.value(`F${row}`);
      appear(document, edition, bracket, String(name), {
        discordId: asDiscordId(seeds.value(`E${row}`)),
        seed: integerOrWarn(document, seeds, `A${row}`),
        groupKey: isBlank(region) ? null : String(region),
        slot: position,
      });
      const query = { source: "seed_list", ...edition, position };
      for (const [column, field] of [["B", "position"], ["C", "name"], ["D", "seed_points"], ["E", "discord_user_id"]]) {
        if (seeds.isFormula(`${column}${row}`)) {
          document.expect("Seeds", `${column}${row}`, seeds.value(`${column}${row}`), { ...query, field });
        }
      }
    }
  }

  document.importedTab("Bracket");
  const matchKeyForRow = (row) => integerOrWarn(document, sheet, `A${row}`);
  const links = [{ sheet: null, column: "K", outcome: "winner", stage_key: "bracket", matchKeyForRow }];
  const resolveEntrant = (name) => appear(document, edition, bracket, name);
  let firstRow = 1;
  while (firstRow <= sheet.maxRow && !/^Match$/i.test(sheet.text(`A${firstRow}`) ?? "")) firstRow += 1;

  for (let row = firstRow + 1; row <= sheet.lastRowInColumn("A", firstRow + 1); row += 1) {
    if (typeof sheet.value(`A${row}`) !== "number") continue; // section headers
    const number = matchKeyForRow(row);
    const a = bracketSide(sheet, `E${row}`, { links, resolveEntrant });
    const b = bracketSide(sheet, `H${row}`, { links, resolveEntrant });
    const scores = readMatchScores(sheet.value(`F${row}`), sheet.value(`I${row}`));

    // A name typed over the Winner formula decides the match by hand.
    let winnerOverride = null;
    const typedWinner = sheet.isFormula(`J${row}`) ? null : sheet.value(`J${row}`);
    if (!isBlank(typedWinner)) {
      if (nameKey(typedWinner) === nameKey(sheet.value(`E${row}`))) winnerOverride = "a";
      else if (nameKey(typedWinner) === nameKey(sheet.value(`H${row}`))) winnerOverride = "b";
      else document.warn(`Bracket!J${row}: the typed winner is neither player of the match and was not imported.`);
    }

    const region = sheet.value(`C${row}`);
    const matchKey = document.match(bracket, {
      key: number,
      sortOrder: number,
      number,
      round: sheet.text(`B${row}`) || null,
      groupKey: isBlank(region) ? null : String(region),
      a,
      b,
      ...scores,
      winnerOverride,
      notes: sheet.text(`M${row}`) || null,
    });
    SET_COLUMNS.forEach(([left, right], index) => {
      document.game(bracket, matchKey, {
        kind: "set", number: index + 1, a: sheet.value(`${left}${row}`), b: sheet.value(`${right}${row}`),
      });
    });

    const query = { source: "bracket", ...bracket, match_key: matchKey };
    const expectations = [
      ["D", "a_seed"], ["E", "a_name"], ["G", "b_seed"], ["H", "b_name"],
      ["J", "score_winner_name"], ["K", "winner_name"], ["L", "loser_name"],
    ];
    for (const [column, field] of expectations) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect("Bracket", `${column}${row}`, sheet.value(`${column}${row}`), { ...query, field });
      }
    }
  }

  for (const tab of workbook.sheetNames().filter((name) => /^Sheet[0-9]+$/.test(name))) {
    document.skippedTab(tab, "scratch tab, not results");
  }

  return document;
}
