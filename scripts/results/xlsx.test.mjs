import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";

import { columnIndex, columnLetters, readWorkbook, shiftFormula, splitRef, workbookFromObject } from "./xlsx.mjs";

// Builds a ZIP archive in memory: stored and deflated entries, no checksums
// (the reader does not verify them).
function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, { text, deflate }] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const raw = Buffer.from(text, "utf8");
    const data = deflate ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(deflate ? 8 : 0, 10);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(raw.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    central.push(header, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function workbookBuffer() {
  return zip({
    "xl/workbook.xml": {
      text: '<workbook><sheets><sheet name="Field &amp; Draw" sheetId="1" r:id="rId1"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>',
    },
    "xl/_rels/workbook.xml.rels": {
      text: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    },
    "xl/sharedStrings.xml": {
      text: "<sst><si><t>Player One</t></si><si><r><t>Player </t></r><r><t>Two</t></r></si><si><t/></si></sst>",
      deflate: true,
    },
    "xl/worksheets/sheet1.xml": {
      deflate: true,
      text: [
        "<worksheet><sheetData>",
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>-12</v></c><c r="C1"><f t="shared" ref="C1:C2" si="0">IF(B1&lt;0,$A1,"")</f><v>x</v></c></row>',
        '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>2.0</v></c><c r="C2" t="str"><f t="shared" si="0"/><v>Player Two</v></c>',
        '<c r="D2" t="inlineStr"><is><t>typed</t></is></c><c r="E2" t="b"><v>1</v></c><c r="F2" t="str"><f>A1&amp;"!"</f><v></v></c><c r="G2" t="s"><v>2</v></c></row>',
        "</sheetData></worksheet>",
      ].join(""),
    },
    "xl/worksheets/sheet2.xml": { text: '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>' },
  });
}

test("column helpers convert in both directions", () => {
  assert.equal(columnIndex("A"), 1);
  assert.equal(columnIndex("AA"), 27);
  assert.equal(columnLetters(28), "AB");
  assert.equal(columnLetters(columnIndex("XFD")), "XFD");
  assert.deepEqual(splitRef("AB12"), { column: "AB", row: 12 });
});

test("shiftFormula moves relative references and keeps absolute ones and text", () => {
  assert.equal(shiftFormula('IF(B1<0,$A1,"B1")', 1, 0), 'IF(B2<0,$A2,"B1")');
  assert.equal(shiftFormula("SUM($L5:$S5)+C$3", 2, 1), "SUM($L7:$S7)+D$3");
  assert.equal(shiftFormula("'Other Tab'!B2+B2", 1, 1), "'Other Tab'!C3+C3");
});

test("readWorkbook reads values, strings, formulas and shared formulas", () => {
  const workbook = readWorkbook(workbookBuffer());
  assert.deepEqual(workbook.sheetNames(), ["Field & Draw", "Hidden"]);
  const sheet = workbook.sheet("Field & Draw");
  assert.equal(sheet.value("A1"), "Player One");
  assert.equal(sheet.value("A2"), "Player Two");
  assert.equal(sheet.value("B1"), -12);
  assert.equal(sheet.value("B2"), 2);
  assert.equal(sheet.formula("C1"), 'IF(B1<0,$A1,"")');
  assert.equal(sheet.formula("C2"), 'IF(B2<0,$A2,"")');
  assert.equal(sheet.value("C2"), "Player Two");
  assert.equal(sheet.value("D2"), "typed");
  assert.equal(sheet.value("E2"), true);
  assert.equal(sheet.formula("F2"), 'A1&"!"');
  assert.equal(sheet.isFormula("F2"), true);
  assert.equal(sheet.cell("G2"), undefined, "an empty string cell with no formula is not a cell");
  assert.equal(sheet.isFormula("A1"), false);
  assert.equal(sheet.lastRowInColumn("A"), 2);
  assert.deepEqual(sheet.formulaCells().sort(), ["C1", "C2", "F2"]);
  assert.equal(workbook.sheet("Hidden").hidden, true);
});

test("readWorkbook rejects files that are not workbooks", () => {
  assert.throws(() => readWorkbook(Buffer.from("not a zip at all, just some text")), /ZIP/);
  assert.throws(() => readWorkbook(zip({ "readme.txt": { text: "hello" } })), /xlsx/);
});

test("workbookFromObject builds formula and value cells", () => {
  const workbook = workbookFromObject({ Tab: { A1: "x", B1: { f: "A1", v: "x" }, C1: null } });
  const sheet = workbook.sheet("Tab");
  assert.equal(sheet.value("B1"), "x");
  assert.equal(sheet.formula("B1"), "A1");
  assert.equal(sheet.cell("C1"), undefined);
  assert.equal(sheet.value("C1"), null);
  assert.equal(sheet.formula("C1"), null);
  assert.equal(workbook.has("Other"), false);
});
