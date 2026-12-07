"use strict";

// A small in-memory stand-in for the parts of the Supabase client the bot
// jobs use. Tables and views are arrays of rows; rpc calls go to handlers.
// Test-only: no bot imports this file.

function createFakeSupabase({ tables = {}, rpc = {} } = {}) {
  const store = new Map(Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]));
  const calls = [];

  function rowsOf(table) {
    if (!store.has(table)) store.set(table, []);
    return store.get(table);
  }

  function query(table, action, payload) {
    const filters = [];
    const orders = [];
    let range = null;
    let single = false;
    const builder = {
      select() { return builder; },
      eq(column, value) { filters.push((row) => row[column] === value); return builder; },
      in(column, values) { filters.push((row) => values.includes(row[column])); return builder; },
      order(column, { ascending = true } = {}) { orders.push({ column, ascending }); return builder; },
      range(from, to) { range = [from, to]; return builder; },
      single() { single = true; return builder; },
      then(resolve, reject) {
        return Promise.resolve().then(() => run()).then(resolve, reject);
      },
    };

    function matching() {
      return rowsOf(table).filter((row) => filters.every((filter) => filter(row)));
    }

    function run() {
      calls.push({ table, action });
      if (action === "delete") {
        const keep = rowsOf(table).filter((row) => !filters.every((filter) => filter(row)));
        store.set(table, keep);
        return { data: null, error: null };
      }
      if (action === "upsert") {
        const key = payload.options?.onConflict;
        const rows = rowsOf(table);
        for (const row of payload.rows) {
          const index = key ? rows.findIndex((existing) => existing[key] === row[key]) : -1;
          if (index >= 0) rows[index] = { ...row };
          else rows.push({ ...row });
        }
        return { data: null, error: null };
      }
      if (action === "insert") {
        const rows = rowsOf(table);
        const inserted = payload.rows.map((row) => ({ id: rows.length + 1, ...row }));
        rows.push(...inserted);
        return { data: single ? inserted[0] : inserted, error: null };
      }
      let data = matching();
      for (const { column, ascending } of [...orders].reverse()) {
        data = [...data].sort((left, right) => {
          const a = left[column];
          const b = right[column];
          if (a === b) return 0;
          if (a == null) return 1;
          if (b == null) return -1;
          return (a < b ? -1 : 1) * (ascending ? 1 : -1);
        });
      }
      if (range) data = data.slice(range[0], range[1] + 1);
      return { data: single ? data[0] ?? null : data, error: null };
    }

    return builder;
  }

  return {
    calls,
    rows: rowsOf,
    from(table) {
      return {
        select: () => query(table, "select"),
        delete: () => query(table, "delete"),
        upsert: (rows, options) => query(table, "upsert", { rows, options }),
        insert: (rows) => query(table, "insert", { rows: Array.isArray(rows) ? rows : [rows] }),
      };
    },
    async rpc(name, args) {
      calls.push({ rpc: name, args });
      if (!rpc[name]) return { data: null, error: { message: `no handler for ${name}` } };
      return { data: rpc[name](args), error: null };
    },
  };
}

module.exports = { createFakeSupabase };
