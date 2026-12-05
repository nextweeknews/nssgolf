// Super League workbook. Each season is an edition:
//   "Season N" tabs: typed division lists, the weekly matches whose games won,
//       capped difference and W/L the sheet works out, and the playoff rows;
//   "Season 7 Promotions": the same layout for the promotion group;
//   "SN Setup", "SN Winners Bracket", "SN Losers Bracket", "SN Divisions": the
//       double-elimination qualifier and the division places it hands out;
//   sign-up answers and seed lists for the qualifier.

import { ResultsDocument, asDiscordId, asInteger, isBlank, nameKey, serialToIso, slug } from "../document.mjs";
import { appear, bracketSide, isByeName, plainReference, readMatchScores } from "./common.mjs";

export const key = "superleague";

const A_ROUNDS = ["M", "N", "O"];
const B_ROUNDS = ["V", "W", "X"];

// One "Season N" style tab: standings in A:G, matches in I:AB.
function importSeasonTab(document, edition, workbook, tab, { stageKey, stageLabel, sortOrder, withPlayoffs }) {
  const sheet = workbook.sheet(tab);
  document.importedTab(tab);

  // The standings formulas name the rows that count: $L$2:$L$136. Where a
  // win-loss formula was stretched by hand to take in one more row than the
  // games formulas do (Season 5, row 86), that row is a tiebreak: it counts
  // in the record only.
  const recordRanges = sheet.formulaCells()
    .filter((ref) => /^[CD][0-9]+$/.test(ref))
    .map((ref) => /COUNTIFS\(\$L\$([0-9]+):\$L\$([0-9]+)/.exec(sheet.formula(ref)))
    .filter(Boolean);
  const firstMatchRow = recordRanges.length ? Math.min(...recordRanges.map((range) => Number(range[1]))) : 2;
  const lastMatchRow = recordRanges.length
    ? Math.min(...recordRanges.map((range) => Number(range[2])))
    : sheet.lastRowInColumn("K", 2);
  const lastRecordRow = recordRanges.length ? Math.max(...recordRanges.map((range) => Number(range[2]))) : lastMatchRow;

  const rulesFor = (row) => ({
    match_scoring: "games",
    game_winner: "lower",
    diff_cap: -5,
    // IF(COUNTA(rounds)=0,"",…) waits for any score; IF(ISBLANK({M:N;V:W}),"",…)
    // only looks at its first cell, player 1's first round.
    pending_rule: /ISBLANK/i.test(sheet.formula(`P${row}`) ?? "") ? "first_blank" : "all_blank",
    // COUNTIF(M2:O2<V2:X2,TRUE) compares ranges, where a blank ranks above
    // every number; COUNTIFS({M2<V2,…},TRUE) compares cells, where it is 0.
    blank_score: /COUNTIFS?\(\s*[A-Z]+[0-9]+:[A-Z]+[0-9]+\s*[<>]/i.test(sheet.formula(`P${row}`) ?? "") ? "high" : "zero",
  });
  const stage = document.stage(edition, {
    key: stageKey, label: stageLabel, format: "round_robin", sortOrder, rules: rulesFor(firstMatchRow),
  });

  // Withdrawn players. The sheet has no flag for them: each of their matches
  // holds placeholder scores instead of rounds, 0s for the withdrawn player
  // against -1s for the opponent, or 0s on both sides between two withdrawn
  // players. A player is withdrawn when every scored match they have is such
  // a row and they hold the 0s in at least one. Their matches are void and
  // count for nothing (decision 7), which is a deliberate difference from
  // the sheet: its formulas credit each opponent with a 2-0 win.
  const sideScores = (columns, row) => columns.map((column) => sheet.value(`${column}${row}`)).filter((value) => !isBlank(value));
  const placeholderZeros = (row) => {
    const a = sideScores(A_ROUNDS, row);
    const b = sideScores(B_ROUNDS, row);
    if (a.length === 0 || b.length === 0) return null;
    const all = (values, score) => values.every((value) => value === score);
    if (all(a, 0) && all(b, 0)) return ["a", "b"];
    if (all(a, 0) && all(b, -1)) return ["a"];
    if (all(a, -1) && all(b, 0)) return ["b"];
    return null;
  };
  const rowPlayers = (row) => ({
    a: isBlank(sheet.value(`L${row}`)) ? null : nameKey(sheet.value(`L${row}`)),
    b: isBlank(sheet.value(`U${row}`)) ? null : nameKey(sheet.value(`U${row}`)),
  });
  const scoredRows = new Map(); // player -> { scored, placeholders, zeros }
  for (let row = firstMatchRow; row <= lastRecordRow; row += 1) {
    if (sideScores([...A_ROUNDS, ...B_ROUNDS], row).length === 0) continue;
    const zeros = placeholderZeros(row);
    for (const [side, player] of Object.entries(rowPlayers(row))) {
      if (!player) continue;
      const tally = scoredRows.get(player) ?? { scored: 0, placeholders: 0, zeros: 0 };
      tally.scored += 1;
      if (zeros) tally.placeholders += 1;
      if (zeros?.includes(side)) tally.zeros += 1;
      scoredRows.set(player, tally);
    }
  }
  const withdrawn = new Set([...scoredRows]
    .filter(([, tally]) => tally.placeholders === tally.scored && tally.zeros > 0)
    .map(([player]) => player));
  const isVoidRow = (row) => {
    const players = rowPlayers(row);
    return withdrawn.has(players.a) || withdrawn.has(players.b);
  };
  // What the sheet's standings formulas take from the void rows, per player:
  // the parity check expects the database to be lower by exactly this much.
  const voidCredit = new Map();
  for (let row = firstMatchRow; row <= lastRecordRow; row += 1) {
    if (!isVoidRow(row)) continue;
    const players = rowPlayers(row);
    const number = (ref) => (typeof sheet.value(ref) === "number" ? sheet.value(ref) : 0);
    for (const [player, cells] of [[players.a, ["S", "P", "Q", "R"]], [players.b, ["AB", "Y", "Z", "AA"]]]) {
      if (!player) continue;
      const credit = voidCredit.get(player) ?? { matches: 0, match_wins: 0, match_losses: 0, games_won: 0, games_lost: 0, diff: 0 };
      credit.matches += 1;
      credit.match_wins += sheet.value(`${cells[0]}${row}`) === "W" ? 1 : 0;
      credit.match_losses += sheet.value(`${cells[0]}${row}`) === "L" ? 1 : 0;
      if (row <= lastMatchRow) {
        credit.games_won += number(`${cells[1]}${row}`);
        credit.games_lost += number(`${cells[2]}${row}`);
        credit.diff += number(`${cells[3]}${row}`);
      }
      voidCredit.set(player, credit);
    }
  }

  // Division lists: a header row ("Division 1", W, L, …) then numbered players.
  let group = null;
  for (let row = 2; row <= Math.max(sheet.lastRowInColumn("B", 2), sheet.lastRowInColumn("A", 2)); row += 1) {
    const name = sheet.value(`B${row}`);
    if (isBlank(name)) {
      if (sheet.isFormula(`C${row}`)) document.explain(tab, `C${row}:F${row}`, "standings row with no player");
      continue;
    }
    const number = asInteger(sheet.value(`A${row}`));
    if (number === null) {
      const division = /^Division\s+([0-9]+)$/i.exec(String(name).trim());
      group = division ? division[1] : slug(name);
      continue;
    }
    const entrant = appear(document, edition, stage, String(name), { slot: number, groupKey: group });
    if (withdrawn.has(entrant)) {
      document.stageEntryRow(stage, `entrant:${entrant}`).withdrawn = true;
      document.explain(tab, `C${row}:G${row}`, "withdrawn player: flagged, with no place in the standings (decision 7)");
      continue;
    }
    const query = { source: "standings", ...stage, entrant };
    const credit = voidCredit.get(entrant);
    for (const [column, field] of [["C", "match_wins"], ["D", "match_losses"], ["E", "games_won"], ["F", "games_lost"], ["G", "diff"]]) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), {
          ...query,
          field,
          ...(credit && credit[field] !== 0 ? {
            sheet_offset: credit[field],
            sheet_cause: `decision 7: ${credit.matches} match(es) against withdrawn players are void; the sheet counts ${credit[field] > 0 ? "+" : ""}${credit[field]} from them`,
          } : {}),
        });
      }
    }
  }
  document.explain(tab, "G", "column label written as a formula");
  document.explain(tab, "I", "schedule generator: the week and division it lists are imported with each match");

  const readGames = (stageRef, matchKey, row) => {
    A_ROUNDS.forEach((column, index) => {
      const a = sheet.value(`${column}${row}`);
      const b = sheet.value(`${B_ROUNDS[index]}${row}`);
      for (const [value, ref] of [[a, `${column}${row}`], [b, `${B_ROUNDS[index]}${row}`]]) {
        if (!isBlank(value) && asInteger(value) === null) document.warn(`${tab}!${ref}: "${value}" is not a round score.`);
      }
      document.game(stageRef, matchKey, { number: index + 1, a, b });
    });
  };
  const expectGames = (stageRef, matchKey, row) => {
    const query = { source: "match_games", ...stageRef, match_key: matchKey };
    const cells = [
      ["P", "games_won_a"], ["Q", "games_won_b"], ["R", "diff_a"], ["S", "result_a"],
      ["Y", "games_won_b"], ["Z", "games_won_a"], ["AA", "diff_b"], ["AB", "result_b"],
    ];
    for (const [column, field] of cells) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), { ...query, field });
      }
    }
  };
  const hasScores = (row) => [...A_ROUNDS, ...B_ROUNDS].some((column) => !isBlank(sheet.value(`${column}${row}`)));

  const usedKeys = new Set();
  let tiebreaks = 0;
  for (let row = firstMatchRow; row <= lastRecordRow; row += 1) {
    const nameA = sheet.value(`L${row}`);
    const nameB = sheet.value(`U${row}`);
    const isTiebreak = row > lastMatchRow;
    if (isBlank(nameA) && isBlank(nameB) && !hasScores(row)) {
      document.explain(tab, `K${row}:AB${row}`, isTiebreak ? "empty playoff row" : "match row with no players and no scores");
      continue;
    }
    const week = asInteger(sheet.value(`I${row}`));
    const numberA = asInteger(sheet.value(`K${row}`));
    const numberB = asInteger(sheet.value(`T${row}`));
    let matchKey = week !== null && numberA !== null && numberB !== null ? `w${week}-${numberA}-${numberB}` : `row-${row}`;
    if (isTiebreak) {
      tiebreaks += 1;
      matchKey = `tiebreak-${tiebreaks}`;
    }
    if (usedKeys.has(matchKey)) matchKey = `${matchKey}-row-${row}`;
    usedKeys.add(matchKey);
    const division = sheet.value(`J${row}`);
    const isVoid = isVoidRow(row);
    document.match(stage, {
      key: matchKey,
      sortOrder: row,
      round: isTiebreak ? "tiebreak" : null,
      outcome: isVoid ? "void" : "normal",
      week,
      groupKey: isBlank(division) ? null : String(division),
      a: isBlank(nameA) ? null : { entrant: appear(document, edition, stage, String(nameA)) },
      b: isBlank(nameB) ? null : { entrant: appear(document, edition, stage, String(nameB)) },
    });
    if (isVoid) {
      // No game rows: the placeholder scores are not results.
      document.explain(tab, `P${row}:S${row}`, "match of a withdrawn player: void, so nothing is calculated for it (decision 7)");
      document.explain(tab, `Y${row}:AB${row}`, "match of a withdrawn player: void, so nothing is calculated for it (decision 7)");
    } else {
      if (placeholderZeros(row)) {
        document.warn(`${tab}!M${row}: placeholder scores (0 against -1) between players who did not withdraw; kept as typed.`);
      }
      readGames(stage, matchKey, row);
      expectGames(stage, matchKey, row);
    }
    const query = { source: "raw_match", ...stage, match_key: matchKey };
    for (const [column, field] of [["K", "a_slot"], ["L", "a_name"], ["T", "b_slot"], ["U", "b_name"]]) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), { ...query, field });
      }
    }
  }

  if (!withPlayoffs) return;
  // Playoff rows sit under the season's matches: seed and name are typed.
  const playoffRows = [];
  const lastRow = Math.max(sheet.maxRow, lastRecordRow);
  for (let row = lastRecordRow + 1; row <= lastRow; row += 1) {
    const typed = ["K", "L", "T", "U"].some((column) => !isBlank(sheet.value(`${column}${row}`)));
    if (typed || hasScores(row)) playoffRows.push(row);
    else if (sheet.isFormula(`P${row}`)) document.explain(tab, `P${row}:AB${row}`, "empty playoff row");
  }
  if (playoffRows.length === 0) return;
  const playoffs = document.stage(edition, {
    key: "playoffs", label: "Playoffs", format: "bracket", sortOrder: sortOrder + 1, rules: rulesFor(playoffRows[0]),
  });
  playoffRows.forEach((row, index) => {
    const details = {};
    const playoffSide = (nameColumn, seedColumn, prefix) => {
      const name = sheet.value(`${nameColumn}${row}`);
      const seed = asInteger(sheet.value(`${seedColumn}${row}`));
      if (seed !== null) details[`${prefix}_seed`] = seed;
      if (isBlank(name)) return null;
      if (/^no contest$/i.test(String(name).trim())) {
        // Typed where a player's name would be: kept as a label, with the
        // literal scores of the row.
        details[`${prefix}_label`] = String(name).trim();
        return null;
      }
      return { entrant: appear(document, edition, playoffs, String(name), { seed }) };
    };
    const a = playoffSide("L", "K", "a");
    const b = playoffSide("U", "T", "b");
    const matchKey = document.match(playoffs, { key: `p${index + 1}`, sortOrder: row, number: index + 1, a, b, details });
    readGames(playoffs, matchKey, row);
    expectGames(playoffs, matchKey, row);
  });
}

