// Small invented workbooks in the same layout as the real ones, for unit
// tests and for exercising the importer and parity check without real data.
// Every name, ID and score here is made up. Formula cells carry the value the
// sheet's formula would have produced, worked out by hand.

import { workbookFromObject } from "./xlsx.mjs";

const f = (formula, value) => ({ f: formula, v: value });

// World Golf Masters: a four-player qualifier and a four-player bracket.
function masters() {
  const winner = (a, b, row) => `IF(AND(${a}${row}="",${b}${row}=""),"",IF(${a}${row}>${b}${row},${a === "N" ? "J" : "B"}${row},${a === "N" ? "O" : "J"}${row}))`;
  return workbookFromObject({
    Qualifiers: {
      A1: "ID", B1: "Name", C1: "Qualifications", E1: "ID", F1: "Qualifiers",
      H1: "Match", I1: "Round", J1: "Player 1", K1: 1, L1: 2, M1: 3, N1: "Score",
      O1: "Player 2", P1: 1, Q1: 2, R1: 3, S1: "Score", T1: "Winner",
      A2: "900000000000000101", B2: "Ada Example", C2: "Defending Champion",
      A3: "900000000000000102", B3: "BEN SAMPLE", C3: "League Winner",
      F2: "Quinn One", F3: "Quinn Two", F4: "Quinn Three", F5: "Quinn Four",
      H2: 1, I2: "R4", J2: f("F2", "Quinn One"), K2: -10, L2: -11, N2: 2,
      O2: f("F5", "Quinn Four"), P2: -9, Q2: -9, S2: 0, T2: f(winner("N", "S", 2), "Quinn One"),
      H3: 2, I3: "R4", J3: f("F3", "Quinn Two"), K3: -8, L3: -12, M3: -9, N3: 1,
      O3: f("F4", "Quinn Three"), P3: -9, Q3: -10, R3: -11, S3: 2, T3: f(winner("N", "S", 3), "Quinn Three"),
      // A level score goes to player 2, and one typed score is enough.
      H4: 3, I4: "Final", J4: f("T2", "Quinn One"), N4: 1,
      O4: f("T3", "Quinn Three"), S4: 1, T4: f(winner("N", "S", 4), "Quinn Three"),
    },
    Bracket: {
      A1: "Round", B1: "Player 1", C1: 1, D1: 2, E1: 3, F1: 4, G1: 5, H1: "SD", I1: "Score",
      J1: "Player 2", K1: 1, L1: 2, M1: 3, N1: 4, O1: 5, P1: "SD", Q1: "Score", R1: "Winner",
      A2: "R4", B2: "Ada Example", C2: -12, D2: -13, E2: "-", H2: "-", I2: 2,
      J2: "Quinn Three", K2: -10, L2: -11, M2: "-", P2: "-", Q2: 0, R2: f(winner("I", "Q", 2), "Ada Example"),
      A3: "R4", B3: "Ben Sample", C3: -11, D3: -12, E3: -10, H3: -1, I3: 1,
      J3: "Cy Placeholder", K3: -12, L3: -11, M3: -10, P3: -2, Q3: 2, R3: f(winner("I", "Q", 3), "Cy Placeholder"),
      // Only player 1 has a score typed: the formula still names a winner.
      A4: "Final", B4: f("R2", "Ada Example"), I4: 3,
      J4: f("R3", "Cy Placeholder"), R4: f(winner("I", "Q", 4), "Ada Example"),
    },
    "Discord IDs": {
      A1: "Ada Example", B1: "900000000000000101",
      A2: "Ben Sample", B2: "900000000000000102",
      A3: "Cy Placeholder", B3: "900000000000000103",
    },
  });
}

// World Championship: four seeded players, a forfeit and a third-place match.
function championship() {
  const seed = (column, row) => `IFERROR(INDEX(Field!$A$1:$A$64,MATCH(${column}${row},Field!$B$1:$B$64,0)),"")`;
  const winner = (row) => `IF(OR(E${row}="",Q${row}=""),"",IF(E${row}>Q${row},D${row},P${row}))`;
  const loser = (row) => `IF(AB${row}="","",IF(AB${row}=D${row},P${row},D${row}))`;
  const row = (number, round, a, b, cells) => {
    const line = number + 2;
    return {
      [`A${line}`]: number, [`B${line}`]: round,
      [`C${line}`]: f(seed("D", line), a.seed), [`D${line}`]: f(a.formula, a.name),
      [`O${line}`]: f(seed("P", line), b.seed), [`P${line}`]: f(b.formula, b.name),
      [`AA${line}`]: f(winner(line), cells.winner), [`AB${line}`]: f(`AA${line}`, cells.winner),
      [`AC${line}`]: f(loser(line), cells.loser),
      ...Object.fromEntries(Object.entries(cells.typed ?? {}).map(([column, value]) => [`${column}${line}`, value])),
    };
  };
  return workbookFromObject({
    Field: {
      A1: 1, B1: "Seed One", C1: "900000000000000201",
      A2: 2, B2: "Seed Two", C2: "900000000000000202",
      A3: 3, B3: "Seed Three", C3: "900000000000000203",
      A4: 4, B4: "Seed Four",
    },
    Bracket: {
      A1: "Synthetic Championship",
      A2: "Match", B2: "Round", C2: "#", D2: "Player 1", E2: "Score", O2: "#", P2: "Player 2", Q2: "Score",
      AA2: "Winner", AB2: "Winner (auto)", AC2: "Loser (auto)",
      ...row(1, "SF", { seed: 1, formula: "Field!B1", name: "Seed One" }, { seed: 4, formula: "Field!B4", name: "Seed Four" },
        { winner: "Seed One", loser: "Seed Four", typed: { E: 2, F: -12, G: -11, Q: 0, R: -9, S: -10 } }),
      ...row(2, "SF", { seed: 2, formula: "Field!B2", name: "Seed Two" }, { seed: 3, formula: "Field!B3", name: "Seed Three" },
        { winner: "Seed Three", loser: "Seed Two", typed: { E: "F", Q: "W" } }),
      ...row(3, "Final", { seed: 1, formula: "AB3", name: "Seed One" }, { seed: 3, formula: "AB4", name: "Seed Three" },
        { winner: "Seed Three", loser: "Seed One", typed: { E: 1, F: "-", G: -10, H: -9, Q: 2, R: "-", S: -12, T: -11 } }),
      ...row(4, "3rd", { seed: 4, formula: "AC3", name: "Seed Four" }, { seed: 2, formula: "AC4", name: "Seed Two" },
        { winner: "", loser: "", typed: {} }),
    },
  });
}

