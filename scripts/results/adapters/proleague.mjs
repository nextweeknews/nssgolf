// Pro League workbook. Each season is an edition:
//   "Season N" (seasons 1-5) and "Season N, Stage M" (seasons 6-8): team
//       blocks of four players and a list of solo players, eight rounds each.
//       The sheet works out each player's best three rounds, weekly sums,
//       team scores and every ranking list;
//   "Season N, Championship": four seeded teams, two semifinal and two final
//       rounds per player, the lower round counting;
//   "2026 All-Stars": best two of four rounds.

import { ResultsDocument, asInteger, isBlank, nameKey } from "../document.mjs";
import { columnLetters, splitRef } from "../xlsx.mjs";
import { appear } from "./common.mjs";

export const key = "proleague";

// A stage score is the sum of a player's three lowest rounds.
const STAGE_COUNTING_ROUNDS = 3;

// Numbers typed in round cells that the league has ruled are not scores.
// Each entry names its cells and the value they must all still hold; if any
// of them has changed, nothing is left out and the import says so. A real
// round of 0 is a score like any other, so this is a list and not a rule.
export const PLACEHOLDER_SCORES = [
  {
    tab: "Season 6, Stage 2",
    cells: ["P73", "Q73"],
    value: 0,
    reason: "placeholders for a week that was not played (league ruling, 4 December 2026)",
  },
];

const text = (sheet, ref) => String(sheet.value(ref) ?? "").trim();

function findHeaderRow(sheet, column, pattern, lastRow = 8) {
  for (let row = 1; row <= lastRow; row += 1) if (pattern.test(text(sheet, `${column}${row}`))) return row;
  return null;
}

