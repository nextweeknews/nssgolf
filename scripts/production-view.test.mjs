import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { createProductionRelay, isOwnerUser, ownerCallbackLocation, ownerNextCookie, productionViewPath } from "./production-view.mjs";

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

test("an uploaded team logo is read anonymously; other Storage paths and writes are refused", async (t) => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { base, upstreamCalls } = await setup(t, () => new Response(png, { headers: { "Content-Type": "image/png", ETag: '"logo"' } }));
  const logo = "/storage/v1/object/public/team-logos/12/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png";
  const response = await fetch(`${base}${logo}`, { headers: { apikey: key, Authorization: "Bearer session-token", Cookie: "session=1" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("etag"), '"logo"');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, `https://example.supabase.co${logo}`);
  assert.equal(upstreamCalls[0].method, "GET");
  assert.equal(upstreamCalls[0].headers, undefined);
  const head = await fetch(`${base}${logo}`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(upstreamCalls[1].method, "HEAD");

  const refusals = [
    [405, logo, { method: "POST", body: "x" }],
    [405, logo, { method: "PUT", body: "x" }],
    [405, logo, { method: "DELETE" }],
    [403, "/storage/v1/object/team-logos/12/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png", { method: "POST", headers: { apikey: key }, body: "x" }],
    [403, "/storage/v1/object/public/team-logos/12/logo.png", {}],
    [403, "/storage/v1/object/public/team-logos/12/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png/../../avatars/x.png", {}],
    [403, "/storage/v1/object/public/avatars/12/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png", {}],
    [403, "/storage/v1/object/list/team-logos", { headers: { apikey: key } }],
  ];
  for (const [status, path, options] of refusals) {
    const refused = await fetch(`${base}${path}`, options);
    assert.equal(refused.status, status, `${options.method ?? "GET"} ${path}`);
  }
  assert.equal(upstreamCalls.length, 2);
});

test("a team logo read that does not return a PNG is not passed on", async (t) => {
  const { base } = await setup(t, () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }));
  const response = await fetch(`${base}/storage/v1/object/public/team-logos/12/0b9f4a8e-3c1d-4e5f-9a7b-1c2d3e4f5a6b.png`);
  assert.equal(response.status, 502);
});

test("an unreachable production is reported as a gateway error", async (t) => {
  const { base } = await setup(t, () => { throw new Error("offline"); });
  const response = await fetch(`${base}/rest/v1/season_configuration`, { headers: { apikey: key } });
  assert.equal(response.status, 502);
});

