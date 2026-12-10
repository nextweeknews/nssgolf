// Read-only relay behind `npm run dev:live` and `npm run dev:owner`.
//
// The production view gives its pages this server as their Supabase address. The relay passes on
// only Data API reads, and only as GET or HEAD. PostgREST runs those in a read-only transaction,
// so a relayed call that tried to write is refused by the database itself.
//
// `dev:live` passes on anonymous reads only. `dev:owner` also relays Discord sign-in, and hands a
// production session to the page only when it belongs to one configured Discord account; that
// account's reads carry its session, so admin pages show what production shows the owner.
//
// Both views also read Pro League team logos an admin uploaded to the public `team-logos` bucket,
// anonymously and as GET or HEAD only, one file at a time by its exact upload name. Every other
// Storage path, including uploads, is refused.

export const productionViewPath = "/__local/production";

// Production Auth matches its allowed redirect URLs against the whole address, query included, so the
// owner view always returns to the bare callback and carries the page's `next` path in this cookie;
// the owner server puts it back on the callback address (`ownerCallbackLocation`).
export const ownerNextCookie = "nssgolf_owner_next";
const ownerNextMaxAge = 15 * 60;

const safeNextPath = value => typeof value === "string" && /^\/(?![\/\\])/.test(value) && value.length <= 512;

function readCookie(header, name) {
  for (const part of String(header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return "";
      }
    }
  }
  return "";
}

// Where a returning sign-in should go instead, with the cookie that clears the stored path; null to
// serve the callback page as it is.
export function ownerCallbackLocation(url, cookieHeader) {
  if (!/^\/auth\/callback\/?$/.test(url.pathname) || url.searchParams.has("next")) return null;
  if (!url.searchParams.has("code") && !url.searchParams.has("error")) return null;
  const next = readCookie(cookieHeader, ownerNextCookie);
  if (!safeNextPath(next)) return null;
  const location = new URL(url);
  location.searchParams.set("next", next);
  return {
    location: `${location.pathname}${location.search}${location.hash}`,
    clearCookie: `${ownerNextCookie}=; Path=/auth/callback; Max-Age=0; HttpOnly; SameSite=Lax`,
  };
}

const maxBodyBytes = 64 * 1024;
const dataPath = /^\/rest\/v1\/(?:rpc\/)?[A-Za-z_]\w*$/;
// The public URL of an uploaded team logo: `<team id>/<uuid>.png` in the `team-logos` bucket.
const teamLogoPath = /^\/storage\/v1\/object\/public\/team-logos\/[0-9]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/;
const publishableKey = /^sb_publishable_[\w-]+$/;
const requestHeaders = ["accept", "accept-profile", "prefer", "range", "range-unit"];
const responseHeaders = ["content-type", "content-range"];
const imageHeaders = ["content-type", "etag", "last-modified"];
const discordUserId = /^\d{15,25}$/;
const sessionToken = /^Bearer (eyJ[\w-]*\.[\w-]+\.[\w-]+)$/;
const ownerCheckMs = 60 * 1000;