// The Noptational: three players, an over-par score written "(+)1", a level
// total typed as text, and a name spelled differently on the totals tab.
function noptational() {
  return workbookFromObject({
    "Round Scores (2026)": {
      A1: "Name ",
      B1: "Level 1: \"Classic\" 9 - Round 1 (-12)", C1: "Level 1: \"Classic\" 9 - Round 2 (-12)",
      D1: "Level 2: \"Resort\" 9 - Round 1 (-10)", E1: "Level 2: \"Resort\" 9 - Round 1 (-10)",
      F1: "Level 3: \"Bonus\" 3  - Round 1 (-3)", G1: "Level 3: \"Bonus\" 3  - Round 2 (-3)",
      H1: "Level 3: \"Bonus\" 3  - Round 3 (-3)",
      I1: "Level 4: \"Full\" 18 - Round 1 (-22)", J1: "Level 4: \"Full\" 18 - Round 2 (-22)",
      A2: "Nia Sample\nnia_s", B2: -12, C2: -11, D2: -9, E2: -10, F2: -3, G2: -2, H2: "(+)1", I2: -20, J2: -19,
      A3: "Omar Test\nomar99", B3: -10, C3: -9, D3: -8,
      A4: "Pia Mock\npia_m",
    },
    "Total Scores (2026)": {
      A1: "Name ", B1: "Total Score: Level 1", C1: "Total Score: Level 2", D1: "Total Score: Level 3",
      E1: "Total Score: Level 4", F1: "Final Total Score",
      A2: "Nia Sample\nnia_s", B2: -23, C2: -19, D2: "-4", E2: -39, F2: f("SUM(B2:E2)", -81),
      A3: "Omar T.\nomar99", C3: -8, D3: "DQ", F3: f("SUM(B3:E3)", -8),
      A4: "Pia Mock\npia_m", B4: 0, F4: f("SUM(B4:E4)", 0),
      A6: "Key",
    },
  });
}

// World Open: sixteen sign-ups drawn into round 1, four players typed straight
// into the Round of 32, a bye, and a quarterfinal that is not played yet. The
// values are worked out here the way the sheet's formulas would.
function worldopen() {
  const results = { A1: "Initial Field", C1: "Matches", H1: "Round 2", J1: "Matches", O1: "Round of 32",
    Q1: "Matches", S1: "First to 3", V1: "Round of 16", X1: "Matches", Z1: "First to 3",
    AC1: "Quarterfinals", AE1: "Matches", AG1: "First to 4", AJ1: "Semifinals" };
  const tabs = {};
  const signups = { A1: "Timestamp", B1: "Name", C1: "Time zone" };
  const players = Array.from({ length: 16 }, (unused, index) => `Open Player ${String(index + 1).padStart(2, "0")}`);
  players.forEach((name, index) => {
    signups[`A${index + 2}`] = 46000 + index / 10;
    signups[`B${index + 2}`] = name;
    signups[`C${index + 2}`] = "UTC";
    results[`A${index + 2}`] = f(`'2026 Sign-ups'!B${index + 2}`, name);
  });

  // One round drawn through a helper tab. `field` is the list of results-tab
  // cells the helper indexes; `draw` is the typed order.
  const drawRound = (helper, field, draw, columns, scores, typed = {}, lookup = "VLOOKUP(D#,$A$1:$B$64,2)") => {
    const tab = {};
    field.forEach((cell, index) => {
      tab[`A${index + 1}`] = index + 1;
      tab[`B${index + 1}`] = f(`'2026 Results'!${cell.ref}`, cell.name);
    });
    const drawn = draw.map((number) => field[number - 1].name);
    draw.forEach((number, index) => {
      tab[`D${index + 1}`] = number;
      tab[`E${index + 1}`] = f(lookup.replace("#", index + 1), drawn[index]);
    });
    const rows = [];
    for (let match = 0; match < draw.length / 2; match += 1) {
      const row = match + 2;
      tab[`G${match + 1}`] = match === 0 ? f("WRAPROWS(E1:E64,2)", drawn[0]) : drawn[match * 2];
      tab[`H${match + 1}`] = drawn[match * 2 + 1];
      const a = typed[`${columns.a}${row}`] ?? drawn[match * 2];
      const b = typed[`${columns.b}${row}`] ?? drawn[match * 2 + 1];
      results[`${columns.a}${row}`] = typed[`${columns.a}${row}`] ?? f(`'${helper}'!G${match + 1}`, a);
      results[`${columns.b}${row}`] = typed[`${columns.b}${row}`] ?? f(`'${helper}'!H${match + 1}`, b);
      const [scoreA, scoreB] = scores[match] ?? ["", ""];
      if (scoreA !== "") results[`${columns.scoreA}${row}`] = scoreA;
      if (scoreB !== "") results[`${columns.scoreB}${row}`] = scoreB;
      rows.push({ row, a, b, scoreA, scoreB });
    }
    tabs[helper] = tab;
    return rows;
  };
  const scoreWinner = (match) => (match.scoreA === "" || match.scoreB === "" ? "" : match.scoreA > match.scoreB ? match.a : match.b);

  const roundOne = drawRound(
    "Helper Round 1",
    players.map((name, index) => ({ ref: `A${index + 2}`, name })),
    [12, 3, 7, 16, 1, 9, 14, 5, 2, 11, 8, 13, 6, 10, 4, 15],
    { a: "C", scoreA: "D", b: "E", scoreB: "F" },
    [[2, 0], [1, 2], [2, 1], [0, 2], [2, 2], [2, 0], [1, 2], ["", ""]],
    { E9: "bye" },
  );
  const fieldTwo = roundOne.map((match) => {
    const { row } = match;
    const name = match.a === "bye" ? match.b : match.b === "bye" ? match.a : scoreWinner(match);
    results[`H${row}`] = f(`IF(C${row}="bye",E${row},IF(E${row}="bye",C${row},IF(OR(D${row}="",F${row}=""),"",IF(D${row}>F${row},C${row},E${row}))))`, name);
    return { ref: `H${row}`, name };
  });

  const roundTwo = drawRound("Helper Round 2", fieldTwo, [8, 1, 4, 5, 2, 7, 6, 3],
    { a: "J", scoreA: "K", b: "L", scoreB: "M" }, [[2, 1], [0, 2], [2, 0], [1, 2]]);
  const fieldThree = ["Invited One", "Invited Two", "Invited Three", "Invited Four"].map((name, index) => {
    results[`O${index + 2}`] = name;
    return { ref: `O${index + 2}`, name };
  });
  roundTwo.forEach((match) => {
    const row = match.row + 4;
    const name = scoreWinner(match);
    results[`O${row}`] = f(`IF(OR(K${match.row}="",M${match.row}=""),"",IF(K${match.row}>M${match.row},J${match.row},L${match.row}))`, name);
    fieldThree.push({ ref: `O${row}`, name });
  });

  const guarded = "IFERROR(VLOOKUP(D#,$A$1:$B$64,2),\"\")";
  const roundThree = drawRound("Helper Round 3", fieldThree, [5, 2, 1, 8, 7, 3, 4, 6],
    { a: "Q", scoreA: "R", b: "S", scoreB: "T" }, [[3, 1], [2, 3], [3, 0], [3, 2]], {}, guarded);
  const fieldFour = roundThree.map((match) => {
    const { row } = match;
    const name = scoreWinner(match);
    results[`V${row}`] = f(`IF(OR(R${row}="",T${row}=""),"",IF(R${row}>T${row},Q${row},S${row}))`, name);
    return { ref: `V${row}`, name };
  });
  const roundFour = drawRound("Helper Round 4", fieldFour, [3, 1, 4, 2],
    { a: "X", scoreA: "Y", b: "Z", scoreB: "AA" }, [[3, 2], [1, 3]], {}, guarded);
  roundFour.forEach((match) => {
    const { row } = match;
    results[`AC${row}`] = f(`IF(OR(Y${row}="",AA${row}=""),"",IF(Y${row}>AA${row},X${row},Z${row}))`, scoreWinner(match));
  });
  // Quarterfinal: straight references to the winner cells, no scores yet.
  results.AE2 = f("AC2", scoreWinner(roundFour[0]));
  results.AG2 = f("AC3", scoreWinner(roundFour[1]));
  results.AJ2 = f("IF(OR(AF2=\"\",AH2=\"\"),\"\",IF(AF2>AH2,AE2,AG2))", "");

  return workbookFromObject({
    "2026 Sign-ups": signups,
    "Discord IDs": {
      A1: "Open Player 01", B1: "900000000000000301",
      A2: "Invited Two", B2: "900000000000000302",
      A3: "Not Entered", B3: "900000000000000303",
    },
    "2026 Results": results,
    ...tabs,
  });
}

