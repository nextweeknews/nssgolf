// Minimal PostgREST client for the importer and parity check.
//
// Local commands and the production workflow have separate target checks.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOCAL_NETWORK = "nssgolf-local";
const PAGE_SIZE = 1000;

function localStatus() {
  const result = spawnSync("supabase", ["status", "-o", "env", "--network-id", LOCAL_NETWORK], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error("The local Supabase stack is not running. Start it with `npm run dev:stack`.");
  }
  const values = {};
  for (const line of result.stdout.split("\n")) {
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const raw = line.slice(separator + 1).trim();
    values[line.slice(0, separator)] = raw.startsWith('"') ? JSON.parse(raw) : raw;
  }
  const url = values.API_URL;
  const key = values.SECRET_KEY || values.SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Local Supabase status did not provide an API URL and service key.");
  return { url, key };
}

function assertLocal(url) {
  const { hostname } = new URL(url);
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`Refusing to use ${hostname}: the results importer only runs against the local stack in this phase.`);
  }
}

function encodeFilters(filters = {}) {
  const parts = [];
  for (const [name, value] of Object.entries(filters)) {
    parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
  }
  return parts.join("&");
}

export function createDatabase(options) {
  assertLocal(options.url);
  return postgrest(options);
}

export const RESULTS_PRODUCTION_URL = "https://kwaprkwemtxizorpnrzq.supabase.co";

export function createProductionDatabase({ url, key }) {
  if (url?.replace(/\/$/, "") !== RESULTS_PRODUCTION_URL || !key) {
    throw new Error("The production results project and its service credential are required.");
  }
  return postgrest({ url: RESULTS_PRODUCTION_URL, key });
}

function postgrest({ url, key, fetchImpl = fetch }) {
  const base = `${url.replace(/\/+$/, "")}/rest/v1`;

  async function request(method, path, { body, prefer, headers = {} } = {}) {
    const response = await fetchImpl(`${base}/${path}`, {
      method,
      redirect: "error",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(prefer ? { Prefer: prefer } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = { message: text }; }
    }
    if (!response.ok) {
      const detail = data?.message ?? data?.error ?? `HTTP ${response.status}`;
      throw new Error(`${method} ${path.split("?")[0]} failed: ${detail}${data?.details ? ` (${data.details})` : ""}`);
    }
    return data;
  }

  return {
    url,

    // Reads every row matching the filters, following pages. `order` must be
    // a unique ordering so pages do not overlap.
    async select(relation, { columns = "*", filters = {}, order = "id" } = {}) {
      const rows = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const query = [`select=${encodeURIComponent(columns)}`, encodeFilters(filters), `order=${encodeURIComponent(order)}`,
          `limit=${PAGE_SIZE}`, `offset=${offset}`].filter(Boolean).join("&");
        const page = await request("GET", `${relation}?${query}`);
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
      }
    },

    async upsert(table, rows, onConflict) {
      const saved = [];
      for (let start = 0; start < rows.length; start += 500) {
        const chunk = rows.slice(start, start + 500);
        const data = await request("POST", `${table}?on_conflict=${encodeURIComponent(onConflict)}`, {
          body: chunk,
          prefer: "resolution=merge-duplicates,return=representation",
        });
        saved.push(...data);
      }
      return saved;
    },

    async remove(table, filters) {
      if (!filters || Object.keys(filters).length === 0) throw new Error("Refusing to delete without a filter.");
      const data = await request("DELETE", `${table}?${encodeFilters(filters)}`, { prefer: "return=representation" });
      return data?.length ?? 0;
    },

    async removeIds(table, ids) {
      const batches = [];
      for (let start = 0; start < ids.length; start += 150) {
        batches.push({ id: `in.(${ids.slice(start, start + 150).join(",")})` });
      }
      if (table === "results_matches" && batches.length > 1) {
        // Each DELETE commits separately. Detach stale matches from their feeders
        // before any batch deletes a match that a later batch still references.
        for (const batch of batches) {
          const filters = { ...batch, or: "(a_from_match_id.not.is.null,b_from_match_id.not.is.null)" };
          await request("PATCH", `${table}?${encodeFilters(filters)}`, {
            body: { a_from_match_id: null, a_from_outcome: null, b_from_match_id: null, b_from_outcome: null },
          });
        }
      }
      let removed = 0;
      for (const batch of batches) removed += await this.remove(table, batch);
      return removed;
    },

    async rpc(name, args) {
      const rows = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await request("POST", `rpc/${name}?limit=${PAGE_SIZE}&offset=${offset}`, { body: args });
        if (!Array.isArray(page)) return page;
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
      }
    },
  };
}

export function createLocalDatabase() {
  return createDatabase(localStatus());
}