const ownerId = "702730732220579950";
const ownerUser = { id: "user-1", identities: [{ provider: "discord", id: ownerId, identity_data: { provider_id: ownerId, sub: ownerId } }] };
const otherUser = { id: "user-2", identities: [{ provider: "discord", id: "111111111111111111", identity_data: { provider_id: "111111111111111111" } }] };
const ownerToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvd25lciJ9.owner";
const otherToken = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvdGhlciJ9.other";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// The owner view mounted as the dev server mounts it, over an upstream that answers like production Auth.
async function setupOwner(t) {
  const upstreamCalls = [];
  const relay = createProductionRelay({
    upstream: "https://example.supabase.co",
    ownerDiscordId: ownerId,
    fetchUpstream: async (target, options) => {
      const url = new URL(target);
      const authorization = options.headers?.Authorization;
      upstreamCalls.push({ url: String(url), method: options.method, headers: options.headers, body: options.body });
      if (url.pathname === "/auth/v1/user") {
        if (authorization === `Bearer ${ownerToken}`) return json(ownerUser);
        if (authorization === `Bearer ${otherToken}`) return json(otherUser);
        return json({ msg: "invalid JWT" }, 401);
      }
      if (url.pathname === "/auth/v1/token") {
        const { auth_code: code } = JSON.parse(options.body);
        if (code === "bad") return json({ error_description: "invalid flow state" }, 400);
        return code === "owner"
          ? json({ access_token: ownerToken, refresh_token: "r1", user: ownerUser })
          : json({ access_token: otherToken, refresh_token: "r2", user: otherUser });
      }
      if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
      return json([{ ok: true }]);
    },
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    void relay(request, response, url.pathname.slice(productionViewPath.length), url.search);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, base: `${origin}${productionViewPath}`, upstreamCalls };
}

test("the owner must be a numeric Discord user ID", () => {
  assert.throws(() => createProductionRelay({ upstream: "https://example.supabase.co", ownerDiscordId: "aidankellaher" }));
  assert.equal(isOwnerUser(ownerUser, ownerId), true);
  assert.equal(isOwnerUser(otherUser, ownerId), false);
  assert.equal(isOwnerUser({ identities: [{ provider: "github", id: ownerId }] }, ownerId), false);
  assert.equal(isOwnerUser({ user_metadata: { provider_id: ownerId } }, ownerId), false);
  assert.equal(isOwnerUser(ownerUser, ""), false);
});

test("Discord sign-in is sent to production and must return to this server", async (t) => {
  const { origin, base, upstreamCalls } = await setupOwner(t);
  const back = encodeURIComponent(`${origin}/auth/callback?next=/admin/`);
  const challenge = "A".repeat(43);
  const response = await fetch(`${base}/auth/v1/authorize?provider=discord&redirect_to=${back}&code_challenge=${challenge}&code_challenge_method=s256`, { redirect: "manual" });
  assert.equal(response.status, 302);
  // Production Auth matches redirect URLs with their query, so it is sent the bare callback; `next` waits in a cookie.
  const bare = encodeURIComponent(`${origin}/auth/callback`);
  assert.equal(response.headers.get("location"), `https://example.supabase.co/auth/v1/authorize?provider=discord&redirect_to=${bare}&code_challenge=${challenge}&code_challenge_method=s256`);
  assert.equal(response.headers.get("set-cookie"), `${ownerNextCookie}=%2Fadmin%2F; Path=/auth/callback; Max-Age=900; HttpOnly; SameSite=Lax`);
  for (const query of [
    `provider=discord&redirect_to=${back}`,
    `provider=discord&redirect_to=${back}&code_challenge=short&code_challenge_method=s256`,
    `provider=discord&redirect_to=${back}&code_challenge=${challenge}&code_challenge_method=plain`,
    `provider=github&redirect_to=${back}&code_challenge=${challenge}&code_challenge_method=s256`,
    `provider=discord&redirect_to=${encodeURIComponent("https://example.com/auth/callback")}`,
    "provider=discord",
  ]) {
    assert.equal((await fetch(`${base}/auth/v1/authorize?${query}`, { redirect: "manual" })).status, 403, query);
  }
  assert.equal(upstreamCalls.length, 0);
});

test("only the owner's sign-in reaches the page; another account's session is revoked", async (t) => {
  const { base, upstreamCalls } = await setupOwner(t);
  const exchange = (code) => fetch(`${base}/auth/v1/token?grant_type=pkce`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ auth_code: code, code_verifier: "verifier" }),
  });
  const owner = await exchange("owner");
  assert.equal(owner.status, 200);
  assert.equal((await owner.json()).access_token, ownerToken);

  const other = await exchange("other");
  assert.equal(other.status, 403);
  const refused = await other.json();
  assert.equal(refused.access_token, undefined);
  assert.equal(typeof refused.error_description, "string");
  const logout = upstreamCalls.find(call => call.url.includes("/auth/v1/logout"));
  assert.equal(logout.url, "https://example.supabase.co/auth/v1/logout?scope=local");
  assert.equal(logout.headers.Authorization, `Bearer ${otherToken}`);

  assert.equal((await exchange("bad")).status, 400);
});

test("the owner's reads carry the session; other sessions are refused", async (t) => {
  const { base, upstreamCalls } = await setupOwner(t);
  const read = (token) => fetch(`${base}/rest/v1/rpc/get_tournament_admin_edit_context`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_event_key: "masters" }),
  });
  assert.equal((await read(ownerToken)).status, 200);
  assert.equal((await read(ownerToken)).status, 200);
  const dataCalls = upstreamCalls.filter(call => call.url.includes("/rest/v1/"));
  assert.equal(dataCalls.length, 2);
  assert.equal(dataCalls[0].method, "GET");
  assert.equal(dataCalls[0].url, "https://example.supabase.co/rest/v1/rpc/get_tournament_admin_edit_context?p_event_key=masters");
  assert.equal(dataCalls[0].headers.Authorization, `Bearer ${ownerToken}`);
  assert.equal(upstreamCalls.filter(call => call.url.endsWith("/auth/v1/user")).length, 1, "the owner check is remembered");

  const before = upstreamCalls.filter(call => call.url.includes("/rest/v1/")).length;
  assert.equal((await read(otherToken)).status, 403);
  assert.equal((await read("eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjF9.expired")).status, 401);
  assert.equal(upstreamCalls.filter(call => call.url.includes("/rest/v1/")).length, before);

  // A publishable key in the Authorization header is an anonymous read.
  const anonymous = await fetch(`${base}/rest/v1/season_configuration`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  assert.equal(anonymous.status, 200);
  assert.equal(upstreamCalls.at(-1).headers.Authorization, undefined);
});