// Lightning Cup: four form answers (two level on seed points), a forfeit with
// the winner typed over the formula, and a final level on score.
function lightningcup() {
  const points = (row) => `SUM(0-C${row},0-D${row},E${row},VLOOKUP(F${row},'Global Ratings'!$A$1:$B$30,2,FALSE))`;
  const seed = (column, row) => `IFERROR(INDEX(Seeds!$A$1:$A$64,MATCH(${column}${row},Seeds!$C$1:$C$64,0)),"")`;
  const typed = (row) => `IF(OR(F${row}="",I${row}=""),"",IF(F${row}>I${row},E${row},H${row}))`;
  const auto = (row) => `IF(J${row}<>"",J${row},IF(OR(H${row}="BYE",H${row}=""),E${row},IF(OR(E${row}="BYE",E${row}=""),H${row},"")))`;
  const loser = (row) => `IF(K${row}="","",IF(OR(E${row}="",H${row}=""),"",IF(K${row}=E${row},H${row},E${row})))`;
  const computed = (value) => f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),0)", value);
  return workbookFromObject({
    "Form Responses": {
      A1: "Timestamp", B1: "Name", C1: "9-hole best", D1: "18-hole best", E1: "Best rating", F1: "Peak rank",
      G1: "Seed Points", H1: "Discord ID",
      A2: 46100.5, B2: "Lena Fixture", C2: -15, D2: -25, E2: 60, F2: "∞0", G2: f(points(2), 120), H2: "900000000000000401",
      A3: 46100.6, B3: "Milo Fixture", C3: -14, D3: -24, E3: 55, F3: "S1", G3: f(points(3), 104), H3: "900000000000000402",
      A4: 46100.7, B4: "Nora Fixture", C4: -15, D4: -25, E4: 60, F4: "∞0", G4: f(points(4), 120), H4: "900000000000000403",
      A5: 46100.8, B5: "Otis Fixture", C5: -10, D5: -20, E5: 50, F5: "A21", G5: f(points(5), 81), H5: "900000000000000404",
    },
    "Global Ratings": { A1: "E- through A20", B1: 0, A2: "A21", B2: 1, A3: "S1", B3: 11, A4: "∞0", B4: 20 },
    Seeds: {
      A1: 1, B1: f("IFERROR(__xludf.DUMMYFUNCTION(\"SORT('Form Responses'!A2:H1062,7,FALSE,3,TRUE,4,TRUE,5,FALSE)\"),1)", 1),
      C1: computed("Lena Fixture"), D1: computed(120), E1: computed("900000000000000401"), F1: 1,
      A2: 2, B2: computed(2), C2: computed("Nora Fixture"), D2: computed(120), E2: computed("900000000000000403"), F2: 1,
      A3: 3, B3: computed(3), C3: computed("Milo Fixture"), D3: computed(104), E3: computed("900000000000000402"), F3: 1,
      A4: 4, B4: computed(4), C4: computed("Otis Fixture"), D4: computed(81), E4: computed("900000000000000404"), F4: 1,
    },
    Bracket: {
      H1: "Locked?", I1: "yes",
      A2: "Match", B2: "Round", C2: "Region", D2: "#", E2: "Player 1", F2: "Score", G2: "#", H2: "Player 2",
      I2: "Score", J2: "Winner (type)", K2: "Winner (auto)", L2: "Loser (auto)", M2: "Notes",
      O2: 1, P2: 2, Q2: 3, R2: 1, S2: 2, T2: 3,
      A3: "R4 – Semifinals",
      A4: 1, B4: "R4", C4: 1, D4: f(seed("E", 4), 1), E4: f("Seeds!C1", "Lena Fixture"), F4: 2,
      G4: f(seed("H", 4), 4), H4: f("Seeds!C4", "Otis Fixture"), I4: 0,
      J4: f(typed(4), "Lena Fixture"), K4: f(auto(4), "Lena Fixture"), L4: f(loser(4), "Otis Fixture"),
      O4: 3, P4: 3, R4: 1, S4: 0,
      A5: 2, B5: "R4", C5: 1, D5: f(seed("E", 5), 2), E5: f("Seeds!C2", "Nora Fixture"),
      G5: f(seed("H", 5), 3), H5: f("Seeds!C3", "Milo Fixture"), I5: "F",
      J5: "Nora Fixture", K5: f(auto(5), "Nora Fixture"), L5: f(loser(5), "Milo Fixture"), M5: "Forfeit",
      A6: 3, B6: "Final", D6: f(seed("E", 6), 1), E6: f("K4", "Lena Fixture"), F6: 1,
      G6: f(seed("H", 6), 2), H6: f("K5", "Nora Fixture"), I6: 1,
      J6: f(typed(6), "Nora Fixture"), K6: f(auto(6), "Nora Fixture"), L6: f(loser(6), "Lena Fixture"),
    },
    Sheet6: { A1: "scratch" },
  });
}

