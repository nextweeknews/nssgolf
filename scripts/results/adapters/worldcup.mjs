// World Cup workbook: one tab per year with rosters, typed group tables, the
// group matches and the knockout stage, plus the archive of ranked seasons
// 1-6. The workbook has no formulas at all, so everything here is raw input
// and the parity check is a read-back of what was stored.

import { ResultsDocument, asDiscordId, asInteger, isBlank, nameKey } from "../document.mjs";
import { columnLetters } from "../xlsx.mjs";
import { isByeName, readMatchScores } from "./common.mjs";

export const key = "worldcup";

const GROUP_MATCH_BLOCKS = [["J", "K"], ["M", "N"], ["P", "Q"]];

function importYear(document, competition, workbook, tab, year) {
  const sheet = workbook.sheet(tab);
  document.importedTab(tab);
  const edition = document.edition(competition, { key: year, label: year, ordinal: Number(year) });

  // Rosters: team, player, Discord ID.
  const rosterTeams = new Set();
  for (let row = 2; row <= sheet.lastRowInColumn("B", 2); row += 1) {
    const teamName = sheet.value(`A${row}`);
    const player = sheet.value(`B${row}`);
    if (isBlank(teamName) || isBlank(player)) continue;
    const team = document.team(edition, String(teamName), { sortOrder: rosterTeams.size + 1 });
    rosterTeams.add(team);
    const entrant = document.entrant(edition, String(player), {
      discordId: asDiscordId(sheet.value(`C${row}`)),
      team,
    });
    const query = { source: "entrant", ...edition, entrant };
    document.expect(tab, `A${row}`, teamName, { ...query, field: "team_name" });
    document.expect(tab, `B${row}`, player, { ...query, field: "display_name" });
    if (asDiscordId(sheet.value(`C${row}`))) {
      document.expect(tab, `C${row}`, asDiscordId(sheet.value(`C${row}`)), { ...query, field: "discord_user_id" });
    }
  }
  const teamFor = (name, ref) => {
    const teamKey = nameKey(name);
    if (!rosterTeams.has(teamKey)) {
      document.warn(`${tab}!${ref}: team "${String(name).trim()}" is not on the roster list.`);
      rosterTeams.add(teamKey);
    }
    return document.team(edition, String(name));
  };

  // Group tables: a "Group X" header row, then one typed row per team.
  const recordFormat = [];
  const groupRows = [];
  const groups = document.stage(edition, {
    key: "groups", label: "Group stage", format: "round_robin", sortOrder: 1, rules: { standings: "typed" },
  });
  let group = null;
  let slot = 0;
  for (let row = 2; row <= sheet.lastRowInColumn("E", 2); row += 1) {
    const label = sheet.value(`E${row}`);
    if (isBlank(label)) continue;
    const header = /^Group\s+(\S+)/i.exec(String(label).trim());
    if (header) {
      group = header[1].toUpperCase();
      slot = 0;
      groupRows.push({ row, group });
      const record = sheet.text(`H${row}`);
      if (record && !recordFormat.includes(record.trim())) recordFormat.push(record.trim());
      continue;
    }
    if (group === null) continue;
    slot += 1;
    const team = teamFor(label, `E${row}`);
    const points = asInteger(sheet.value(`F${row}`));
    const diff = asInteger(sheet.value(`G${row}`));
    const details = {};
    if (points === null && !isBlank(sheet.value(`F${row}`))) details.points_text = String(sheet.value(`F${row}`)).trim();
    if (diff === null && !isBlank(sheet.value(`G${row}`))) details.diff_text = String(sheet.value(`G${row}`)).trim();
    const entryKey = document.stageEntry(groups, {
      team,
      groupKey: group,
      slot,
      typedPoints: points,
      typedDiff: diff,
      typedRecord: sheet.text(`H${row}`)?.trim() || null,
      details,
    });
    const query = { source: "raw_entry", ...groups, entry_key: entryKey };
    document.expect(tab, `E${row}`, label, { ...query, field: "name" });
    if (points !== null) document.expect(tab, `F${row}`, points, { ...query, field: "typed_points" });
    if (diff !== null) document.expect(tab, `G${row}`, diff, { ...query, field: "typed_diff" });
    if (!isBlank(sheet.value(`H${row}`))) document.expect(tab, `H${row}`, sheet.value(`H${row}`), { ...query, field: "typed_record" });
  }
  if (recordFormat.length) document.find("stage", `${edition.competition_key}/${edition.edition_key}/groups`).rules.record_format = recordFormat[0];
  const groupAt = (row) => groupRows.filter((entry) => entry.row <= row).pop()?.group ?? null;

  const side = (name, ref) => {
    if (isBlank(name)) return null;
    if (isByeName(name)) return { bye: true };
    return { team: teamFor(name, ref) };
  };
  const scoresFor = (a, b, aValue, bValue) => {
    const scores = readMatchScores(aValue, bValue);
    // A "W" beside a bye is a walkover, not a forfeit by the bye.
    if (a?.bye || b?.bye) return { ...scores, outcome: "normal", forfeitSide: null };
    return scores;
  };
  const expectMatch = (stage, matchKey, cells) => {
    const query = { source: "raw_match", ...stage, match_key: matchKey };
    for (const [ref, field] of cells) {
      const value = sheet.value(ref);
      if (isBlank(value)) continue;
      document.expect(tab, ref, value, { ...query, field, bye_label: isByeName(value) ? String(value).trim() : "Bye" });
    }
  };

  // Group matches: three blocks of columns (one per matchday), each match two
  // consecutive rows of team and score.
  let order = 0;
  GROUP_MATCH_BLOCKS.forEach(([nameColumn, scoreColumn], blockIndex) => {
    const counts = new Map();
    const last = sheet.lastRowInColumn(nameColumn, 2);
    for (let row = 2; row <= last; row += 1) {
      if (isBlank(sheet.value(`${nameColumn}${row}`))) continue;
      if (isBlank(sheet.value(`${nameColumn}${row + 1}`))) {
        document.warn(`${tab}!${nameColumn}${row}: a group match row has no second team and was not imported.`);
        continue;
      }
      const matchGroup = groupAt(row);
      const number = (counts.get(matchGroup) ?? 0) + 1;
      counts.set(matchGroup, number);
      const a = side(sheet.value(`${nameColumn}${row}`), `${nameColumn}${row}`);
      const b = side(sheet.value(`${nameColumn}${row + 1}`), `${nameColumn}${row + 1}`);
      order += 1;
      const matchKey = document.match(groups, {
        key: `${(matchGroup ?? "x").toLowerCase()}-md${blockIndex + 1}-${number}`,
        sortOrder: order,
        round: `MD${blockIndex + 1}`,
        groupKey: matchGroup,
        week: blockIndex + 1,
        a,
        b,
        ...scoresFor(a, b, sheet.value(`${scoreColumn}${row}`), sheet.value(`${scoreColumn}${row + 1}`)),
      });
      expectMatch(groups, matchKey, [
        [`${nameColumn}${row}`, "a_name"], [`${scoreColumn}${row}`, "score_a"],
        [`${nameColumn}${row + 1}`, "b_name"], [`${scoreColumn}${row + 1}`, "score_b"],
      ]);
      row += 1;
    }
  });

  // Knockout stage: match number, round, team, score, team, score.
  const finals = document.stage(edition, {
    key: "finals", label: "Final stage", format: "bracket", sortOrder: 2, rules: { score_required: "both" },
  });
  for (let row = 2; row <= sheet.lastRowInColumn("S", 2); row += 1) {
    const number = asInteger(sheet.value(`S${row}`));
    if (number === null) continue;
    const a = side(sheet.value(`U${row}`), `U${row}`);
    const b = side(sheet.value(`W${row}`), `W${row}`);
    const matchKey = document.match(finals, {
      key: number,
      sortOrder: number,
      number,
      round: sheet.text(`T${row}`)?.trim() || null,
      a,
      b,
      ...scoresFor(a, b, sheet.value(`V${row}`), sheet.value(`X${row}`)),
    });
    expectMatch(finals, matchKey, [
      [`T${row}`, "round_code"], [`U${row}`, "a_name"], [`V${row}`, "score_a"],
      [`W${row}`, "b_name"], [`X${row}`, "score_b"],
    ]);
  }
}