test("the owner view stays read-only and offers no other Auth route", async (t) => {
  const { base, upstreamCalls } = await setupOwner(t);
  const signedIn = { apikey: key, Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" };
  const refusals = [
    [405, "/rest/v1/season_configuration", { method: "POST", headers: signedIn, body: "{}" }],
    [405, "/rest/v1/season_configuration?id=eq.current", { method: "PATCH", headers: signedIn, body: "{}" }],
    [405, "/rest/v1/season_configuration?id=eq.current", { method: "DELETE", headers: signedIn }],
    [403, "/auth/v1/token?grant_type=password", { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: "{}" }],
    [403, "/auth/v1/user", { method: "PUT", headers: signedIn, body: "{}" }],
    [403, "/auth/v1/signup", { method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: "{}" }],
    [403, "/auth/v1/admin/users", { headers: signedIn }],
    [403, "/auth/v1/user", { headers: { apikey: "sb_secret_example", Authorization: `Bearer ${ownerToken}` } }],
    [403, "/storage/v1/object/list/public", { headers: signedIn }],
  ];
  for (const [status, path, options] of refusals) {
    const response = await fetch(`${base}${path}`, options);
    assert.equal(response.status, status, `${options.method ?? "GET"} ${path}`);
  }
  assert.equal(upstreamCalls.filter(call => !call.url.endsWith("/auth/v1/user")).length, 0);
});

test("the owner's profile and sign-out are relayed", async (t) => {
  const { base, upstreamCalls } = await setupOwner(t);
  const owner = await fetch(`${base}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${ownerToken}` } });
  assert.equal(owner.status, 200);
  assert.equal((await owner.json()).id, "user-1");
  assert.equal((await fetch(`${base}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${otherToken}` } })).status, 403);
  const logout = await fetch(`${base}/auth/v1/logout?scope=global`, { method: "POST", headers: { apikey: key, Authorization: `Bearer ${ownerToken}` } });
  assert.equal(logout.status, 204);
  assert.equal(upstreamCalls.at(-1).url, "https://example.supabase.co/auth/v1/logout?scope=global");
});

test("a returning sign-in gets its stored page back on the callback address", () => {
  const cookie = `other=1; ${ownerNextCookie}=%2Fworldcup.html%3Fyear%3D2026`;
  const back = ownerCallbackLocation(new URL("http://127.0.0.1:8082/auth/callback?code=abc"), cookie);
  assert.equal(back.location, "/auth/callback?code=abc&next=%2Fworldcup.html%3Fyear%3D2026");
  assert.match(back.clearCookie, new RegExp(`^${ownerNextCookie}=; Path=/auth/callback; Max-Age=0`));
  assert.equal(ownerCallbackLocation(new URL("http://127.0.0.1:8082/auth/callback?error=access_denied"), cookie).location,
    "/auth/callback?error=access_denied&next=%2Fworldcup.html%3Fyear%3D2026");
  // Left alone: a callback that already has its page, one with no result, other paths, and unsafe stored paths.
  assert.equal(ownerCallbackLocation(new URL("http://127.0.0.1:8082/auth/callback?code=abc&next=/admin/"), cookie), null);
  assert.equal(ownerCallbackLocation(new URL("http://127.0.0.1:8082/auth/callback"), cookie), null);
  assert.equal(ownerCallbackLocation(new URL("http://127.0.0.1:8082/index.html?code=abc"), cookie), null);
  assert.equal(ownerCallbackLocation(new URL("http://127.0.0.1:8082/auth/callback?code=abc"), ""), null);
  for (const unsafe of ["%2F%2Fevil.example", "https%3A%2F%2Fevil.example", "%2F%5Cevil.example", "%E0%A4%A"]) {
    assert.equal(ownerCallbackLocation(new URL("http://127.0.0.1:8082/auth/callback?code=abc"), `${ownerNextCookie}=${unsafe}`), null, unsafe);
  }
});