function importStageTab(document, edition, workbook, tab, { stageKey, label, sortOrder, placeholderScores = [] }) {
  const sheet = workbook.sheet(tab);
  const placeholders = new Map();
  for (const entry of placeholderScores.filter((candidate) => candidate.tab === tab)) {
    if (entry.cells.every((cell) => sheet.value(cell) === entry.value)) {
      for (const cell of entry.cells) placeholders.set(cell, entry.reason);
    } else {
      document.warn(`${tab}!${entry.cells.join(", ")}: listed as placeholder scores but no longer all ${entry.value}; imported as typed.`);
    }
  }
  document.importedTab(tab);
  const headerRow = findHeaderRow(sheet, "D", /^Score$/i);
  if (headerRow === null) throw new Error(`${tab}: no header row with "Score" in column D.`);

  // Player score: IF(SUM(best three)=0,"",SUM(best three)); weekly cell:
  // IF(SUM(two rounds)=0,"",SUM(two rounds)). The formula is there to leave
  // an unplayed row blank, but it also hides a real total of exactly 0. The
  // league counts such a total, so the database does: a blank only means no
  // round was played, and the parity check is told which cells differ.
  const stage = document.stage(edition, {
    key: stageKey,
    label,
    format: "stroke",
    sortOrder,
    rules: { counting_rounds: STAGE_COUNTING_ROUNDS, blank_unplayed_total: true, group_scoring: "sum" },
  });

  // Round columns ("1-1" … "4-2") and the weekly sum column of each week.
  const roundColumns = [];
  const weekColumns = new Map();
  for (let index = 5; index <= 19; index += 1) {
    const column = columnLetters(index);
    const header = text(sheet, `${column}${headerRow}`);
    const round = /^([0-9])-([0-9])$/.exec(header);
    const week = /^W([0-9])$/i.exec(header);
    if (round) {
      roundColumns.push({ column, roundKey: header });
      document.stageRound(stage, { key: header, group: `w${round[1]}`, order: roundColumns.length, label: header });
    } else if (week) {
      weekColumns.set(column, `w${week[1]}`);
    }
  }

  let solo = false;
  let block = null; // { team, first, last, extraRounds }
  const seenPlayers = new Set();
  const seenTeams = new Set();
  const playerRows = []; // { row, entrant }

  // Where the sheet itself goes wrong, the parity check is told how, so it
  // can show that a difference is exactly that and nothing else:
  //   blank    players whose total cell has no formula;
  //   blank_zero    players whose formula hides an even-par total;
  //   exclude  players whose rows a rank or list formula does not read.
  const rankAdjust = { blank: [], blank_zero: [], exclude: [], causes: [] };
  const blankCauses = [];
  // The same for a week: players whose two rounds of the week add up to 0.
  const weekBlank = new Map();
  const rowsRead = (formula, columnPattern) => {
    const intervals = [];
    const pattern = new RegExp(`\\$?${columnPattern}\\$?([0-9]+):\\$?[A-Z]+\\$?([0-9]+)`, "g");
    for (const range of (formula ?? "").matchAll(pattern)) intervals.push([Number(range[1]), Number(range[2])]);
    return intervals;
  };
  const outside = (intervals) => (intervals.length === 0
    ? []
    : playerRows.filter(({ row }) => !intervals.some(([from, to]) => row >= from && row <= to)));
  const describeRows = (rows) => {
    const numbers = rows.map(({ row }) => row).sort((a, b) => a - b);
    return numbers.length > 3 ? `${numbers[0]}–${numbers[numbers.length - 1]}` : numbers.join(", ");
  };
  const blankRow = (row) => document.explain(tab, `A${row}:K${row}`, "row with no player or team name");

  for (let row = headerRow + 1; row <= sheet.maxRow; row += 1) {
    const name = sheet.value(`C${row}`);
    if (/^Solo Players$/i.test(text(sheet, `C${row}`))) {
      solo = true;
      block = null;
      continue;
    }
    const teamRange = /^SUM\(D([0-9]+):D([0-9]+)/.exec(sheet.formula(`D${row}`) ?? "");
    if (!solo && teamRange) {
      block = null;
      if (isBlank(name)) {
        blankRow(row);
        continue;
      }
      const teamKey = nameKey(name);
      if (seenTeams.has(teamKey)) {
        document.warn(`${tab}!C${row}: team "${String(name).trim()}" is listed twice; the second block was not imported.`);
        document.explain(tab, `A${row}:K${row}`, "second block of a team that is listed twice");
        continue;
      }
      seenTeams.add(teamKey);
      const team = document.team(edition, String(name));
      document.stageEntry(stage, { team, slot: row });
      block = { team, first: Number(teamRange[1]), last: Number(teamRange[2]), extraRounds: new Map() };
      // A team total that also adds SMALL(L11:S11,4) counts that player's
      // fourth-lowest round for the team: a short-handed team's ruling.
      for (const term of sheet.formula(`D${row}`).matchAll(/SMALL\(\$?[A-Z]+\$?([0-9]+):\$?[A-Z]+\$?([0-9]+),\s*([0-9]+)\)/g)) {
        if (term[1] !== term[2]) continue;
        if (Number(term[3]) === STAGE_COUNTING_ROUNDS + 1) block.extraRounds.set(Number(term[1]), Number(term[3]));
        else document.warn(`${tab}!D${row}: the team total adds round ${term[3]} of row ${term[1]}, which the importer cannot express.`);
      }
      const query = { source: "stroke_team", ...stage, team };
      if (sheet.isFormula(`A${row}`)) document.expect(tab, `A${row}`, sheet.value(`A${row}`), { ...query, field: "rank" });
      document.expect(tab, `D${row}`, sheet.value(`D${row}`), { ...query, field: "total" });
      const available = /\/([0-9]+)$/.exec(text(sheet, `E${row}`))?.[1];
      if (sheet.isFormula(`E${row}`) && available) {
        document.expect(tab, `E${row}`, sheet.value(`E${row}`), { ...query, field: "rounds_text", rounds_available: Number(available) });
      }
      continue;
    }
    if (isBlank(name)) {
      blankRow(row);
      continue;
    }
    const playerKey = nameKey(name);
    const team = !solo && block && row >= block.first && row <= block.last ? block.team : null;
    const extraRounds = team ? block.extraRounds.get(row) : undefined;
    const entryDetails = extraRounds ? { team_counting_rounds: extraRounds } : null;
    let entrant;
    if (seenPlayers.has(playerKey)) {
      // The sheet ranks each row on its own, so a name listed twice in one
      // stage is kept as two entrants that show the same name.
      let copy = 2;
      while (seenPlayers.has(nameKey(`${playerKey} (${copy})`))) copy += 1;
      entrant = appear(document, edition, stage, `${String(name).trim()} (${copy})`, { team, slot: row, details: entryDetails });
      const entrantRow = document.entrantRow(edition, entrant);
      entrantRow.display_name = String(name).trim();
      entrantRow.details = { ...entrantRow.details, listed_again_as: playerKey };
      document.stageEntryRow(stage, `entrant:${entrant}`).display_name = null;
      document.warn(`${tab}!C${row}: a player is listed a second time in this stage; the second row is kept as a separate entrant with the same name.`);
    } else {
      entrant = appear(document, edition, stage, String(name), { team, slot: row, details: entryDetails });
    }
    seenPlayers.add(entrant);
    // The first player listed under a team is its captain.
    if (team && !block.captain) {
      document.stageEntryRow(stage, `entrant:${entrant}`).is_captain = true;
      block.captain = entrant;
    }
    playerRows.push({ row, entrant });
    let roundsEntered = 0;
    for (const { column, roundKey } of roundColumns) {
      const value = sheet.value(`${column}${row}`);
      if (isBlank(value)) continue;
      if (placeholders.has(`${column}${row}`)) {
        document.warn(`${tab}!${column}${row}: "${value}" was not imported: ${placeholders.get(`${column}${row}`)}.`);
        continue;
      }
      const score = asInteger(value);
      if (score === null) {
        document.warn(`${tab}!${column}${row}: "${value}" is not a round score and was not imported.`);
        continue;
      }
      document.strokeRound(stage, entrant, roundKey, score);
      roundsEntered += 1;
    }
    let evenParCause;
    if (roundsEntered > 0 && isBlank(sheet.value(`D${row}`))) {
      const cause = sheet.isFormula(`D${row}`)
        ? `D${row} shows a total of exactly 0 as blank, so the sheet gives that player no total or rank; the database counts it`
        : `D${row} has no total formula, so the sheet gives that player no total or rank`;
      if (sheet.isFormula(`D${row}`)) {
        evenParCause = cause;
        rankAdjust.blank_zero.push(entrant);
      } else {
        rankAdjust.blank.push(entrant);
      }
      rankAdjust.causes.push(cause);
      blankCauses.push(cause);
    }
    const query = { source: "stroke_player", ...stage, entrant };
    for (const [column, field] of [["A", "rank"], ["D", "total"], ["E", "best1"], ["F", "best2"], ["G", "best3"]]) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), {
          ...query, field,
          ...(field === "rank" ? { sheet_adjust: rankAdjust } : {}),
          ...(field === "total" && evenParCause ? { sheet_offset: 0, sheet_cause: evenParCause } : {}),
        });
      }
    }
    for (const [column, group] of weekColumns) {
      if (sheet.isFormula(`${column}${row}`)) {
        const weekQuery = { source: "stroke_player_group", ...stage, entrant, group, field: "total" };
        const weekRounds = roundColumns.filter(({ roundKey }) => roundKey.startsWith(`${group.slice(1)}-`))
          .filter(({ column: roundColumn }) => !placeholders.has(`${roundColumn}${row}`)
            && asInteger(sheet.value(`${roundColumn}${row}`)) !== null);
        if (weekRounds.length > 0 && isBlank(sheet.value(`${column}${row}`))) {
          const cause = `${column}${row} shows a week total of exactly 0 as blank; the database counts it`;
          const blank = weekBlank.get(group) ?? { blank: [], causes: [] };
          blank.blank.push(entrant);
          blank.causes.push(cause);
          weekBlank.set(group, blank);
          weekQuery.sheet_offset = 0;
          weekQuery.sheet_cause = cause;
        }
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), weekQuery);
      }
    }
  }

  // The rank formulas name the rows they rank among.
  const rankFormula = playerRows.map(({ row }) => sheet.formula(`A${row}`)).find((formula) => /RANK\(/.test(formula ?? ""));
  const unranked = outside(rowsRead(rankFormula, "D"));
  if (unranked.length > 0) {
    rankAdjust.exclude.push(...unranked.map(({ entrant }) => entrant));
    rankAdjust.causes.push(`the rank formula does not read row(s) ${describeRows(unranked)}`);
  }
  // A list formula names the rows it sorts: SORTN({$C$5:$D$8;…;$C$66:$D$76},…).
  const listAdjust = (nameColumn, firstRow, title) => {
    const missed = outside(rowsRead(sheet.formula(`${nameColumn}${firstRow}`), "C"));
    const adjust = { blank: rankAdjust.blank, blank_zero: rankAdjust.blank_zero, exclude: missed.map(({ entrant }) => entrant), causes: [...blankCauses] };
    if (missed.length > 0) adjust.causes.push(`the ${title} formula does not read player row(s) ${describeRows(missed)}`);
    return adjust;
  };

  // Ranking lists beside the table. Each is a sorted copy the sheet builds;
  // a row is compared by its position in the list.
  const listRows = (headerColumn, nameColumn, startRow) => {
    const rows = [];
    for (let row = startRow; row <= sheet.maxRow; row += 1) {
      if (isBlank(sheet.value(`${nameColumn}${row}`))) break;
      if (rows.length > 0 && !isBlank(sheet.value(`${headerColumn}${row}`)) && typeof sheet.value(`${headerColumn}${row}`) === "string"
        && !sheet.isFormula(`${headerColumn}${row}`)) break; // next list's header
      rows.push(row);
    }
    return rows;
  };
  const expectList = (rows, columns, queryFor) => {
    rows.forEach((row, index) => {
      for (const [column, field] of columns) {
        const ref = `${column}${row}`;
        if (isBlank(sheet.value(ref)) && !sheet.isFormula(ref)) continue;
        document.expect(tab, ref, sheet.value(ref), { ...queryFor(index + 1), field });
      }
    });
  };

  for (let row = 1; row <= sheet.maxRow; row += 1) {
    const heading = sheet.isFormula(`U${row}`) ? "" : text(sheet, `U${row}`);
    if (/^Team Rankings$/i.test(heading)) {
      expectList(listRows("U", "W", row + 1), [["U", "rank"], ["W", "name"], ["X", "total"]],
        (position) => ({ source: "stroke_team_list", ...stage, position }));
    } else if (/^Top ([0-9]+) Overall/i.test(heading)) {
      const topN = Number(/^Top ([0-9]+)/i.exec(heading)[1]);
      const adjust = listAdjust("W", row + 1, heading);
      expectList(listRows("U", "W", row + 1), [["U", "rank"], ["W", "name"], ["X", "total"]],
        (position) => ({ source: "stroke_player_list", ...stage, position, top_n: topN, sheet_adjust: adjust }));
    }
    const weekHeading = /^Top ([0-9]+) Scores: Week ([0-9])/i.exec(sheet.isFormula(`Z${row}`) ? "" : text(sheet, `Z${row}`));
    if (weekHeading) {
      const weekGroup = `w${weekHeading[2]}`;
      const missedInWeek = listAdjust("AB", row + 1, weekHeading[0]);
      const adjust = {
        blank_zero: weekBlank.get(weekGroup)?.blank ?? [],
        exclude: missedInWeek.exclude,
        causes: [...(weekBlank.get(weekGroup)?.causes ?? []), ...missedInWeek.causes.filter((cause) => !blankCauses.includes(cause))],
      };
      expectList(listRows("Z", "AB", row + 1), [["Z", "rank"], ["AB", "name"], ["AC", "total"]],
        (position) => ({ source: "stroke_group_list", ...stage, group: `w${weekHeading[2]}`, position, top_n: Number(weekHeading[1]), sheet_adjust: adjust }));
    }
    if (/^Full Player Rankings$/i.test(sheet.isFormula(`AE${row}`) ? "" : text(sheet, `AE${row}`))) {
      const adjust = listAdjust("AG", row + 1, "Full Player Rankings");
      expectList(listRows("AE", "AG", row + 1), [["AE", "rank"], ["AG", "name"], ["AH", "total"]],
        (position) => ({ source: "stroke_player_list", ...stage, position, sheet_adjust: adjust }));
    }
  }

  // The solo-only list sits under the "Solo Players" heading in U:X.
  const soloList = sheet.formulaCells().map(splitRef)
    .find((cell) => cell.column === "W" && /^SORT\(C[0-9]+:D[0-9]+/.test(sheet.formula(`W${cell.row}`)));
  if (soloList) {
    document.explain(tab, `U${soloList.row}:X${sheet.maxRow}`, "solo-only ranking list: a filtered copy of the full player ranking, not compared");
  }
  document.explain(tab, "B", "presentation: repeats the team's colour cell");
  for (const column of ["V", "AA", "AF"]) document.explain(tab, column, "presentation lookup of the team colour beside a ranking list");
  for (const column of ["U", "W", "X", "Z", "AB", "AC", "AE", "AG", "AH"]) document.explain(tab, column, "row of a ranking list past its last listed name");
}

function importChampionship(document, edition, workbook, tab, sortOrder) {
  const sheet = workbook.sheet(tab);
  document.importedTab(tab);
  const headerRow = findHeaderRow(sheet, "C", /^SF$/i);
  if (headerRow === null) throw new Error(`${tab}: no header row with "SF" in column C.`);
  // Player: MIN of the two rounds of a phase. Team: IF(SUM=0,"",SUM), which
  // is blank for a team that did not play the phase.
  const stage = document.stage(edition, {
    key: "championship",
    label: "Championship",
    format: "stroke",
    sortOrder,
    rules: { group_scoring: "min", total_scoring: "none", blank_unplayed_team_group: true },
  });
  const rounds = [["E", "sf-1", "sf"], ["F", "sf-2", "sf"], ["G", "f-1", "f"], ["H", "f-2", "f"]];
  rounds.forEach(([column, roundKey, group], index) => {
    document.stageRound(stage, { key: roundKey, group, order: index + 1, label: text(sheet, `${column}${headerRow}`) || roundKey });
  });

  let team = null;
  let needsCaptain = false;
  for (let row = headerRow + 1; row <= sheet.lastRowInColumn("B", headerRow + 1); row += 1) {
    const name = sheet.value(`B${row}`);
    if (isBlank(name)) continue;
    const seed = asInteger(sheet.value(`A${row}`));
    const isTeamRow = /^IF\(SUM\(/.test(sheet.formula(`C${row}`) ?? "") || (seed !== null && !/^MIN\(/.test(sheet.formula(`C${row}`) ?? ""));
    if (isTeamRow) {
      team = document.team(edition, String(name));
      needsCaptain = true;
      document.stageEntry(stage, { team, seed, slot: row });
      for (const [column, group] of [["C", "sf"], ["D", "f"]]) {
        if (sheet.isFormula(`${column}${row}`)) {
          document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), { source: "stroke_team_group", ...stage, team, group, field: "total" });
        }
      }
      continue;
    }
    const entrant = appear(document, edition, stage, String(name), { team, slot: row });
    if (needsCaptain) {
      document.stageEntryRow(stage, `entrant:${entrant}`).is_captain = true;
      needsCaptain = false;
    }
    for (const [column, roundKey] of rounds) {
      const value = sheet.value(`${column}${row}`);
      if (isBlank(value)) continue;
      const score = asInteger(value);
      if (score === null) document.warn(`${tab}!${column}${row}: "${value}" is not a round score and was not imported.`);
      else document.strokeRound(stage, entrant, roundKey, score);
    }
    if (sheet.isFormula(`B${row}`)) {
      document.expect(tab, `B${row}`, name, { source: "raw_entry", ...stage, entry_key: `entrant:${entrant}`, field: "name" });
    }
    for (const [column, group] of [["C", "sf"], ["D", "f"]]) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), { source: "stroke_player_group", ...stage, entrant, group, field: "total" });
      }
    }
  }

  // Typed beside the table: which teams qualified and how, and the champion.
  const qualified = [];
  const listHeader = findHeaderRow(sheet, "J", /^Stage Winners/i, 12);
  if (listHeader !== null) {
    for (let row = listHeader + 1; row <= sheet.maxRow; row += 1) {
      const slot = sheet.value(`J${row}`);
      const teamName = sheet.value(`K${row}`);
      if (isBlank(slot) || sheet.isFormula(`J${row}`)) break;
      if (!isBlank(teamName) && !sheet.isFormula(`K${row}`)) qualified.push({ slot: String(slot).trim(), team: String(teamName).trim() });
    }
  }
  const editionRow = document.find("edition", `${edition.competition_key}/${edition.edition_key}`);
  editionRow.settings = {
    ...editionRow.settings,
    championship: {
      qualified,
      champion: sheet.isFormula("U6") || isBlank(sheet.value("U6")) ? null : text(sheet, "U6"),
    },
  };

  document.explain(tab, "O", "bracket display: repeats team names from the seed list (the scores typed beside them repeat the SF and F totals)");
  for (const column of ["J", "K", "L"]) {
    document.explain(tab, column, "stage winners and wildcard standings: a qualification summary across the three stages, not one of phase one's calculations");
  }
}