// "Ranked Seasons 1-6": blocks of rank, Discord ID, name, rating under a
// "SEASON n" header.
function importRankedArchive(document, workbook, tab) {
  const sheet = workbook.sheet(tab);
  document.importedTab(tab);
  const competition = document.competition({
    key: "ranked", name: "Ranked seasons", kind: "league", routePath: null, sortOrder: 90,
  });
  for (let index = 1; index <= 80; index += 1) {
    const column = columnLetters(index);
    const season = /^SEASON\s+([0-9]+)$/i.exec(String(sheet.value(`${column}1`) ?? "").trim())?.[1];
    if (!season) continue;
    const [rankColumn, idColumn, nameColumn, ratingColumn] = [0, 1, 2, 3].map((offset) => columnLetters(index + offset));
    let position = 0;
    for (let row = 2; row <= sheet.lastRowInColumn(nameColumn, 2); row += 1) {
      const name = sheet.value(`${nameColumn}${row}`);
      if (isBlank(name)) continue;
      position += 1;
      const rating = sheet.value(`${ratingColumn}${row}`);
      const archived = {
        season: Number(season),
        position,
        rank: asInteger(sheet.value(`${rankColumn}${row}`)),
        discord_user_id: asDiscordId(sheet.value(`${idColumn}${row}`)),
        player_name: String(name).trim(),
        rating: typeof rating === "number" ? rating : null,
      };
      document.archivedRanking(competition, archived);
      const query = { source: "archived", competition_key: competition, season: Number(season), position };
      for (const [cellColumn, field] of [[rankColumn, "rank"], [idColumn, "discord_user_id"], [nameColumn, "player_name"], [ratingColumn, "rating"]]) {
        if (archived[field] !== null) document.expect(tab, `${cellColumn}${row}`, archived[field], { ...query, field });
      }
    }
  }
}

export function build(workbook) {
  const document = new ResultsDocument(key);
  const competition = document.competition({
    key: "worldcup", name: "World Cup", kind: "tournament", routePath: "/worldcup.html", sortOrder: 80,
  });
  const years = workbook.sheetNames()
    .map((tab) => ({ tab, year: /^World Cup\s+([0-9]{4})$/i.exec(tab)?.[1] }))
    .filter((entry) => entry.year)
    .sort((a, b) => Number(a.year) - Number(b.year));
  for (const { tab, year } of years) importYear(document, competition, workbook, tab, year);

  const archive = workbook.sheetNames().find((tab) => /^Ranked Seasons/i.test(tab));
  if (archive) importRankedArchive(document, workbook, archive);

  for (const tab of workbook.sheetNames()) {
    if (/^Checklist$/i.test(tab)) document.skippedTab(tab, "organiser's task checklist, not results");
  }
  return document;
}