// A winners or losers bracket tab of the qualifier.
function importBracketTab(document, edition, workbook, tab, { stage, winnersTab, labelPrefix, stageKeys }) {
  const sheet = workbook.sheet(tab);
  document.importedTab(tab);
  let headerRow = 1;
  while (headerRow <= sheet.maxRow && !/^Match$/i.test(sheet.text(`A${headerRow}`) ?? "")) headerRow += 1;
  const rows = [];
  for (let row = headerRow + 1; row <= sheet.maxRow; row += 1) {
    if (!isBlank(sheet.value(`B${row}`)) || sheet.isFormula(`D${row}`) || sheet.isFormula(`J${row}`)) rows.push(row);
  }
  const keyForRow = (row) => (rows.includes(row) ? String(rows.indexOf(row) + 1) : null);
  stage.rowKeys.set(tab, keyForRow);

  const links = [];
  for (const sheetName of [null, tab]) {
    links.push({ sheet: sheetName, column: "J", outcome: "winner", stage_key: stage.stage_key, matchKeyForRow: keyForRow });
    links.push({ sheet: sheetName, column: "K", outcome: "loser", stage_key: stage.stage_key, matchKeyForRow: keyForRow });
  }
  if (winnersTab && winnersTab !== tab) {
    links.push({
      sheet: winnersTab, column: "K", outcome: "loser", stage_key: stageKeys.winners,
      matchKeyForRow: (row) => stage.rowKeys.get(winnersTab)?.(row) ?? null,
    });
  }
  const stageRef = { competition_key: stage.competition_key, edition_key: stage.edition_key, stage_key: stage.stage_key };
  const resolveEntrant = (name) => appear(document, edition, stageRef, name);

  // A slot the setup tab has not filled shows a placeholder such as "Seed 40".
  const sideOf = (ref) => {
    const value = sheet.value(ref);
    const formula = sheet.formula(ref) ?? "";
    if (typeof value === "string" && /^Seed [0-9]+$/.test(value.trim()) && formula.includes(`"${value.trim()}"`)) return null;
    return bracketSide(sheet, ref, { links, resolveEntrant });
  };

  for (const row of rows) {
    const matchKey = keyForRow(row);
    const a = sideOf(`D${row}`);
    const b = sideOf(`G${row}`);
    const scores = readMatchScores(sheet.value(`E${row}`), sheet.value(`H${row}`));

    // Winner (type): normally the score formula. A typed name, or a formula
    // that just points at one of the two players, decides the match by hand.
    let winnerOverride = null;
    const winnerFormula = sheet.formula(`I${row}`);
    const pointer = winnerFormula === null ? null : plainReference(winnerFormula);
    if (pointer && pointer.row === row && pointer.sheet === null && ["D", "G"].includes(pointer.column)) {
      winnerOverride = pointer.column === "D" ? "a" : "b";
    } else if (winnerFormula === null && !isBlank(sheet.value(`I${row}`))) {
      const typed = nameKey(sheet.value(`I${row}`));
      if (typed === nameKey(sheet.value(`D${row}`))) winnerOverride = "a";
      else if (typed === nameKey(sheet.value(`G${row}`))) winnerOverride = "b";
      else document.warn(`${tab}!I${row}: the typed winner is neither player of the match and was not imported.`);
    }

    document.match(stageRef, {
      key: matchKey,
      sortOrder: Number(matchKey),
      number: Number(matchKey),
      round: sheet.text(`B${row}`)?.trim() || null,
      a,
      b,
      ...scores,
      winnerOverride,
      notes: sheet.text(`L${row}`)?.trim() || null,
    });

    const query = {
      source: "bracket", ...stageRef, match_key: matchKey, label_prefix: labelPrefix,
      pending_label_prefix: { [stageKeys.losers]: "L" },
    };
    const pendingText = (ref) => /"((?:Loser|Winner) of[^"]*)"/.exec(sheet.formula(ref) ?? "")?.[1] ?? null;
    const cells = [
      ["A", { field: "label" }], ["C", { field: "a_seed" }], ["F", { field: "b_seed" }],
      ["D", { field: "a_name", ...(pendingText(`D${row}`) ? { pending_text: pendingText(`D${row}`) } : {}) }],
      ["G", { field: "b_name", ...(pendingText(`G${row}`) ? { pending_text: pendingText(`G${row}`) } : {}) }],
      ["I", { field: winnerOverride ? "winner_name" : "score_winner_name" }],
      ["J", { field: "winner_name" }], ["K", { field: "loser_name" }],
    ];
    for (const [column, extra] of cells) {
      if (sheet.isFormula(`${column}${row}`)) {
        document.expect(tab, `${column}${row}`, sheet.value(`${column}${row}`), { ...query, ...extra });
      }
    }
  }
}

