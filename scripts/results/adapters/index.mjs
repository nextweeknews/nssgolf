// One adapter per workbook. Each exports `key` and `build(workbook)`, which
// returns a ResultsDocument: raw-input rows plus the derived cells to check.

import * as championship from "./championship.mjs";
import * as lightningcup from "./lightningcup.mjs";
import * as masters from "./masters.mjs";
import * as noptational from "./noptational.mjs";
import * as proleague from "./proleague.mjs";
import * as superleague from "./superleague.mjs";
import * as worldcup from "./worldcup.mjs";
import * as worldopen from "./worldopen.mjs";

export const adapters = new Map([
  [masters.key, masters],
  [championship.key, championship],
  [noptational.key, noptational],
  [worldopen.key, worldopen],
  [lightningcup.key, lightningcup],
  [worldcup.key, worldcup],
  [superleague.key, superleague],
  [proleague.key, proleague],
]);

export function adapterFor(key) {
  const adapter = adapters.get(key);
  if (!adapter) throw new Error(`Unknown workbook "${key}". Known: ${[...adapters.keys()].join(", ")}.`);
  return adapter;
}
