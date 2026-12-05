// The Noptational workbook: one stroke-play event. "Round Scores" holds the
// typed rounds; "Total Scores" holds level totals that are typed by hand and
// one formula per player, the final total (SUM of the four level cells).

import { ResultsDocument, asInteger, isBlank, nameKey } from "../document.mjs";
import { columnLetters } from "../xlsx.mjs";
import { appear } from "./common.mjs";

export const key = "noptational";

// A name cell holds the player's name and, on a second line, a second handle.
// The two tabs do not always spell both lines alike, so a player is matched
// by the whole cell first and then by any line the two cells share.
function lineKeys(name) {
  return String(name)
    .split(/\n/)
    .map((line) => nameKey(line).replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
}

function findTab(workbook, pattern) {
  const name = workbook.sheetNames().find((candidate) => pattern.test(candidate));
  if (!name) throw new Error(`The Noptational workbook has no tab matching ${pattern}.`);
  return name;
}

export function build(workbook) {
  const document = new ResultsDocument(key);
  const roundsTab = findTab(workbook, /^Round Scores/i);
  const totalsTab = findTab(workbook, /^Total Scores/i);
  const year = /\(([0-9]{4})\)/.exec(roundsTab)?.[1] ?? "2026";

  const competition = document.competition({
    key: "noptational",
    name: "The Noptational",
    kind: "tournament",
    routePath: "/noptational.html",
    sortOrder: 50,
  });
  const edition = document.edition(competition, { key: year, label: year, ordinal: Number(year) });
  const stage = document.stage(edition, {
    key: "rounds",
    label: "Rounds",
    format: "stroke",
    sortOrder: 1,
    rules: { group_scoring: "sum" },
  });

  const rounds = workbook.sheet(roundsTab);
  const totals = workbook.sheet(totalsTab);
  document.importedTab(roundsTab);
  document.importedTab(totalsTab);

  // Round columns: every header that names a level. The round number is the
  // column's position inside its level (one header repeats "Round 1").
  const roundColumns = [];
  const perLevel = new Map();
  for (let index = 2; index <= 60; index += 1) {
    const column = columnLetters(index);
    const header = rounds.text(`${column}1`);
    const level = /Level\s*([0-9]+)/i.exec(header ?? "")?.[1];
    if (!level) continue;
    const number = (perLevel.get(level) ?? 0) + 1;
    perLevel.set(level, number);
    const roundKey = `l${level}-r${number}`;
    roundColumns.push({ column, roundKey, group: `level-${level}` });
    document.stageRound(stage, {
      key: roundKey,
      group: `level-${level}`,
      order: roundColumns.length,
      label: header.replace(/\s+/g, " ").trim(),
    });
  }
  if (roundColumns.length === 0) throw new Error(`${roundsTab} has no "Level N" round headers.`);

  const players = [];
  for (let row = 2; row <= rounds.lastRowInColumn("A", 2); row += 1) {
    const name = rounds.value(`A${row}`);
    if (isBlank(name)) continue;
    const entrant = appear(document, edition, stage, name, { slot: row - 1 });
    const roundSums = new Map();
    players.push({ entrant, lines: lineKeys(name), matched: false, roundSums });
    for (const { column, roundKey, group } of roundColumns) {
      const value = rounds.value(`${column}${row}`);
      if (isBlank(value)) continue;
      const score = asInteger(value);
      if (score === null) {
        document.warn(`${roundsTab}!${column}${row}: "${value}" is not a score and was not imported.`);
        continue;
      }
      document.strokeRound(stage, entrant, roundKey, score);
      roundSums.set(group, (roundSums.get(group) ?? 0) + score);
    }
  }

  // Level columns of the totals tab, by the level number in the header.
  const levelColumns = [];
  let totalColumn = null;
  for (let index = 2; index <= 30; index += 1) {
    const column = columnLetters(index);
    const header = totals.text(`${column}1`) ?? "";
    const level = /Level\s*([0-9]+)/i.exec(header)?.[1];
    if (level) levelColumns.push({ column, group: `level-${level}` });
    else if (/Final Total/i.test(header)) totalColumn = column;
  }
  if (!totalColumn) throw new Error(`${totalsTab} has no "Final Total" column.`);

  for (let row = 2; row <= totals.lastRowInColumn("A", 2); row += 1) {
    const name = totals.value(`A${row}`);
    if (isBlank(name)) continue;
    const hasScores = totals.isFormula(`${totalColumn}${row}`)
      || levelColumns.some(({ column }) => !isBlank(totals.value(`${column}${row}`)));
    if (!hasScores) continue; // notes under the table

    let player = players.find((candidate) => candidate.entrant === nameKey(name));
    if (!player) {
      const lines = lineKeys(name);
      const shared = players.filter((candidate) =>
        !candidate.matched && candidate.lines.some((line) => lines.includes(line)));
      if (shared.length === 1) {
        [player] = shared;
        const entrantRow = document.entrantRow(edition, player.entrant);
        const aliases = new Set(entrantRow.details.aliases ?? []);
        aliases.add(String(name).trim());
        entrantRow.details = { ...entrantRow.details, aliases: [...aliases] };
      }
    }
    if (!player) {
      document.warn(`${totalsTab}!A${row}: no player on ${roundsTab} matches this name; added without rounds.`);
      player = { entrant: appear(document, edition, stage, name), lines: [], matched: false, roundSums: new Map() };
      players.push(player);
    }
    player.matched = true;

    // The level totals are typed by hand and the final total is a SUM over
    // them, so the sheet goes wrong where a level total was never typed or
    // was typed as text. Those cases are stated as the cause of a difference.
    const notes = {};
    const totalCauses = [];
    let omittedTotal = 0;
    let typedSum = 0;
    for (const { column, group } of levelColumns) {
      const value = totals.value(`${column}${row}`);
      if (!isBlank(value) && asInteger(value) === null) {
        // Text such as DQ or Forfeit, typed instead of a level total.
        notes[group] = String(value).trim();
        continue;
      }
      const roundSum = player.roundSums.get(group) ?? 0;
      let cause = null;
      if (isBlank(value) && roundSum !== 0) {
        cause = `${column}${row} was never typed; its rounds on ${roundsTab} sum to ${roundSum}`;
        omittedTotal += roundSum;
        totalCauses.push(cause);
      } else if (typeof value === "string" && !isBlank(value)) {
        omittedTotal += asInteger(value);
        totalCauses.push(`the sheet's SUM skips ${column}${row}, which is typed as the text "${value.trim()}"`);
      } else if (typeof value === "number") {
        typedSum += value;
      }
      document.expect(totalsTab, `${column}${row}`, asInteger(value), {
        source: "stroke_player_group", ...stage, entrant: player.entrant, group, field: "total", blank_as_zero: true,
        ...(cause ? { sheet_offset: -roundSum, sheet_cause: cause } : {}),
      });
    }
    if (Object.keys(notes).length > 0) {
      const entry = document.stageEntryRow(stage, `entrant:${player.entrant}`);
      entry.details = { ...entry.details, level_notes: notes };
    }
    if (totals.isFormula(`${totalColumn}${row}`)) {
      document.expect(totalsTab, `${totalColumn}${row}`, totals.value(`${totalColumn}${row}`), {
        source: "stroke_player", ...stage, entrant: player.entrant, field: "total",
        ...(omittedTotal !== 0 && typedSum === totals.value(`${totalColumn}${row}`)
          ? { sheet_offset: -omittedTotal, sheet_cause: totalCauses.join("; ") } : {}),
      });
    }
  }

  return document;
}
