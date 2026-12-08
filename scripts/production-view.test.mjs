import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { createProductionRelay, productionViewPath } from "./production-view.mjs";

const key = "sb_publishable_example-key";

// A local server with the relay mounted as the dev server mounts it, and an upstream that only records.
async function setup(t, respond = () => new Response("[]", { headers: { "Content-Type": "application/json" } })) {
  const upstreamCalls = [];
  const relay = createProductionRelay({
    upstream: "https://example.supabase.co",
    fetchUpstream: async (target, options) => {
      upstreamCalls.push({ url: String(target), method: options.method, headers: options.headers });
      return respond();
    },
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    void relay(request, response, url.pathname.slice(productionViewPath.length), url.search);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}${productionViewPath}`;
  return { base, upstreamCalls };
}

test("a table read is passed on anonymously", async (t) => {
  const { base, upstreamCalls } = await setup(t);
  const response = await fetch(`${base}/rest/v1/season_configuration?id=eq.current&select=super_league_season`, {
    headers: { apikey: key, Authorization: "Bearer session-token", Cookie: "session=1", Prefer: "count=exact" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(upstreamCalls.length, 1);
  const [call] = upstreamCalls;
  assert.equal(call.method, "GET");
  assert.equal(call.url, "https://example.supabase.co/rest/v1/season_configuration?id=eq.current&select=super_league_season");
  assert.deepEqual(Object.keys(call.headers).sort(), ["accept", "apikey", "prefer"]);
  assert.equal(call.headers.apikey, key);
});

test("a function call is sent as a GET with its arguments in the query string", async (t) => {
  const { base, upstreamCalls } = await setup(t);
  const response = await fetch(`${base}/rest/v1/rpc/published_tournament_results?select=entrants`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json", Authorization: "Bearer session-token" },
    body: JSON.stringify({ p_competition: "masters", p_edition: 2026, p_missing: null, p_filter: { a: [1, 2] } }),
  });
  assert.equal(response.status, 200);
  const [call] = upstreamCalls;
  assert.equal(call.method, "GET");
  const target = new URL(call.url);
  assert.equal(target.pathname, "/rest/v1/rpc/published_tournament_results");
  assert.deepEqual([...target.searchParams], [
    ["select", "entrants"],
    ["p_competition", "masters"],
    ["p_edition", "2026"],
    ["p_filter", '{"a":[1,2]}'],
  ]);
  assert.equal(call.headers.authorization, undefined);
});

test("a disconnected RPC upload cannot reject the relay or send a partial upstream request", async () => {
  const relay = createProductionRelay({ upstream: "https://example.supabase.co", fetchUpstream: assert.fail });
  const request = {
    method: "POST", headers: { apikey: key },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from("{");
      throw new Error("Client disconnected");
    },
  };
  for (const destroyed of [true, false]) {
    let status;
    const response = { destroyed, writeHead(code) { status = code; }, end() {} };
    await relay(request, response, "/rest/v1/rpc/published_tournament_results");
    assert.equal(status, destroyed ? undefined : 400);
  }
});

test("player alias lists become PostgreSQL text arrays in a read-only request", async (t) => {
  const { base, upstreamCalls } = await setup(t);
  for (const [names, encoded] of [[[], "{}"], [['A, B', 'A"B', 'A\\B'], '{"A, B","A\\"B","A\\\\B"}']]) {
    const response = await fetch(`${base}/rest/v1/rpc/published_player_results`, {
      method: "POST", headers: { apikey: key, "Content-Type": "application/json" },
      body: JSON.stringify({ p_proleague_names: names }),
    });
    assert.equal(response.status, 200);
    assert.equal(new URL(upstreamCalls.at(-1).url).searchParams.get("p_proleague_names"), encoded);
  }
});

test("a HEAD read stays a HEAD and the status and count headers come back", async (t) => {
  const { base, upstreamCalls } = await setup(t, () => new Response(null, { status: 206, headers: { "Content-Range": "0-0/12" } }));
  const response = await fetch(`${base}/rest/v1/internal_ranked_gpi_ratings?select=*`, { method: "HEAD", headers: { apikey: key } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "0-0/12");
  assert.equal(upstreamCalls[0].method, "HEAD");
});

test("writes, other services and other keys are refused before anything is sent to production", async (t) => {
  const { base, upstreamCalls } = await setup(t);
  const json = { apikey: key, "Content-Type": "application/json" };
  const refusals = [
    [405, "/rest/v1/season_configuration", { method: "POST", headers: json, body: "{}" }],
    [405, "/rest/v1/season_configuration?id=eq.current", { method: "PATCH", headers: json, body: "{}" }],
    [405, "/rest/v1/season_configuration?id=eq.current", { method: "DELETE", headers: { apikey: key } }],
    [405, "/rest/v1/rpc/set_season_configuration", { method: "PUT", headers: json, body: "{}" }],
    [403, "/auth/v1/user", { headers: { apikey: key } }],
    [403, "/auth/v1/token?grant_type=password", { method: "POST", headers: json, body: "{}" }],
    [403, "/storage/v1/object/list/public", { headers: { apikey: key } }],
    [403, "/realtime/v1/websocket", { headers: { apikey: key } }],
    [403, "/rest/v1/", { headers: { apikey: key } }],
    [403, "/rest/v1/season_configuration", {}],
    [403, "/rest/v1/season_configuration", { headers: { apikey: "sb_secret_example" } }],
    [403, "/rest/v1/season_configuration", { headers: { apikey: "eyJhbGciOiJIUzI1NiJ9.e30.signature" } }],
    [400, "/rest/v1/rpc/published_tournament_results", { method: "POST", headers: json, body: "[1]" }],
    [400, "/rest/v1/rpc/published_tournament_results", { method: "POST", headers: json, body: "not json" }],
    [400, "/rest/v1/rpc/published_tournament_results", { method: "POST", headers: json, body: JSON.stringify({ p: "x".repeat(70000) }) }],
  ];
  for (const [status, path, options] of refusals) {
    const response = await fetch(`${base}${path}`, options);
    assert.equal(response.status, status, `${options.method ?? "GET"} ${path}`);
    assert.equal(typeof (await response.json()).message, "string");
  }
  assert.equal(upstreamCalls.length, 0);
});

test("an unreachable production is reported as a gateway error", async (t) => {
  const { base } = await setup(t, () => { throw new Error("offline"); });
  const response = await fetch(`${base}/rest/v1/season_configuration`, { headers: { apikey: key } });
  assert.equal(response.status, 502);
});