// World Cup: one year with a four-team group, a forfeit, a bye and a short
// knockout stage, plus two archived ranked seasons. No formulas, as in the
// real workbook.
function worldcup({ includePagePeriods = false } = {}) {
  const event = {
    A1: "Rosters", E1: "Group Stage", S1: "Final Stage",
    A2: "Alpha", B2: "Al One", C2: "900000000000000511", A3: "Alpha", B3: "Al Two", C3: "900000000000000512",
    A4: "Bravo", B4: "Bea One", C4: "900000000000000513", A5: "Bravo", B5: "Bea Two",
    A6: "Charlie", B6: "Cal One", C6: "900000000000000515", A7: "Delta", B7: "Dee One", C7: "900000000000000516",
    E2: "Group A", F2: "Pts", G2: "Diff", H2: "W-L-S",
    E3: "Alpha", F3: "6", G3: "-10", H3: "3-0-0",
    E4: "Bravo", F4: 4, G4: "-5", H4: "2-1-0",
    E5: "Charlie", F5: 2, G5: "+3", H5: "1-2-0",
    E6: "Delta", F6: "0", G6: "12", H6: "0-3-0",
    J2: "Alpha", K2: 2, J3: "Delta", K3: 0, J5: "Bravo", K5: "W", J6: "Charlie", K6: "F",
    M2: "Alpha", N2: 2, M3: "Charlie", N3: 1, M5: "Bravo", N5: "W", M6: "Bye",
    P2: "Alpha", Q2: 2, P3: "Bravo", Q3: 0, P5: "Charlie", Q5: 2, P6: "Delta", Q6: 1,
    S2: 1, T2: "SF", U2: "Alpha", V2: 2, W2: "Delta", X2: 0,
    S3: 2, T3: "SF", U3: "Bravo", V3: "W", W3: "Bye",
    S4: 3, T4: "F", U4: "Alpha", V4: 3, W4: "Bravo", X4: 1,
  };
  return workbookFromObject({
    Checklist: { A1: "Send invitations" },
    "Ranked Seasons 1-6": {
      A1: "SEASON 1", A2: 1, B2: "900000000000000501", C2: "Rank Holder", D2: 2404, A3: 2, C3: "No Id Player", D3: 2314.5,
      F1: "SEASON 2", F2: 1, G2: "900000000000000502", H2: "Second Season", I2: 2593,
    },
    "World Cup 2024": event,
    ...(includePagePeriods ? { "World Cup 2025": event } : {}),
  });
}

