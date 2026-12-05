#!/usr/bin/env node
// Results importer and parity check (phase one, local stack only).
//
//   node scripts/results-import.mjs emit <workbook> <file.xlsx> [--json]
//       Read a snapshot and print the raw-input rows it produces. No database.
//   node scripts/results-import.mjs load <workbook> <file.xlsx>
//       Upsert those rows into the local results tables.
//   node scripts/results-import.mjs parity <workbook> <file.xlsx> [--json] [--max-differences N]
//       Load, then compare every derived value with the sheet's formula result.
//   node scripts/results-import.mjs synthetic [workbook]
//       Run the same check on the synthetic fixtures, then remove them.
//
// <workbook> is one of: proleague, superleague, lightningcup, worldopen,
// noptational, masters, championship, worldcup.

import { adapterFor, adapters } from "./results/adapters/index.mjs";
import { createLocalDatabase } from "./results/database.mjs";
import { prefixCompetitionKeys } from "./results/document.mjs";
import { loadDocument, removeCompetitionsWithPrefix } from "./results/load.mjs";
import { formatReport, runParity } from "./results/parity.mjs";
import { syntheticWorkbooks } from "./results/synthetic-workbooks.mjs";
import { readWorkbook } from "./results/xlsx.mjs";

const SYNTHETIC_PREFIX = "synthetic-";

function usage() {
  return "Usage: node scripts/results-import.mjs <emit|load|parity> <workbook> <file.xlsx> [--json]\n"
    + "       node scripts/results-import.mjs synthetic [workbook]";
}

function summarise(document) {
  const lines = [`Workbook ${document.adapter}: ${document.importedTabs.length} tab(s) read`];
  for (const [table, count] of Object.entries(document.counts())) lines.push(`  ${table}: ${count}`);
  for (const skipped of document.skippedTabs) lines.push(`  not imported: ${skipped.tab} — ${skipped.reason}`);
  for (const warning of document.warnings) lines.push(`  warning: ${warning}`);
  return lines.join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((arg) => arg.startsWith("--")));
  const positional = args.filter((arg, index) => !arg.startsWith("--") && !(args[index - 1] === "--max-differences"));
  const [command, workbookKey, file] = positional;
  const maxIndex = args.indexOf("--max-differences");
  const maxDifferences = maxIndex >= 0 ? Number(args[maxIndex + 1]) : 40;

  if (command === "synthetic") {
    const database = createLocalDatabase();
    const keys = workbookKey ? [workbookKey] : [...adapters.keys()];
    let failed = false;
    await removeCompetitionsWithPrefix(database, SYNTHETIC_PREFIX);
    try {
      for (const key of keys) {
        const workbook = syntheticWorkbooks[key]?.();
        if (!workbook) throw new Error(`No synthetic workbook for "${key}".`);
        const build = () => prefixCompetitionKeys(adapterFor(key).build(workbook), SYNTHETIC_PREFIX);
        await loadDocument(build(), database);
        // A second load of the same document must change nothing.
        const repeat = await loadDocument(build(), database);
        const removed = Object.values(repeat).reduce((sum, entry) => sum + entry.deleted, 0);
        const report = await runParity(build(), database, { workbook });
        console.log(formatReport(report, { maxDifferences }));
        if (removed > 0) console.log(`  re-import removed ${removed} row(s): the load is not idempotent`);
        if (report.differences > report.explainedDifferences || report.unexplained > 0 || removed > 0) failed = true;
      }
    } finally {
      await removeCompetitionsWithPrefix(database, SYNTHETIC_PREFIX);
    }
    if (failed) process.exitCode = 1;
    return;
  }

  if (!["emit", "load", "parity"].includes(command) || !workbookKey || !file) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }

  const workbook = readWorkbook(file);
  const document = adapterFor(workbookKey).build(workbook);

  if (command === "emit") {
    console.log(flags.has("--json") ? JSON.stringify(document, null, 2) : summarise(document));
    return;
  }

  const database = createLocalDatabase();
  const summary = await loadDocument(document, database);
  if (command === "load") {
    console.log(summarise(document));
    for (const [table, counts] of Object.entries(summary)) {
      console.log(`  loaded ${table}: ${counts.upserted} upserted, ${counts.deleted} removed`);
    }
    return;
  }

  const report = await runParity(document, database, { workbook });
  console.log(flags.has("--json") ? JSON.stringify(report, null, 2) : formatReport(report, { maxDifferences }));
  // A difference whose cause the sheet itself shows is listed, not failed.
  if (report.differences > report.explainedDifferences || report.unexplained > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