function importAllStars(document, competition, workbook, tab) {
  const sheet = workbook.sheet(tab);
  document.importedTab(tab);
  const year = /([0-9]{4})/.exec(tab)?.[1] ?? "2026";
  const edition = document.edition(competition, { key: `all-stars-${year}`, label: `${year} All-Stars`, ordinal: Number(year) });
  // Score: IFERROR(SUM(SMALL(rounds,1),SMALL(rounds,2)),0).
  const stage = document.stage(edition, {
    key: "all-stars", label: "All-Stars", format: "stroke", sortOrder: 1,
    rules: { counting_rounds: 2, require_counting_rounds: true },
  });
  const headerRow = findHeaderRow(sheet, "C", /^Score$/i);
  if (headerRow === null) throw new Error(`${tab}: no header row with "Score" in column C.`);
  const roundColumns = [];
  for (let index = 4; index <= 12; index += 1) {
    const column = columnLetters(index);
    const header = text(sheet, `${column}${headerRow}`);
    const round = /^([0-9])-([0-9])$/.exec(header);
    if (!round) continue;
    roundColumns.push({ column, roundKey: header });
    document.stageRound(stage, { key: header, group: `w${round[1]}`, order: roundColumns.length, label: header });
  }
  for (let row = headerRow + 1; row <= sheet.lastRowInColumn("B", headerRow + 1); row += 1) {
    const name = sheet.value(`B${row}`);
    if (isBlank(name)) continue;
    const entrant = appear(document, edition, stage, String(name), { slot: row });
    for (const { column, roundKey } of roundColumns) {
      const score = asInteger(sheet.value(`${column}${row}`));
      if (score !== null) document.strokeRound(stage, entrant, roundKey, score);
    }
    if (sheet.isFormula(`C${row}`)) {
      document.expect(tab, `C${row}`, sheet.value(`C${row}`), { source: "stroke_player", ...stage, entrant, field: "total" });
    }
  }
}