// Super League: Season 7 with a qualifier (a bye, a loser dropping into the
// losers bracket, a final not yet played), two divisions, a withdrawn player,
// a capped difference, a level match, playoffs with a "NO CONTEST" row and a
// promotion group; Season 6 with the older formulas and form-based seeding.
function superleague() {
  const lookup = (column, row, exact = true) => `IFERROR(VLOOKUP(${column}${row},$A:$B,2${exact ? ",FALSE" : ""}),"")`;
  const record = (last, row, letter) => `COUNTIFS($L$2:$L$${last},$B${row},$S$2:$S$${last},"${letter}")+COUNTIFS($U$2:$U$${last},$B${row},$AB$2:$AB$${last},"${letter}")`;
  const sumif = (last, row, a, b) => `SUMIFS(${a}$2:${a}$${last},$L$2:$L$${last},$B${row})+SUMIFS(${b}$2:${b}$${last},$U$2:$U$${last},$B${row})`;
  const header = { B1: "Name", C1: "Matches", E1: "Games", G1: "Dif", I1: "Wk", J1: "Div", K1: "#", L1: "Name", M1: "R1", N1: "R2", O1: "R3",
    P1: "W", Q1: "L", R1: "Dif", S1: "M", T1: "#", U1: "Name", V1: "R1", W1: "R2", X1: "R3", Y1: "W", Z1: "L", AA1: "Dif", AB1: "M" };
  const division = (row, name) => ({ [`B${row}`]: name, [`C${row}`]: "W", [`D${row}`]: "L", [`E${row}`]: "W", [`F${row}`]: "L", [`G${row}`]: f("\"+/-\"", "+/-") });
  // winsLast and lossesLast stretch a win-loss formula over a tiebreak row.
  const standing = (last, row, number, name, [wins, losses, won, lost, diff], { winsLast = last, lossesLast = last } = {}) => ({
    [`A${row}`]: number, [`B${row}`]: name,
    [`C${row}`]: f(record(winsLast, row, "W"), wins), [`D${row}`]: f(record(lossesLast, row, "L"), losses),
    [`E${row}`]: f(sumif(last, row, "P", "Y"), won), [`F${row}`]: f(sumif(last, row, "Q", "Z"), lost),
    [`G${row}`]: f(sumif(last, row, "R", "AA"), diff),
  });
  // The eight derived cells of a match row, in either formula style.
  const derived = (row, style, values) => {
    const guard = style === "counta" ? `COUNTA(M${row}:O${row},V${row}:X${row})=0` : `ISBLANK({M${row}:N${row};V${row}:W${row}})`;
    const [won, lost, diff, result, wonB, lostB, diffB, resultB] = values ?? ["", "", "", "", "", "", "", ""];
    if (style === "isblank") {
      // Seasons 4 to 6 and the playoff rows: cell-by-cell comparisons.
      const count = (a, b, sign) => `COUNTIFS({${a[0]}${row}${sign}${b[0]}${row},${a[1]}${row}${sign}${b[1]}${row},${a[2]}${row}${sign}${b[2]}${row}}, TRUE)`;
      const capped = (a, b) => [0, 1, 2].map((i) => `IF(${a[i]}${row}-${b[i]}${row}<-5,-5,${a[i]}${row}-${b[i]}${row})`).join("+");
      const A = ["M", "N", "O"];
      const B = ["V", "W", "X"];
      return {
        [`P${row}`]: f(`IF(${guard},"",${count(A, B, "<")})`, won),
        [`Q${row}`]: f(`IF(${guard},"",${count(A, B, ">")})`, lost),
        [`R${row}`]: f(`IF(${guard},"",${capped(A, B)})`, diff),
        [`S${row}`]: f(`IF(P${row}="","",IF(P${row}>Y${row},"W","L"))`, result),
        [`Y${row}`]: f(`IF(${guard},"",${count(B, A, "<")})`, wonB),
        [`Z${row}`]: f(`IF(${guard},"",${count(B, A, ">")})`, lostB),
        [`AA${row}`]: f(`IF(${guard},"",${capped(B, A)})`, diffB),
        [`AB${row}`]: f(`IF(Y${row}="","",IF(Y${row}>P${row},"W","L"))`, resultB),
      };
    }
    return {
      [`P${row}`]: f(`IF(${guard},"",COUNTIF(M${row}:O${row}<V${row}:X${row},TRUE))`, won),
      [`Q${row}`]: f(`IF(${guard},"",COUNTIF(M${row}:O${row}>V${row}:X${row},TRUE))`, lost),
      [`R${row}`]: f(`IF(${guard},"",SUM(IF(M${row}:O${row}-V${row}:X${row}<-5,-5,M${row}:O${row}-V${row}:X${row})))`, diff),
      [`S${row}`]: f(`IF(P${row}="","",IF(P${row}>Y${row},"W","L"))`, result),
      [`Y${row}`]: f(`IF(${guard},"",COUNTIF(V${row}:X${row}<M${row}:O${row},TRUE))`, wonB),
      [`Z${row}`]: f(`IF(${guard},"",COUNTIF(V${row}:X${row}>M${row}:O${row},TRUE))`, lostB),
      [`AA${row}`]: f(`IF(${guard},"",SUM(IF(V${row}:X${row}-M${row}:O${row}<-5,-5,V${row}:X${row}-M${row}:O${row})))`, diffB),
      [`AB${row}`]: f(`IF(Y${row}="","",IF(Y${row}>P${row},"W","L"))`, resultB),
    };
  };
  const label = (row, first, prefix = "") => `IF(OR(LOWER(TRIM(D${row}))="bye",LOWER(TRIM(G${row}))="bye"),"BYE",${prefix ? `"${prefix}" & ` : ""}COUNTIFS($D$${first}:D${row},"<>*bye*",$G$${first}:G${row},"<>*bye*"))`;
  const seed = (column, row) => `IFERROR(INDEX('Season 7 Qualifiers'!$A$2:$A$68,MATCH(${column}${row},'Season 7 Qualifiers'!$B$2:$B$68,0)),"")`;
  const typedWinner = (row) => `IF(OR(E${row}="",H${row}=""),"",IF(E${row}>H${row},D${row},G${row}))`;
  const autoWinner = (row) => `IF(I${row}<>"",I${row},IF(G${row}="BYE",D${row},IF(D${row}="BYE",G${row},"")))`;
  const autoLoser = (row) => `IF(J${row}="","",IF(OR(D${row}="",G${row}=""),"",IF(J${row}=D${row},G${row},D${row})))`;
  const setup = (row) => `IF('S7 Setup'!$B$${row}<>"",'S7 Setup'!$B$${row},"BYE")`;
  const dropped = (row) => `IF('S7 Winners Bracket'!K${row}="","Loser of " & 'S7 Winners Bracket'!A${row},'S7 Winners Bracket'!K${row})`;
  const bracketHeader = { A3: "Match", B3: "Round", C3: "#", D3: "Player 1", E3: "Score", F3: "#", G3: "Player 2", H3: "Score",
    I3: "Winner (type)", J3: "Winner (auto)", K3: "Loser (auto)", L3: "Notes" };

  return workbookFromObject({
    "Season 7": {
      ...header,
      ...division(2, "Division 1"),
      ...standing(7, 3, 1, "Reg One", [1, 1, 3, 2, 0]),
      ...standing(7, 4, 2, "Reg Two", [0, 1, 0, 2, 2]),
      ...standing(7, 5, 3, "Reg Three", [1, 0, 2, 1, -2]),
      ...division(6, "Division 2"),
      // The sheet credits Reg Four and Reg Five with a 2-0 win each over the
      // withdrawn Reg Gone; the database leaves those two matches out.
      ...standing(7, 7, 11, "Reg Four", [1, 1, 3, 1, -6]),
      ...standing(7, 8, 12, "Reg Five", [1, 1, 3, 1, 5]),
      ...standing(7, 9, 13, "Reg Gone", [0, 2, 0, 4, 4]),
      // Week 1: a straight win, then a level match with a difference capped at -5.
      I2: f("SORT({1,1,1;1,2,11;2,1,1;2,1,2})", 1), J2: 1, K2: 1, L2: f(lookup("K", 2), "Reg One"), M2: -13, N2: -11,
      T2: f("MAP(I2:I5,K2:K5,LAMBDA(w,s,s+1))", 2), U2: f(lookup("T", 2), "Reg Two"), V2: -12, W2: -10,
      ...derived(2, "counta", [2, 0, -2, "W", 0, 2, 2, "L"]),
      I3: 1, J3: 2, K3: 11, L3: f(lookup("K", 3), "Reg Four"), M3: -10, N3: -20, O3: -11,
      T3: 12, U3: f(lookup("T", 3), "Reg Five"), V3: -11, W3: -12, X3: -11,
      ...derived(3, "counta", [1, 1, -4, "L", 1, 1, 7, "L"]),
      // Week 2: a third round entered on one side only. The range formulas
      // rank the blank beside it above the 0, so the 0 takes that game, while
      // the difference reads the blank as 0. Then a match not played.
      I4: 2, J4: 1, K4: 1, L4: f(lookup("K", 4), "Reg One"), M4: -3, N4: -3, O4: 0,
      T4: 3, U4: f(lookup("T", 4), "Reg Three"), V4: -4, W4: -4,
      ...derived(4, "counta", [1, 2, 2, "L", 2, 1, -2, "W"]),
      I5: 2, J5: 1, K5: 2, L5: f(lookup("K", 5), "Reg Two"), T5: 3, U5: f(lookup("T", 5), "Reg Three"),
      ...derived(5, "counta", null),
      // Week 3: a withdrawn player, whose matches hold placeholder scores:
      // 0s for the withdrawn player against -1s for the opponent.
      I6: 3, J6: 2, K6: 11, L6: f(lookup("K", 6), "Reg Four"), M6: -1, N6: -1,
      T6: 13, U6: f(lookup("T", 6), "Reg Gone"), V6: 0, W6: 0,
      ...derived(6, "counta", [2, 0, -2, "W", 0, 2, 2, "L"]),
      I7: 3, J7: 2, K7: 13, L7: f(lookup("K", 7), "Reg Gone"), M7: 0, N7: 0,
      T7: 12, U7: f(lookup("T", 7), "Reg Five"), V7: -1, W7: -1,
      ...derived(7, "counta", [0, 2, 2, "L", 2, 0, -2, "W"]),
      // Playoffs: typed seeds and names, the older formulas.
      K9: 1, L9: "Reg Three", M9: -12, N9: -13, T9: 4, U9: "Reg One", V9: -11, W9: -9,
      ...derived(9, "isblank", [2, 0, -5, "W", 0, 2, 5, "L"]),
      ...derived(10, "isblank", null),
      K11: 8, L11: "NO CONTEST", M11: 0, N11: 0, T11: 3, U11: "Reg Two", V11: -1, W11: -1,
      ...derived(11, "isblank", [0, 2, 2, "L", 2, 0, -2, "W"]),
    },
    "Season 7 Promotions": {
      ...header,
      ...division(2, "Promotion to D1"),
      ...standing(3, 3, 1, "Reg Two", [1, 0, 2, 0, -2]),
      ...standing(3, 4, 2, "Reg Four", [0, 1, 0, 2, 2]),
      I2: f("{1,\"D2\",1;2,\"D2\",1}", 1), J2: "D2", K2: 1, L2: f(lookup("K", 2), "Reg Two"), M2: -11, N2: -15,
      T2: f("{2;2}", 2), U2: f(lookup("T", 2), "Reg Four"), V2: -10, W2: -14,
      ...derived(2, "counta", [2, 0, -2, "W", 0, 2, 2, "L"]),
      I3: 2, J3: "D2", K3: 1, L3: f(lookup("K", 3), "Reg Two"), T3: 2, U3: f(lookup("T", 3), "Reg Four"),
      ...derived(3, "counta", null),
    },
    "Discord IDs": { A1: "900000000000000601", B1: "Reg One", A2: "900000000000000602", B2: "Quali One" },
    "Season 7 Qualifiers": {
      A1: "seed", B1: "display name", C1: "Discord ID", D1: "GPI Rank", E1: "GPI", F1: "signed up",
      A2: 1, B2: "Quali One", C2: "900000000000000602", D2: 3, E2: 1600.5, F2: "2026-01-01T10:00:00.000Z",
      A3: 2, B3: "Quali Two", C3: "900000000000000603", D3: 5, E3: 1590, F3: "2026-01-01T11:00:00.000Z",
      A4: 3, B4: "Quali Three", C4: "900000000000000604", D4: 9, E4: 1500, F4: "2026-01-02T09:00:00.000Z",
    },
    "S7 Setup": {
      A1: "Bracket setup", A4: "Seed", B4: "Player Name", C4: "Notes",
      A5: 1, B5: f("'Season 7 Qualifiers'!B2", "Quali One"),
      A6: 2, B6: f("'Season 7 Qualifiers'!B3", "Quali Two"),
      A7: 3, B7: f("'Season 7 Qualifiers'!B4", "Quali Three"),
      A8: 4, B8: f("'Season 7 Qualifiers'!B5", ""),
    },
    "S7 Winners Bracket": {
      A1: "Winners Bracket", ...bracketHeader, A4: "R4 – Semifinals",
      A5: f(label(5, 5), "BYE"), B5: "R4", C5: f(seed("D", 5), 1), D5: f(setup(5), "Quali One"),
      F5: f(seed("G", 5), ""), G5: f(setup(8), "BYE"), I5: f(typedWinner(5), ""),
      J5: f(autoWinner(5), "Quali One"), K5: f(autoLoser(5), "BYE"),
      A6: f(label(6, 5), 1), B6: "R4", C6: f(seed("D", 6), 2), D6: f(setup(6), "Quali Two"), E6: 1,
      F6: f(seed("G", 6), 3), G6: f(setup(7), "Quali Three"), H6: 2, I6: f(typedWinner(6), "Quali Three"),
      J6: f(autoWinner(6), "Quali Three"), K6: f(autoLoser(6), "Quali Two"), L6: "Loser → Division 2.",
      A7: f(label(7, 5), 2), B7: "Final", C7: f(seed("D", 7), 1), D7: f("J5", "Quali One"),
      F7: f(seed("G", 7), 3), G7: f("J6", "Quali Three"), I7: f(typedWinner(7), ""),
      J7: f(autoWinner(7), ""), K7: f(autoLoser(7), ""),
    },
    "S7 Losers Bracket": {
      A1: "Losers Bracket", ...bracketHeader,
      A4: f(label(4, 4, "L"), "BYE"), B4: "L1", C4: f(seed("D", 4), ""), D4: f(dropped(5), "BYE"),
      F4: f(seed("G", 4), 2), G4: f(dropped(6), "Quali Two"), I4: f(typedWinner(4), ""),
      J4: f(autoWinner(4), "Quali Two"), K4: f(autoLoser(4), "BYE"),
      A5: f(label(5, 4, "L"), "L1"), B5: "L2", C5: f(seed("D", 5), 2), D5: f("IF(J4=\"\",\"\",J4)", "Quali Two"),
      F5: f(seed("G", 5), ""), G5: f(dropped(7), "Loser of 2"), I5: f(typedWinner(5), ""),
      J5: f(autoWinner(5), ""), K5: f(autoLoser(5), ""),
    },
    "S7 Divisions": {
      A1: "Division Placements", A4: "Division", B4: "Player", C4: "Qualification",
      A5: 1, B5: f("'S7 Winners Bracket'!J7", ""), C5: "Winners Bracket Champion",
      A6: 2, B6: f("'S7 Winners Bracket'!K6", "Quali Two"), C6: "Winners Bracket SF Loser",
      A7: 3, B7: f("'S7 Losers Bracket'!J4", "Quali Two"), C7: "Losers Bracket L1 Winner",
    },
    "Season 6": {
      ...header,
      ...division(2, "Division 1"),
      // Row 4 is a tiebreak typed under the schedule. Only the win-loss
      // formulas of the two players in it were stretched to count it.
      ...standing(3, 3, 1, "Six One", [1, 1, 2, 0, -4], { winsLast: 4, lossesLast: 4 }),
      ...standing(3, 4, 2, "Six Two", [1, 1, 0, 2, 4], { winsLast: 4 }),
      I2: 1, J2: 1, K2: 1, L2: f(lookup("K", 2, false), "Six One"), M2: -11, N2: -11,
      T2: 2, U2: f(lookup("T", 2, false), "Six Two"), V2: -8, W2: -10,
      ...derived(2, "isblank", [2, 0, -4, "W", 0, 2, 4, "L"]),
      // Player 1's first round is blank: the older formulas show nothing yet.
      I3: 2, J3: 1, K3: f("IF(K2=0,\"\",K2+1)", 2), L3: f(lookup("K", 3, false), "Six Two"), N3: -10,
      T3: f("IF(T2=0,\"\",T2-1)", 1), U3: f(lookup("T", 3, false), "Six One"), V3: -9, W3: -9,
      ...derived(3, "isblank", null),
      L4: "Six Two", M4: -12, N4: -12, U4: "Six One", V4: -10, W4: -11,
      ...derived(4, "isblank", [2, 0, -3, "W", 0, 2, 3, "L"]),
    },
    "Qualifier Responses": {
      A1: "Timestamp", B1: "Name", C1: "9-hole best", D1: "18-hole best", E1: "Best rating", F1: "Peak rank", G1: "Seed Points",
      A2: 46064.4, B2: "Six Two", C2: -14, D2: -24, E2: 55, F2: "S1",
      G2: f("SUM(0-C2,0-D2,E2,VLOOKUP(F2,'Global Ratings'!$A$1:$B$30,2,FALSE))", 104),
      A3: 46064.5, B3: "Six One", C3: -15, D3: -27, E3: 66, F3: "∞0",
      G3: f("SUM(0-C3,0-D3,E3,VLOOKUP(F3,'Global Ratings'!$A$1:$B$30,2,FALSE))", 128),
    },
    "Season 6 Qualifiers": {
      A1: "Seed", B1: "Player", C1: "Value",
      A2: f("IFERROR(__xludf.DUMMYFUNCTION(\"SORT('Qualifier Responses'!A2:G999,7,FALSE,3,TRUE,4,TRUE,5,FALSE)\"),1)", 1),
      B2: f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),\"\")", "Six One"),
      C2: f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),0)", 128),
      A3: f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),0)", 2),
      B3: f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),\"\")", "Six Two"),
      C3: f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),0)", 104),
    },
    "Global Ratings": { A1: "E- through A20", B1: 0, A2: "A21", B2: 1, A3: "S1", B3: 11, A4: "∞0", B4: 20 },
    Help: { A1: "How to edit this sheet" },
  });
}