function refuse(response, statusCode, message) {
  response.writeHead(statusCode, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
  // Auth clients read `error_description`; the Data API client reads `message`.
  response.end(JSON.stringify({ message, error_description: message }));
}

// True only for a user whose linked Discord identity is the owner's.
export function isOwnerUser(user, ownerDiscordId) {
  if (!discordUserId.test(ownerDiscordId) || !Array.isArray(user?.identities)) return false;
  return user.identities.some(identity => identity?.provider === "discord" &&
    [identity.id, identity.provider_id, identity.identity_data?.provider_id, identity.identity_data?.sub]
      .some(value => String(value ?? "") === ownerDiscordId));
}

async function readArguments(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) return null;
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// `path` is the request path after `productionViewPath`; `search` is its query string.
// With `ownerDiscordId`, the relay also offers Discord sign-in to that one account.
export function createProductionRelay({ upstream, fetchUpstream = fetch, ownerDiscordId = "" }) {
  const origin = new URL(upstream).origin;
  const owner = String(ownerDiscordId ?? "").trim();
  if (owner && !discordUserId.test(owner)) throw new Error("The owner must be a numeric Discord user ID.");
  const checkedSessions = new Map();

  const send = (target, options) => fetchUpstream(target, { redirect: "error", signal: AbortSignal.timeout(15000), ...options });

  async function pass(response, result, { headOnly = false, headers = responseHeaders } = {}) {
    const body = Buffer.from(await result.arrayBuffer());
    const forwarded = { "Cache-Control": "no-store" };
    for (const name of headers) {
      const value = result.headers.get(name);
      if (value) forwarded[name] = value;
    }
    response.writeHead(result.status, forwarded);
    response.end(headOnly ? undefined : body);
  }

  async function revoke(key, accessToken) {
    try {
      await send(new URL("/auth/v1/logout?scope=local", origin), {
        method: "POST", headers: { apikey: key, Authorization: `Bearer ${accessToken}` },
      });
    } catch {
      // The session stays unused: its tokens never reach the page.
    }
  }

  // "owner", "other" or "invalid"; production being unreachable throws.
  async function sessionOwner(key, token) {
    const now = Date.now();
    const known = checkedSessions.get(token);
    if (known && known.until > now) return known.result;
    const result = await send(new URL("/auth/v1/user", origin), {
      method: "GET", headers: { apikey: key, Authorization: `Bearer ${token}` },
    });
    if (result.status >= 500) throw new Error("Production Auth failed.");
    const user = result.ok ? await result.json().catch(() => null) : null;
    const verdict = !result.ok ? "invalid" : isOwnerUser(user, owner) ? "owner" : "other";
    if (verdict !== "invalid") {
      for (const [stored, entry] of checkedSessions) if (entry.until <= now) checkedSessions.delete(stored);
      if (checkedSessions.size >= 100) checkedSessions.clear();
      checkedSessions.set(token, { result: verdict, until: now + ownerCheckMs });
    }
    return verdict;
  }

  async function relayAuth(request, response, path, search) {
    const method = request.method ?? "";
    const query = new URLSearchParams(search);
    if (path === "/auth/v1/authorize" && method === "GET") {
      // The browser is sent to production's Discord sign-in, which returns it to this server's callback.
      let back;
      try {
        back = new URL(query.get("redirect_to") ?? "");
      } catch {
        back = null;
      }
      const challenge = query.get("code_challenge") ?? "";
      if (query.get("provider") !== "discord" || back?.origin !== `http://${request.headers.host}` ||
          !["127.0.0.1", "localhost"].includes(back.hostname) || !/^\/auth\/callback\/?$/.test(back.pathname) ||
          !/^[a-zA-Z0-9_-]{43}$/.test(challenge) || query.get("code_challenge_method")?.toLowerCase() !== "s256") {
        refuse(response, 403, "The owner view signs in with Discord and returns to this server only.");
        return;
      }
      const target = new URL("/auth/v1/authorize", origin);
      target.search = new URLSearchParams({ provider: "discord", redirect_to: `${back.origin}/auth/callback`,
        code_challenge: challenge, code_challenge_method: "s256" }).toString();
      if (query.has("scopes")) target.searchParams.set("scopes", query.get("scopes"));
      const next = back.searchParams.get("next");
      const headers = { "Cache-Control": "no-store", Location: target.toString() };
      headers["Set-Cookie"] = safeNextPath(next)
        ? `${ownerNextCookie}=${encodeURIComponent(next)}; Path=/auth/callback; Max-Age=${ownerNextMaxAge}; HttpOnly; SameSite=Lax`
        : `${ownerNextCookie}=; Path=/auth/callback; Max-Age=0; HttpOnly; SameSite=Lax`;
      response.writeHead(302, headers);
      response.end();
      return;
    }

    const key = String(request.headers.apikey ?? "");
    if (!publishableKey.test(key)) {
      refuse(response, 403, "The owner view accepts a publishable key only.");
      return;
    }
    const token = sessionToken.exec(String(request.headers.authorization ?? ""))?.[1];
    try {
      if (path === "/auth/v1/token" && method === "POST" && ["pkce", "refresh_token"].includes(query.get("grant_type"))) {
        let body;
        try {
          body = await readArguments(request);
        } catch {
          if (!response.destroyed) refuse(response, 400, "The request body could not be read.");
          return;
        }
        if (!body) {
          refuse(response, 400, "The sign-in request must be a JSON object under 64 KB.");
          return;
        }
        const target = new URL(path, origin);
        target.search = `?grant_type=${query.get("grant_type")}`;
        const result = await send(target, {
          method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        if (!result.ok) {
          await pass(response, result);
          return;
        }
        const session = await result.json().catch(() => null);
        if (!isOwnerUser(session?.user, owner)) {
          if (typeof session?.access_token === "string") await revoke(key, session.access_token);
          refuse(response, 403, "This development server accepts only its owner's Discord account.");
          return;
        }
        response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify(session));
        return;
      }
      if (path === "/auth/v1/user" && method === "GET" && token) {
        const result = await send(new URL(path, origin), {
          method: "GET", headers: { apikey: key, Authorization: `Bearer ${token}` },
        });
        if (!result.ok) {
          await pass(response, result);
          return;
        }
        const user = await result.json().catch(() => null);
        if (!isOwnerUser(user, owner)) {
          refuse(response, 403, "This development server accepts only its owner's Discord account.");
          return;
        }
        response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
        response.end(JSON.stringify(user));
        return;
      }
      if (path === "/auth/v1/logout" && method === "POST" && token) {
        const scope = query.get("scope");
        const target = new URL(path, origin);
        if (["global", "local", "others"].includes(scope)) target.search = `?scope=${scope}`;
        checkedSessions.delete(token);
        await pass(response, await send(target, { method: "POST", headers: { apikey: key, Authorization: `Bearer ${token}` } }));
        return;
      }
    } catch {
      if (!response.headersSent) refuse(response, 502, "Production could not be reached.");
      return;
    }
    refuse(response, 403, "The owner view offers Discord sign-in, session refresh, sign-out and reads only.");
  }

  return async function relay(request, response, path, search = "") {
    if (owner && path.startsWith("/auth/v1/")) {
      await relayAuth(request, response, path, search);
      return;
    }
    if (teamLogoPath.test(path)) {
      // A public file: no key, session or cookie is sent on, and nothing is written.
      if (!["GET", "HEAD"].includes(request.method ?? "")) {
        refuse(response, 405, "Team logos are read-only here.");
        return;
      }
      try {
        const result = await send(new URL(path, origin), { method: request.method === "HEAD" ? "HEAD" : "GET" });
        const type = result.headers.get("content-type") ?? "";
        if (result.ok && !/^image\/png\b/i.test(type)) {
          refuse(response, 502, "Production returned something other than a PNG logo.");
          return;
        }
        await pass(response, result, { headOnly: request.method === "HEAD", headers: imageHeaders });
      } catch {
        if (!response.headersSent) refuse(response, 502, "Production could not be reached.");
      }
      return;
    }
    if (!dataPath.test(path)) {
      refuse(response, 403, owner
        ? "The owner view is read-only. Storage, other than team logos, and realtime are unavailable here."
        : "The production view reads public data only. Sign-in, storage other than team logos, and realtime are unavailable here; use `npm run dev` for those.");
      return;
    }
    const method = request.method ?? "";
    const callsFunction = path.startsWith("/rest/v1/rpc/");
    if (!["GET", "HEAD"].includes(method) && !(method === "POST" && callsFunction)) {
      refuse(response, 405, "The production view is read-only.");
      return;
    }
    const key = String(request.headers.apikey ?? "");
    if (!publishableKey.test(key)) {
      refuse(response, 403, "The production view accepts a publishable key only.");
      return;
    }

    // In the owner view a signed-in page's reads carry its session, once it is known to be the owner's.
    let authorization;
    const token = owner ? sessionToken.exec(String(request.headers.authorization ?? ""))?.[1] : undefined;
    if (token) {
      let verdict;
      try {
        verdict = await sessionOwner(key, token);
      } catch {
        refuse(response, 502, "Production could not be reached.");
        return;
      }
      if (verdict === "invalid") {
        refuse(response, 401, "The session has expired or was signed out.");
        return;
      }
      if (verdict !== "owner") {
        refuse(response, 403, "This development server accepts only its owner's Discord account.");
        return;
      }
      authorization = `Bearer ${token}`;
    }

    const target = new URL(path, origin);
    target.search = search;
    if (method === "POST") {
      // Pages post a function's arguments as JSON; a GET takes them from the query string.
      // A null argument is left out, which selects the function's default.
      let args;
      try {
        args = await readArguments(request);
      } catch {
        if (!response.destroyed) refuse(response, 400, "The request body could not be read.");
        return;
      }
      if (!args) {
        refuse(response, 400, "Function arguments must be a JSON object under 64 KB.");
        return;
      }
      for (const [name, value] of Object.entries(args)) {
        if (value === null || value === undefined) continue;
        // PostgREST expects a PostgreSQL text array in a GET argument to this RPC.
        if (path === "/rest/v1/rpc/published_player_results" && name === "p_proleague_names" && Array.isArray(value)) {
          if (!value.every(item => typeof item === "string")) {
            refuse(response, 400, "Pro League names must be strings.");
            return;
          }
          const names = value.map(item => '"' + item.replace(/["\\]/g, '\\$&') + '"');
          target.searchParams.append(name, "{" + names.join(",") + "}");
        } else {
          target.searchParams.append(name, typeof value === "object" ? JSON.stringify(value) : String(value));
        }
      }
    }

    // Cookies, and any session other than the verified owner's, are never sent on.
    const headers = { apikey: key };
    if (authorization) headers.Authorization = authorization;
    for (const name of requestHeaders) {
      if (request.headers[name]) headers[name] = request.headers[name];
    }
    try {
      const result = await send(target, { method: method === "HEAD" ? "HEAD" : "GET", headers });
      await pass(response, result, { headOnly: method === "HEAD" });
    } catch {
      if (!response.headersSent) refuse(response, 502, "Production could not be reached.");
    }
  };
}