export function build(workbook, { placeholderScores = PLACEHOLDER_SCORES } = {}) {
  const document = new ResultsDocument(key);
  const competition = document.competition({
    key: "proleague", name: "Pro League", kind: "league", routePath: "/proleague/", sortOrder: 10,
  });

  const tabs = workbook.sheetNames()
    .map((tab) => ({ tab, parts: /^Season ([0-9]+)(?:, (?:Stage ([0-9]+)|(Championship)))?$/.exec(tab) }))
    .filter((entry) => entry.parts)
    .map(({ tab, parts }) => ({ tab, season: Number(parts[1]), stageNumber: parts[2] ? Number(parts[2]) : null, championship: Boolean(parts[3]) }))
    .sort((a, b) => a.season - b.season || Number(a.championship) - Number(b.championship) || (a.stageNumber ?? 0) - (b.stageNumber ?? 0));

  for (const entry of tabs) {
    if (entry.championship && workbook.sheet(entry.tab).maxRow === 0) {
      document.skippedTab(entry.tab, "empty: this championship has not been played");
      continue;
    }
    const edition = document.edition(competition, {
      key: String(entry.season), label: `Season ${entry.season}`, ordinal: entry.season,
    });
    if (entry.championship) {
      importChampionship(document, edition, workbook, entry.tab, 9);
    } else if (entry.stageNumber !== null) {
      importStageTab(document, edition, workbook, entry.tab, {
        stageKey: `stage-${entry.stageNumber}`, label: `Stage ${entry.stageNumber}`, sortOrder: entry.stageNumber, placeholderScores,
      });
    } else {
      importStageTab(document, edition, workbook, entry.tab, { stageKey: "season", label: "Season", sortOrder: 1, placeholderScores });
    }
  }

  for (const tab of workbook.sheetNames()) {
    if (/All-Stars$/i.test(tab)) importAllStars(document, competition, workbook, tab);
    else if (/Template/i.test(tab)) document.skippedTab(tab, "blank template, not results");
  }
  return document;
}