// Pro League: a stage tab with two teams level on score, players with fewer
// than three rounds, a week and a stage total that add up to exactly zero
// and solo players; the ranking lists beside it; a championship; an older
// single-tab season; All-Stars. The derived values are worked out here the
// way the sheet's formulas do, including the formula that shows a real total
// of 0 as blank, which the database deliberately does not copy.
function proleague({ includePagePeriods = false } = {}) {
  const ROUNDS = ["L", "M", "N", "O", "P", "Q", "R", "S"];
  const WEEKS = ["H", "I", "J", "K"];
  const sum = (values) => values.reduce((total, value) => total + value, 0);
  const blankZero = (value) => (value === 0 ? "" : value);

  // Lays out team blocks and solo players from row 4 and returns the cells
  // with every player's and team's derived values.
  const stageTab = (blocks, soloPlayers) => {
    const cells = { C3: "Team/Player", D3: "Score", E3: "1st", F3: "2nd", G3: "3rd", H3: "W1", I3: "W2", J3: "W3", K3: "W4",
      L3: "1-1", M3: "1-2", N3: "2-1", O3: "2-2", P3: "3-1", Q3: "3-2", R3: "4-1", S3: "4-2" };
    const players = [];
    const teams = [];
    const playerRow = (row, name, rounds, teamRow) => {
      const scores = rounds.filter((value) => typeof value === "number");
      const best = [...scores].sort((a, b) => a - b).slice(0, 3);
      const total = blankZero(sum(best));
      const weeks = [0, 1, 2, 3].map((week) => blankZero(sum([rounds[week * 2], rounds[week * 2 + 1]].filter((value) => typeof value === "number"))));
      cells[`C${row}`] = name;
      if (teamRow) cells[`B${row}`] = f(`$B$${teamRow}`, "");
      cells[`D${row}`] = f(`IF(SUM(E${row}:G${row})=0,"",SUM(E${row}:G${row}))`, total);
      ["E", "F", "G"].forEach((column, index) => {
        cells[`${column}${row}`] = f(`IFERROR(SMALL($L${row}:$S${row},${index + 1}),"")`, best[index] ?? "");
      });
      WEEKS.forEach((column, index) => {
        const [a, b] = [ROUNDS[index * 2], ROUNDS[index * 2 + 1]];
        cells[`${column}${row}`] = f(`IF(SUM(${a}${row},${b}${row})=0,"",SUM(${a}${row},${b}${row}))`, weeks[index]);
      });
      rounds.forEach((value, index) => {
        if (value !== null) cells[`${ROUNDS[index]}${row}`] = value;
      });
      const player = { name, row, total, weeks, counted: best.length };
      players.push(player);
      return player;
    };
    let row = 4;
    for (const block of blocks) {
      const teamRow = row;
      const members = block.players.map((player, index) => playerRow(teamRow + 1 + index, player[0], player[1], teamRow));
      const last = teamRow + 4;
      const team = { name: block.name, row: teamRow, total: sum(members.map((member) => member.total || 0)), counted: sum(members.map((member) => member.counted)) };
      teams.push(team);
      cells[`C${teamRow}`] = block.name;
      cells[`D${teamRow}`] = f(`SUM(D${teamRow + 1}:D${last})`, team.total);
      cells[`E${teamRow}`] = f(`"Rounds: " & COUNT(E${teamRow + 1}:G${last}) & "/12"`, `Rounds: ${team.counted}/12`);
      row = last + 1;
    }
    row += 1;
    cells[`C${row}`] = "Solo Players";
    const soloStart = row + 1;
    soloPlayers.forEach((player, index) => playerRow(soloStart + index, player[0], player[1], null));

    const rankIn = (list, value) => (value === "" ? "" : 1 + list.filter((other) => other !== "" && other < value).length);
    const totals = players.map((player) => player.total);
    for (const player of players) {
      cells[`A${player.row}`] = f(`IFERROR(RANK($D${player.row},{$D$5:$D$8;$D$10:$D$13;$D$${soloStart}:$D$101},TRUE),"")`, rankIn(totals, player.total));
    }
    const teamTotals = teams.map((team) => team.total);
    for (const team of teams) {
      cells[`A${team.row}`] = f(`INDEX($U$4:$U$70,MATCH(C${team.row},$W$4:$W$70,0))`, rankIn(teamTotals, team.total));
    }
    const sorted = (list, valueOf) => [...list].sort((a, b) => {
      const [left, right] = [valueOf(a), valueOf(b)];
      if (left === "" || right === "") return (left === "" ? 1 : 0) - (right === "" ? 1 : 0) || a.row - b.row;
      return left - right || a.row - b.row;
    });
    // Writes one ranking list: rank, name and score columns from a start row.
    const list = (columns, startRow, rows, valueOf, formula) => {
      const values = rows.map(valueOf);
      rows.forEach((entry, index) => {
        const at = startRow + index;
        cells[`${columns[0]}${at}`] = f(`IFERROR(RANK($${columns[2]}${at},$${columns[2]}$${startRow}:$${columns[2]}$${startRow + 20},TRUE),"")`, rankIn(values, values[index]));
        cells[`${columns[1]}${at}`] = index === 0 ? f(formula, entry.name) : f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),\"\")", entry.name);
        cells[`${columns[2]}${at}`] = f("IFERROR(__xludf.DUMMYFUNCTION(\"\"\"COMPUTED_VALUE\"\"\"),0)", values[index]);
      });
    };
    return { cells, players, teams, soloStart, sorted, list, rankIn };
  };

  const stageOne = stageTab(
    [
      { name: "Red Team", players: [
        ["Rae Red", [-20, -22, -21, -19, -23, -18, -20, -21]],
        ["Rob Red", [-18, -17, null, null, null, null, null, null]],
        ["Ria Red", [null, null, null, null, null, null, null, null]],
      ] },
      { name: "Blue Team", players: [
        ["Bea Blue", [-22, -22, -22, -22, -22, -22, -22, -22]],
        ["Bo Blue", [0, 0, null, null, -10, null, null, null]],
        ["Bub Blue", [-25, null, null, null, null, null, null, null]],
      ] },
    ],
    [
      ["Sol One", [-24, -23, -22, null, null, null, null, null]],
      ["Sol Two", [null, null, null, null, null, null, null, null]],
      ["Sol Three", [null, null, null, null, " ", null, -21, -21]],
      // Even par over two rounds: the sheet's formula hides the total.
      ["Sol Even", [3, -3, null, null, null, null, null, null]],
    ],
  );
  {
    const { cells, players, teams, soloStart, sorted, list } = stageOne;
    // Team rankings: a plain SORT spill, so only its first cell is a formula.
    cells.U3 = "Team Rankings";
    cells.X3 = "Score";
    sorted(teams, (team) => team.total).forEach((team, index) => {
      const at = 4 + index;
      cells[`U${at}`] = f(`RANK($X${at},$X$4:$X$15,TRUE)`, 1 + teams.filter((other) => other.total < team.total).length);
      cells[`V${at}`] = f(`IFERROR(INDEX($B$4:$B$1001, MATCH(W${at},$C$4:$C$1001, 0),0,-1),"")`, "");
      cells[`W${at}`] = index === 0 ? f("SORT({C4:D4;C9:D9},2,TRUE)", team.name) : team.name;
      cells[`X${at}`] = team.total;
    });
    const overall = sorted(players, (player) => player.total);
    // Every list reads both team blocks and the solo rows, as the real ones do.
    const rows = (lastColumn) => `{$C$5:$${lastColumn}$8;$C$10:$${lastColumn}$13;$C$${soloStart}:$${lastColumn}$${soloStart + 10}}`;
    cells.U7 = "Top 2 Overall Players";
    list(["U", "W", "X"], 8, overall.slice(0, 3), (player) => player.total, `IFERROR(__xludf.DUMMYFUNCTION("SORTN(${rows("D")},2,1,2,TRUE)"),"")`);
    cells.Z3 = "Top 5 Scores: Week 1";
    list(["Z", "AB", "AC"], 4, sorted(players, (player) => player.weeks[0]).slice(0, 5), (player) => player.weeks[0], `IFERROR(__xludf.DUMMYFUNCTION("SORTN(CHOOSECOLS(${rows("K")},1,6),5,1,2,TRUE)"),"")`);
    cells.Z10 = "Top 3 Scores: Week 2";
    list(["Z", "AB", "AC"], 11, sorted(players, (player) => player.weeks[1]).slice(0, 3), (player) => player.weeks[1], `IFERROR(__xludf.DUMMYFUNCTION("SORTN(CHOOSECOLS(${rows("K")},1,7),3,1,2,TRUE)"),"")`);
    cells.AE3 = "Full Player Rankings";
    list(["AE", "AG", "AH"], 4, overall, (player) => player.total, `IFERROR(__xludf.DUMMYFUNCTION("SORTN(${rows("D")},100,1,2,TRUE)"),"")`);
    cells.AF4 = f("IFERROR(INDEX($B$4:$B$1001, MATCH(AG4,$C$4:$C$1001, 0),0,-1),\"\")", "");
    // Solo-only list: not compared.
    const solo = sorted(players.filter((player) => player.row >= soloStart), (player) => player.total);
    cells[`W${soloStart}`] = f(`SORT(C${soloStart}:D${soloStart + 2},2,TRUE)`, solo[0].name);
    cells[`U${soloStart}`] = f(`IFERROR(RANK($X${soloStart},$X$${soloStart}:$X$101,TRUE),"")`, 1);
    cells[`X${soloStart}`] = solo[0].total;
  }

  const oldSeason = stageTab(
    [{ name: "Old Team", players: [
      ["Ole One", [-20, -19, -18, null, null, null, null, null]],
      ["Ola Two", [-15, null, null, null, null, null, null, null]],
    ] }],
    [["Odd Solo", [-30, -29, -28, -27, null, null, null, null]]],
  );
  {
    const { cells, players, teams, sorted, list } = oldSeason;
    cells.U3 = "Team Rankings";
    cells.U4 = f("RANK($X4,$X$4:$X$10,TRUE)", 1);
    cells.W4 = f("SORT({C4:D4},2,TRUE)", teams[0].name);
    cells.X4 = teams[0].total;
    cells.AE3 = "Full Player Rankings";
    list(["AE", "AG", "AH"], 4, sorted(players, (player) => player.total), (player) => player.total, "IFERROR(__xludf.DUMMYFUNCTION(\"SORTN({$C$5:$D$8},100,1,2,TRUE)\"),\"\")");
  }

  const teamPhase = (column, first, last) => `IF(SUM(${column}${first}:${column}${last})=0,"",SUM(${column}${first}:${column}${last}))`;
  return workbookFromObject({
    "Season 8, Championship": {},
    "Season 6, Championship": {
      B3: "Team/Player", C3: "SF", D3: "F", E3: "SF-1", F3: "SF-2", G3: "F-1", H3: "F-2", J3: "Stage Winners & WC", L3: "Score",
      A4: 1, B4: "Red Team", C4: f(teamPhase("C", 5, 6), -13), D4: f(teamPhase("D", 5, 6), -12),
      B5: f("'Season 6, Stage 1'!C5", "Rae Red"), C5: f("MIN(E5:F5)", -13), D5: f("MIN(G5:H5)", -12), E5: -13, F5: -12, G5: -10, H5: -12,
      B6: f("'Season 6, Stage 1'!C6", "Rob Red"), C6: f("MIN(E6:F6)", 0), D6: f("MIN(G6:H6)", 0), E6: 0, F6: 0,
      A7: 2, B7: "Blue Team", C7: f(teamPhase("C", 8, 9), -14), D7: f(teamPhase("D", 8, 9), ""),
      B8: f("'Season 6, Stage 1'!C10", "Bea Blue"), C8: f("MIN(E8:F8)", -14), D8: f("MIN(G8:H8)", 0), E8: -11, F8: -14,
      B9: f("'Season 6, Stage 1'!C11", "Bo Blue"), C9: f("MIN(E9:F9)", 0), D9: f("MIN(G9:H9)", 0),
      J4: 1, K4: "Red Team", L4: f("IFERROR(INDEX($L$27:$L$38, MATCH(K4,$K$27:$K$38,0),0,1),\"\")", -101),
      J5: "W", K5: "Blue Team", L5: f("IFERROR(INDEX($L$27:$L$38, MATCH(K5,$K$27:$K$38,0),0,1),\"\")", -101),
      N3: 1, O3: f("B4", "Red Team"), P3: -13, N5: 2, O5: f("B7", "Blue Team"), P5: -14, R4: "Blue Team", S4: -12, U6: "Blue Team",
    },
    "Season 6, Stage 1": stageOne.cells,
    ...(includePagePeriods ? { "Season 7, Stage 3": stageOne.cells } : {}),
    "2026 All-Stars": {
      B3: "Player", C3: "Score", D3: "1-1", E3: "1-2", F3: "2-1", G3: "2-2",
      B4: "Star One", C4: f("IFERROR(SUM(SMALL(D4:G4,1),SMALL(D4:G4,2)),0)", -56), D4: -28, E4: -28, F4: -25, G4: -24,
      B5: "Star Two", C5: f("IFERROR(SUM(SMALL(D5:G5,1),SMALL(D5:G5,2)),0)", 0), D5: -24,
      B6: "Star Three", C6: f("IFERROR(SUM(SMALL(D6:G6,1),SMALL(D6:G6,2)),0)", -41), E6: -20, G6: -21,
    },
    "Season 1": oldSeason.cells,
    "Shotgun Template": { C3: "Team/Player", D3: "Score" },
  });
}

export const syntheticWorkbooks = {
  masters,
  championship,
  noptational,
  worldopen,
  lightningcup,
  worldcup,
  superleague,
  proleague,
};