function importQualifier(document, edition, workbook, season) {
  const tabs = {
    setup: `S${season} Setup`,
    winners: `S${season} Winners Bracket`,
    losers: `S${season} Losers Bracket`,
    divisions: `S${season} Divisions`,
  };
  if (!workbook.has(tabs.winners)) return;
  const stageKeys = { winners: "qualifier-winners", losers: "qualifier-losers", divisions: "divisions" };
  // Winner (type): IF(OR(a="",b=""),"",IF(a>b,p1,p2)).
  const rules = { score_required: "both", tie_winner: "b" };
  const rowKeys = new Map();
  const winners = { ...document.stage(edition, { key: stageKeys.winners, label: "Qualifier winners bracket", format: "bracket", sortOrder: 1, rules }), rowKeys };
  const losers = { ...document.stage(edition, { key: stageKeys.losers, label: "Qualifier losers bracket", format: "bracket", sortOrder: 2, rules }), rowKeys };
  const winnersRef = { competition_key: winners.competition_key, edition_key: winners.edition_key, stage_key: winners.stage_key };

  // Setup: seed and player, in bracket order.
  if (workbook.has(tabs.setup)) {
    const setup = workbook.sheet(tabs.setup);
    document.importedTab(tabs.setup);
    let headerRow = 1;
    while (headerRow <= setup.maxRow && !/^Seed$/i.test(setup.text(`A${headerRow}`) ?? "")) headerRow += 1;
    for (let row = headerRow + 1; row <= setup.lastRowInColumn("A", headerRow + 1); row += 1) {
      const name = setup.value(`B${row}`);
      const seed = asInteger(setup.value(`A${row}`));
      if (isBlank(name) || isByeName(name)) continue;
      const entrant = appear(document, edition, winnersRef, String(name), { seed, slot: seed });
      document.entrant(edition, String(name), { seed });
      if (setup.isFormula(`B${row}`)) {
        document.expect(tabs.setup, `B${row}`, name, {
          source: "raw_entry", ...winnersRef, entry_key: `entrant:${entrant}`, field: "name",
        });
      }
    }
    document.explain(tabs.setup, "B", "empty seed slot");
  }

  importBracketTab(document, edition, workbook, tabs.winners, { stage: winners, winnersTab: tabs.winners, labelPrefix: "", stageKeys });
  if (workbook.has(tabs.losers)) {
    importBracketTab(document, edition, workbook, tabs.losers, { stage: losers, winnersTab: tabs.winners, labelPrefix: "L", stageKeys });
  }

  // Divisions: each place is the winner or loser of a named bracket match.
  if (workbook.has(tabs.divisions)) {
    const sheet = workbook.sheet(tabs.divisions);
    document.importedTab(tabs.divisions);
    const divisions = document.stage(edition, {
      key: stageKeys.divisions, label: "Division places from the qualifier", format: "field", sortOrder: 3,
    });
    let headerRow = 1;
    while (headerRow <= sheet.maxRow && !/^Division$/i.test(sheet.text(`A${headerRow}`) ?? "")) headerRow += 1;
    let slot = 0;
    for (let row = headerRow + 1; row <= sheet.lastRowInColumn("A", headerRow + 1); row += 1) {
      const division = sheet.value(`A${row}`);
      if (isBlank(division)) continue;
      slot += 1;
      const formula = sheet.formula(`B${row}`);
      const reference = formula === null ? null : /(?:'([^']+)'|([A-Za-z0-9_]+))!\$?([JK])\$?([0-9]+)/.exec(formula);
      const sourceTab = reference ? reference[1] ?? reference[2] : null;
      const sourceKey = sourceTab ? rowKeys.get(sourceTab)?.(Number(reference[4])) ?? null : null;
      const details = { qualification: sheet.text(`C${row}`)?.trim() || null };
      if (!sourceKey) {
        const name = sheet.value(`B${row}`);
        if (isBlank(name)) {
          document.warn(`${tabs.divisions}!B${row}: the place has no player and no bracket result to take it from.`);
          continue;
        }
        document.stageEntry(divisions, {
          entryKey: `place-${slot}`, entrant: document.entrant(edition, String(name)), groupKey: String(division), slot, details,
        });
        continue;
      }
      const entryKey = document.stageEntry(divisions, {
        entryKey: `place-${slot}`,
        from: {
          stage_key: sourceTab === tabs.losers ? stageKeys.losers : stageKeys.winners,
          match_key: sourceKey,
          outcome: reference[3] === "J" ? "winner" : "loser",
        },
        groupKey: String(division),
        slot,
        details,
      });
      document.expect(tabs.divisions, `B${row}`, sheet.value(`B${row}`), {
        source: "placement", ...divisions, entry_key: entryKey, field: "name",
      });
    }
  }
}

