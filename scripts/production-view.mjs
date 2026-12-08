// Read-only relay behind `npm run dev:live`.
//
// The production view gives its pages this server as their Supabase address. The relay passes on
// only anonymous Data API reads, and only as GET or HEAD. PostgREST runs those in a read-only
// transaction, so a relayed call that tried to write is refused by the database itself.

export const productionViewPath = "/__local/production";

const maxBodyBytes = 64 * 1024;
const dataPath = /^\/rest\/v1\/(?:rpc\/)?[A-Za-z_]\w*$/;
const publishableKey = /^sb_publishable_[\w-]+$/;
const requestHeaders = ["accept", "accept-profile", "prefer", "range", "range-unit"];
const responseHeaders = ["content-type", "content-range"];

function refuse(response, statusCode, message) {
  response.writeHead(statusCode, { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify({ message }));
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
export function createProductionRelay({ upstream, fetchUpstream = fetch }) {
  const origin = new URL(upstream).origin;
  return async function relay(request, response, path, search = "") {
    if (!dataPath.test(path)) {
      refuse(response, 403, "The production view reads public data only. Sign-in, storage and realtime are unavailable here; use `npm run dev` for those.");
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

    // The visitor's session token and cookies are never sent on: every read is anonymous.
    const headers = { apikey: key };
    for (const name of requestHeaders) {
      if (request.headers[name]) headers[name] = request.headers[name];
    }
    try {
      const result = await fetchUpstream(target, {
        method: method === "HEAD" ? "HEAD" : "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      const body = Buffer.from(await result.arrayBuffer());
      const forwarded = { "Cache-Control": "no-store" };
      for (const name of responseHeaders) {
        const value = result.headers.get(name);
        if (value) forwarded[name] = value;
      }
      response.writeHead(result.status, forwarded);
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      refuse(response, 502, "Production could not be reached.");
    }
  };
}
