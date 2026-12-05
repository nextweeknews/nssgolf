// Dependency-free reader for .xlsx workbook snapshots.
//
// An .xlsx file is a ZIP of XML parts. The importer needs three things from
// it: each cell's cached value, whether the cell holds a formula, and the
// formula text (to read which cell a bracket slot points at). Styles, merged
// ranges and everything else are ignored. The workbook is treated as data:
// nothing in it is evaluated.

import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const XML_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, entity) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X"
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return XML_ENTITIES[entity] ?? whole;
  });
}

export function columnIndex(letters) {
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index;
}

export function columnLetters(index) {
  let letters = "";
  for (let rest = index; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  }
  return letters;
}

export function splitRef(ref) {
  const match = /^\$?([A-Z]{1,3})\$?([0-9]+)$/.exec(ref);
  if (!match) throw new Error(`Not a cell reference: ${ref}`);
  return { column: match[1], row: Number(match[2]) };
}

// Moves the relative cell references of a shared formula by a row and column
// offset. Text inside double quotes and quoted sheet names is left alone.
export function shiftFormula(formula, rowOffset, columnOffset) {
  if (!rowOffset && !columnOffset) return formula;
  let output = "";
  let index = 0;
  while (index < formula.length) {
    const character = formula[index];
    if (character === '"' || character === "'") {
      let end = index + 1;
      while (end < formula.length) {
        if (formula[end] === character) {
          if (formula[end + 1] === character) end += 2;
          else break;
        } else end += 1;
      }
      output += formula.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    const rest = formula.slice(index);
    const reference = /^(\$?)([A-Z]{1,3})(\$?)([0-9]+)(?![A-Za-z0-9_(.])/.exec(rest);
    const previous = index > 0 ? formula[index - 1] : "";
    if (reference && !/[A-Za-z0-9_.]/.test(previous)) {
      const [whole, columnAnchor, column, rowAnchor, row] = reference;
      const nextColumn = columnAnchor ? column : columnLetters(columnIndex(column) + columnOffset);
      const nextRow = rowAnchor ? row : String(Number(row) + rowOffset);
      output += `${columnAnchor}${nextColumn}${rowAnchor}${nextRow}`;
      index += whole.length;
      continue;
    }
    const word = /^[A-Za-z0-9_.]+/.exec(rest);
    if (word) {
      output += word[0];
      index += word[0].length;
      continue;
    }
    output += character;
    index += 1;
  }
  return output;
}

export class Sheet {
  constructor(name, { hidden = false } = {}) {
    this.name = name;
    this.hidden = hidden;
    this.cells = new Map();
    this.maxRow = 0;
  }

  set(ref, cell) {
    this.cells.set(ref, cell);
    const { row } = splitRef(ref);
    if (row > this.maxRow) this.maxRow = row;
  }

  cell(ref) {
    return this.cells.get(ref);
  }

  // Cached value: string, number, boolean or null for an empty cell. An empty
  // string produced by a formula is also returned as null.
  value(ref) {
    const cell = this.cells.get(ref);
    if (!cell || cell.v === undefined || cell.v === "") return null;
    return cell.v;
  }

  text(ref) {
    const value = this.value(ref);
    return value === null ? "" : String(value);
  }

  formula(ref) {
    return this.cells.get(ref)?.f ?? null;
  }

  isFormula(ref) {
    return this.cells.get(ref)?.f !== undefined;
  }

  // Match-discovery callers can include formulas that currently display a blank.
  lastRowInColumn(column, fromRow = 1, { includeFormulas = false } = {}) {
    let last = 0;
    for (const [ref, cell] of this.cells) {
      const parts = splitRef(ref);
      if (parts.column !== column || parts.row < fromRow) continue;
      if ((cell.v === undefined || cell.v === "") && !(includeFormulas && cell.f !== undefined)) continue;
      if (parts.row > last) last = parts.row;
    }
    return last;
  }

  formulaCells() {
    const refs = [];
    for (const [ref, cell] of this.cells) if (cell.f !== undefined) refs.push(ref);
    return refs;
  }
}

export class Workbook {
  constructor() {
    this.sheets = [];
  }

  add(sheet) {
    this.sheets.push(sheet);
    return sheet;
  }

  has(name) {
    return this.sheets.some((sheet) => sheet.name === name);
  }

  sheet(name) {
    const found = this.sheets.find((sheet) => sheet.name === name);
    if (!found) throw new Error(`Workbook has no tab named "${name}".`);
    return found;
  }

  sheetNames() {
    return this.sheets.map((sheet) => sheet.name);
  }
}

// Builds a workbook in memory from plain objects, for tests and synthetic
// fixtures: { "Tab": { A1: "text", B2: 3, C3: { f: "A1+1", v: 4 } } }.
export function workbookFromObject(tabs) {
  const workbook = new Workbook();
  for (const [name, cells] of Object.entries(tabs)) {
    const sheet = workbook.add(new Sheet(name));
    for (const [ref, raw] of Object.entries(cells)) {
      if (raw === null || raw === undefined) continue;
      if (typeof raw === "object") sheet.set(ref, { v: raw.v ?? "", f: raw.f });
      else sheet.set(ref, { v: raw });
    }
  }
  return workbook;
}

function readZipEntries(buffer) {
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0) throw new Error("Not a ZIP archive (no end-of-central-directory record).");
  const entryCount = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Corrupt ZIP central directory.");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const MAX_PART_BYTES = 256 * 1024 * 1024;

function readZipPart(buffer, entries, name) {
  const entry = entries.get(name);
  if (!entry) return null;
  if (entry.uncompressedSize > MAX_PART_BYTES) throw new Error(`Workbook part ${name} is too large.`);
  const local = entry.localOffset;
  if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error("Corrupt ZIP local header.");
  const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data.toString("utf8");
  if (entry.method === 8) return inflateRawSync(data, { maxOutputLength: MAX_PART_BYTES }).toString("utf8");
  throw new Error(`Unsupported ZIP compression method ${entry.method} in ${name}.`);
}

function attributes(tagBody) {
  const result = {};
  for (const match of tagBody.matchAll(/([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=\s*"([^"]*)"/g)) {
    result[match[1]] = decodeXml(match[2]);
  }
  return result;
}

function sharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  for (const item of xml.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) {
    const body = (item[1] ?? "").replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    let text = "";
    for (const run of body.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) text += decodeXml(run[1] ?? "");
    strings.push(text);
  }
  return strings;
}

function parseSheet(xml, strings, sheet) {
  const shared = new Map();
  for (const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = attributes(match[1]);
    const ref = attrs.r;
    if (!ref) continue;
    const body = match[2] ?? "";
    const formulaMatch = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
    const valueMatch = /<v\b[^>]*?(?:\/>|>([\s\S]*?)<\/v>)/.exec(body);
    let value;
    if (attrs.t === "s") {
      value = valueMatch ? strings[Number(valueMatch[1])] ?? "" : "";
    } else if (attrs.t === "inlineStr") {
      value = "";
      for (const run of body.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) value += decodeXml(run[1] ?? "");
    } else if (!valueMatch || valueMatch[1] === undefined) {
      value = "";
    } else if (attrs.t === "str" || attrs.t === "e") {
      value = decodeXml(valueMatch[1]);
    } else if (attrs.t === "b") {
      value = valueMatch[1] === "1";
    } else {
      const number = Number(valueMatch[1]);
      value = Number.isFinite(number) ? number : decodeXml(valueMatch[1]);
    }

    let formula;
    if (formulaMatch) {
      const formulaAttrs = attributes(formulaMatch[1]);
      const text = decodeXml(formulaMatch[2] ?? "");
      if (formulaAttrs.t === "shared" && formulaAttrs.si !== undefined) {
        const here = splitRef(ref);
        if (text) {
          shared.set(formulaAttrs.si, { text, row: here.row, column: columnIndex(here.column) });
          formula = text;
        } else {
          const master = shared.get(formulaAttrs.si);
          formula = master
            ? shiftFormula(master.text, here.row - master.row, columnIndex(here.column) - master.column)
            : "";
        }
      } else {
        formula = text;
      }
    }

    if (value === "" && formula === undefined) continue;
    sheet.set(ref, formula === undefined ? { v: value } : { v: value, f: formula });
  }
}

export function readWorkbook(source) {
  const buffer = Buffer.isBuffer(source) ? source : readFileSync(source);
  const entries = readZipEntries(buffer);
  const workbookXml = readZipPart(buffer, entries, "xl/workbook.xml");
  const relsXml = readZipPart(buffer, entries, "xl/_rels/workbook.xml.rels");
  if (!workbookXml || !relsXml) throw new Error("Not an .xlsx workbook (missing xl/workbook.xml).");

  const targets = new Map();
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = attributes(match[1]);
    if (attrs.Id && attrs.Target) targets.set(attrs.Id, attrs.Target);
  }
  const strings = sharedStrings(readZipPart(buffer, entries, "xl/sharedStrings.xml"));

  const workbook = new Workbook();
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const attrs = attributes(match[1]);
    const target = targets.get(attrs["r:id"]);
    if (!attrs.name || !target) continue;
    const part = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const sheetXml = readZipPart(buffer, entries, part);
    if (sheetXml === null) throw new Error(`Workbook part ${part} is missing.`);
    const sheet = workbook.add(new Sheet(attrs.name, { hidden: Boolean(attrs.state) && attrs.state !== "visible" }));
    parseSheet(sheetXml, strings, sheet);
  }
  return workbook;
}