// Sign-up answers that seed a qualifier.
function importSignups(document, editions, workbook) {
  // Season 7: seed, display name, Discord ID, GPI rank, GPI, sign-up time.
  if (editions.has("7") && workbook.has("Season 7 Qualifiers")) {
    const sheet = workbook.sheet("Season 7 Qualifiers");
    document.importedTab("Season 7 Qualifiers");
    for (let row = 2; row <= sheet.lastRowInColumn("B", 2); row += 1) {
      const name = sheet.value(`B${row}`);
      if (isBlank(name)) continue;
      const submitted = sheet.value(`F${row}`);
      document.entrant(editions.get("7"), String(name), {
        discordId: asDiscordId(sheet.value(`C${row}`)),
        seed: asInteger(sheet.value(`A${row}`)),
        details: {
          signup: {
            gpi_rank: sheet.value(`D${row}`),
            gpi: sheet.value(`E${row}`),
            submitted_at: typeof submitted === "number" ? serialToIso(submitted) : submitted ?? null,
          },
        },
      });
    }
  }

  // Season 6: form answers scored into seed points, like the Lightning Cup.
  if (editions.has("6") && workbook.has("Qualifier Responses")) {
    const edition = editions.get("6");
    const form = workbook.sheet("Qualifier Responses");
    document.importedTab("Qualifier Responses");
    for (let row = 2; row <= form.lastRowInColumn("B", 2); row += 1) {
      const name = form.value(`B${row}`);
      if (isBlank(name)) continue;
      const entrant = document.entrant(edition, String(name), {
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
        document.expect("Qualifier Responses", `G${row}`, form.value(`G${row}`), {
          source: "seed_points", ...edition, entrant, field: "seed_points",
        });
      }
    }
    if (workbook.has("Season 6 Qualifiers")) {
      const seeds = workbook.sheet("Season 6 Qualifiers");
      document.importedTab("Season 6 Qualifiers");
      for (let row = 2; row <= seeds.lastRowInColumn("B", 2); row += 1) {
        const position = asInteger(seeds.value(`A${row}`));
        if (position === null) continue;
        const query = { source: "seed_list", ...edition, position };
        for (const [column, field] of [["A", "position"], ["B", "name"], ["C", "seed_points"]]) {
          if (seeds.isFormula(`${column}${row}`)) {
            document.expect("Season 6 Qualifiers", `${column}${row}`, seeds.value(`${column}${row}`), { ...query, field });
          }
        }
      }
    }
  }
}

export function build(workbook) {
  const document = new ResultsDocument(key);
  const competition = document.competition({
    key: "superleague", name: "Super League", kind: "league", routePath: "/superleague/", sortOrder: 20,
  });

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

  const seasons = workbook.sheetNames()
    .map((tab) => /^Season ([0-9]+)$/.exec(tab)?.[1])
    .filter(Boolean)
    .sort((a, b) => Number(a) - Number(b));
  const editions = new Map();
  for (const season of seasons) {
    // The rank-to-points scale belongs to the season whose sign-up form used it.
    const settings = season === "6" && workbook.has("Qualifier Responses") ? { global_rating_scale: scale } : {};
    editions.set(season, document.edition(competition, {
      key: season, label: `Season ${season}`, ordinal: Number(season), settings,
    }));
  }

  importSignups(document, editions, workbook);
  for (const season of seasons) {
    const edition = editions.get(season);
    importQualifier(document, edition, workbook, season);
    importSeasonTab(document, edition, workbook, `Season ${season}`, {
      stageKey: "regular", stageLabel: "Regular season", sortOrder: 4, withPlayoffs: true,
    });
    if (workbook.has(`Season ${season} Promotions`)) {
      importSeasonTab(document, edition, workbook, `Season ${season} Promotions`, {
        stageKey: "promotions", stageLabel: "Promotions", sortOrder: 6, withPlayoffs: false,
      });
    }
  }

  // Discord IDs: an ID and a name per row, in either order.
  if (workbook.has("Discord IDs")) {
    const ids = workbook.sheet("Discord IDs");
    document.importedTab("Discord IDs");
    for (let row = 1; row <= Math.max(ids.lastRowInColumn("A", 1), ids.lastRowInColumn("B", 1)); row += 1) {
      const left = ids.value(`A${row}`);
      const right = ids.value(`B${row}`);
      const discordId = asDiscordId(left) ?? asDiscordId(right);
      const name = asDiscordId(left) ? right : left;
      if (!discordId || isBlank(name)) continue;
      for (const edition of editions.values()) document.linkDiscordId(edition, String(name), discordId);
    }
  }

  for (const tab of workbook.sheetNames()) {
    if (/^Help$/i.test(tab)) document.skippedTab(tab, "instructions for editors, not results");
  }
  return document;
}
