import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { adapterFor } from "./results/adapters/index.mjs";
import { createDatabase } from "./results/database.mjs";
import { loadDocument } from "./results/load.mjs";
import { syntheticWorkbooks } from "./results/synthetic-workbooks.mjs";

import { createProductionRelay, productionViewPath } from "./production-view.mjs";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
// `live --root <checkout>` shows another checkout of this site, such as a branch without this command.
const root = process.argv[2] === "live" && process.argv[3] === "--root" && process.argv[4]
  ? resolve(process.argv[4])
  : repositoryRoot;
const projectId = "nssgolf";
const networkId = "nssgolf-local";
const appHost = "127.0.0.1";
const appPort = 8080;
const liveAppPort = 8081;
const localPassword = "LocalNssgolf2026!";
const productionSupabaseHost = "kwaprkwemtxizorpnrzq.supabase.co";
// The deployed Worker rejects browser requests from the local origin, so public sheet reads go
// through this server instead. Only the anonymous sheet-read route is relayed; nothing is written.
const sheetWorkerOrigin = "https://small-mud-2771.nextweekmedia.workers.dev";
const sheetRelayPath = "/__local/sheet";
const users = [
  {
    id: "10000000-0000-4000-8000-000000000001",
    identityId: "20000000-0000-4000-8000-000000000001",
    discordId: "990000000000000001",
    email: "admin@nssgolf.test",
    name: "Avery Admin",
    role: "admin",
  },
  {
    id: "10000000-0000-4000-8000-000000000002",
    identityId: "20000000-0000-4000-8000-000000000002",
    discordId: "990000000000000002",
    email: "player@nssgolf.test",
    name: "Parker Player",
    role: "player",
  },
];

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".xml", "application/xml; charset=utf-8"],
]);
const privateSegments = new Set([
  ".agents",
  ".codex",
  ".git",
  ".github",
  "bot",
  "functions",
  "node_modules",
  "scripts",
  "supabase",
  "worker",
]);
const privateFiles = new Set([
  "agents.md",
  "dockerfile",
  "fly.toml",
  "package-lock.json",
  "package.json",
  "readme.md",
]);

function redact(message) {
  return String(message ?? "")
    .replace(/((?:ANON|SERVICE_ROLE|SECRET|PUBLISHABLE|JWT)_KEY)=\S+/g, "$1=<redacted>")
    .trim();
}

function run(command, args, { capture = false, input } = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    env: process.env,
    input,
    stdio: capture ? "pipe" : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = redact(result.stderr);
    throw new Error(`${command} ${args.join(" ")} failed${detail ? `: ${detail}` : "."}`);
  }
  return result.stdout ?? "";
}

function runSupabase(args, options = {}) {
  return run("supabase", [...args, "--network-id", networkId], options);
}

function ensureLocalNetwork() {
  const inspection = spawnSync("docker", ["network", "inspect", networkId], { cwd: root, stdio: "ignore" });
  if (inspection.status === 0) return;
  run("docker", ["network", "create", "-o", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1", networkId], { capture: true });
}

function startStack() {
  ensureLocalNetwork();
  runSupabase(["start"], { capture: true });
  console.log("Local NSS Golf Supabase stack is running on the isolated 5452x ports.");
}

function parseStatus() {
  const values = {};
  for (const line of runSupabase(["status", "-o", "env"], { capture: true }).split("\n")) {
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const name = line.slice(0, separator);
    const raw = line.slice(separator + 1).trim();
    values[name] = raw.startsWith('"') ? JSON.parse(raw) : raw;
  }
  values.PUBLISHABLE_KEY ||= values.ANON_KEY;
  values.SECRET_KEY ||= values.SERVICE_ROLE_KEY;
  for (const name of ["API_URL", "PUBLISHABLE_KEY", "SECRET_KEY"]) {
    if (!values[name]) throw new Error(`Local Supabase status did not provide ${name}.`);
  }
  return values;
}

async function requestJson(url, { key, token = key, body, method = "POST" } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { message: text }; }
  }
  if (!response.ok) {
    throw new Error(data?.message ?? data?.msg ?? data?.error_description ?? data?.error ?? `HTTP ${response.status}`);
  }
  return data;
}

async function waitForAuth(apiUrl) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      if ((await fetch(`${apiUrl}/auth/v1/settings`)).ok) return;
    } catch {
      // Auth can briefly reconnect while the database reset finishes.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error("Local Supabase Auth did not become ready.");
}

function runSql(sql) {
  run(
    "docker",
    ["exec", "-i", `supabase_db_${projectId}`, "psql", "--username", "postgres", "--dbname", "postgres", "--set", "ON_ERROR_STOP=on"],
    { capture: true, input: sql },
  );
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function bootstrapIdentities(status) {
  for (const user of users) {
    const created = await requestJson(`${status.API_URL}/auth/v1/admin/users`, {
      key: status.SECRET_KEY,
      body: {
        id: user.id,
        email: user.email,
        password: localPassword,
        email_confirm: true,
        user_metadata: { full_name: user.name },
      },
    });
    if ((created?.id ?? created?.user?.id) !== user.id) throw new Error(`Auth returned an unexpected ID for ${user.email}.`);
  }

  const identityValues = users.map((user) => `(
    ${sqlLiteral(user.identityId)}::uuid,
    ${sqlLiteral(user.discordId)},
    ${sqlLiteral(user.id)}::uuid,
    jsonb_build_object('sub', ${sqlLiteral(user.discordId)}, 'name', ${sqlLiteral(user.name)}),
    'discord',
    statement_timestamp(),
    statement_timestamp(),
    statement_timestamp()
  )`).join(",\n");
  const profileValues = users.map((user) => `(
    ${sqlLiteral(user.id)}::uuid,
    ${sqlLiteral(user.discordId)},
    ${sqlLiteral(user.role === "admin" ? "US" : "CA")},
    'America/Chicago',
    ${sqlLiteral(user.role === "admin" ? "S4" : "A25")}
  )`).join(",\n");
  const profileUpdates = users.map((user) => `
    UPDATE public.profiles
    SET username = ${sqlLiteral(`local-${user.role}`)},
        discord_user_id = ${sqlLiteral(user.discordId)},
        full_name = ${sqlLiteral(user.name)}
    WHERE user_id = ${sqlLiteral(user.id)}::uuid;`).join("\n");

  runSql(`
    INSERT INTO auth.identities (
      id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at
    ) VALUES ${identityValues};
    ${profileUpdates}
    INSERT INTO public.player_settings (
      user_id, discord_user_id, country_1, time_zone, current_global_rank
    ) VALUES ${profileValues};
  `);
  console.log("Bootstrapped synthetic admin and player identities with canonical Discord links.");
}

function verify() {
  runSql(`
    DO $$
    BEGIN
      IF (SELECT count(*) FROM auth.users WHERE email LIKE '%@nssgolf.test') <> 2 THEN
        RAISE EXCEPTION 'expected two local Auth users';
      END IF;
      IF (SELECT count(*) FROM auth.identities WHERE provider = 'discord' AND provider_id LIKE '99000000000000000%') <> 2 THEN
        RAISE EXCEPTION 'expected two canonical local Discord identities';
      END IF;
      IF NOT EXISTS (
        SELECT 1
        FROM public.discord_member_roles AS assignment
        JOIN public.discord_guild_sync_state AS sync
          ON sync.guild_id = assignment.guild_id
         AND sync.completed_at = assignment.scanned_at
        WHERE assignment.discord_user_id = '990000000000000001'
          AND assignment.role_id = '1069007873985740890'
      ) THEN
        RAISE EXCEPTION 'local admin role generation is incomplete';
      END IF;
      IF (SELECT count(*) FROM public.internal_ranked_gpi_ratings WHERE run_id = 9001) <> 3 THEN
        RAISE EXCEPTION 'local GPI fixture is incomplete';
      END IF;
    END;
    $$;
  `);
  console.log("Verified local users, Discord authorization fixtures, and GPI data.");
}

async function reset() {
  startStack();
  const status = parseStatus();
  runSupabase(["db", "reset", "--local"]);
  await waitForAuth(status.API_URL);
  await bootstrapIdentities(status);
  const database = createDatabase({ url: status.API_URL, key: status.SECRET_KEY });
  for (const [competition, makeWorkbook] of Object.entries(syntheticWorkbooks)) {
    const document = adapterFor(competition).build(makeWorkbook({ includePagePeriods: true }));
    for (const edition of document.editions) edition.status = "published";
    await loadDocument(document, database);
  }
  verify();
  console.log(`Local data is ready. Run \`npm run dev\`, then open http://${appHost}:${appPort}/__local/login.`);
}

function check() {
  startStack();
  verify();
  runSupabase(["test", "db", "--local", "supabase/tests"]);
  runSupabase(["db", "lint", "--local", "--fail-on", "error"]);
  runSupabase(["db", "advisors", "--local", "--fail-on", "error"]);
  console.log("Local database tests, lint, and advisors passed.");
}

function canonicalPathname(pathname) {
  const decoded = decodeURIComponent(pathname).replaceAll("\\", "/");
  const segments = [];
  for (const segment of decoded.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function safeAssetPath(pathname) {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.some((segment) => privateSegments.has(segment.toLowerCase()) || segment.startsWith("."))) return null;
  if (segments.length === 1 && privateFiles.has(segments[0].toLowerCase())) return null;
  let path = resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
  if (path !== root && !path.startsWith(`${root}${sep}`)) return null;
  if (!existsSync(path) && !extname(path)) path = `${path}.html`;
  if (existsSync(path) && statSync(path).isDirectory()) path = join(path, "index.html");
  // Mirror the Pages player shell for top-level custom URLs and Discord IDs.
  if (!existsSync(path) && /^\/(?:[a-z0-9][a-z0-9-]{0,14}[a-z0-9]|\d{1,20})$/i.test(pathname)) {
    return join(root, "404.html");
  }
  if (!existsSync(path) || !statSync(path).isFile() || !mimeTypes.has(extname(path).toLowerCase())) return null;
  return path;
}

function browserConfig(status) {
  const publicReads = status.publicReads || process.env.NSSGOLF_DEV_PUBLIC_DATA || "production";
  if(!["production", "local"].includes(publicReads)) throw new Error("NSSGOLF_DEV_PUBLIC_DATA must be production or local.");
  let resortConfig = "";
  if (process.env.NSSGOLF_DEV_RESORT_ORIGIN) {
    const origin = new URL(process.env.NSSGOLF_DEV_RESORT_ORIGIN);
    if (origin.protocol !== "http:" || origin.hostname !== "127.0.0.1") throw new Error("The local Resort Worker must use loopback HTTP.");
    resortConfig = `window.NSSGOLF_LOCAL_RESORT_ORIGIN=${JSON.stringify(origin.origin)};`;
  }
  return `${resortConfig}window.NSSGOLF_SUPABASE_CONFIG=${JSON.stringify({ url: status.API_URL, publishableKey: status.PUBLISHABLE_KEY, publicReads })};${(publicReads === "production" || status.livePreview) ? sheetRelayShim() : ""}`;
}

// Pages read public sheets from the Worker by URL or JSON body; both become one local GET.
function sheetRelayShim() {
  return `(()=>{const worker=${JSON.stringify(sheetWorkerOrigin)},nativeFetch=window.fetch;window.fetch=function(input,init){try{const request=typeof input==="string"||input instanceof URL?null:input;const url=new URL(request?request.url:String(input),location.href);const method=String(init?.method||request?.method||"GET").toUpperCase();if(url.origin===worker&&url.pathname==="/"&&(method==="GET"||method==="POST")){let sheetId=url.searchParams.get("sheetId"),range=url.searchParams.get("range");if(method==="POST"&&typeof init?.body==="string"){const body=JSON.parse(init.body);sheetId=sheetId||body?.sheetId;range=range||body?.range;}if(sheetId&&range)return nativeFetch.call(window,${JSON.stringify(sheetRelayPath)}+"?"+new URLSearchParams({sheetId,range}),{signal:init?.signal});}}catch{}return nativeFetch.apply(window,arguments);};})();`;
}

async function relaySheetRead(request, response, enabled) {
  const query = new URL(`http://${appHost}:${appPort}${request.url}`).searchParams;
  const sheetId = query.get("sheetId") || "";
  const range = query.get("range") || "";
  const headers = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
  if (!enabled || !/^[\w-]{20,80}$/.test(sheetId) || !range || range.length > 200) {
    response.writeHead(400, headers).end(JSON.stringify({ error: "Invalid sheet read." }));
    return;
  }
  try {
    const target = new URL(sheetWorkerOrigin);
    target.searchParams.set("sheetId", sheetId);
    target.searchParams.set("range", range);
    const upstream = await fetch(target, { signal: AbortSignal.timeout(15000) });
    const body = await upstream.text();
    response.writeHead(upstream.status, headers);
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    response.writeHead(502, headers).end(JSON.stringify({ error: "Sheet relay request failed." }));
  }
}

function injectLocalConfig(html, status) {
  const script = `<script>${browserConfig(status)}</script>`;
  return /<head(?:\s[^>]*)?>/i.test(html)
    ? html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}\n${script}`)
    : `${script}\n${html}`;
}

function localLoginPage(status) {
  const accountButtons = users.map((user) => `<button data-email="${user.email}" data-target="${user.role === "admin" ? "/admin/" : "/player-settings.html"}">${user.name} <small>${user.role}</small></button>`).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NSS Golf local login</title><script>${browserConfig(status)}</script>
<style>body{font:16px system-ui;max-width:34rem;margin:10vh auto;padding:1.5rem;color:#172033}main{display:grid;gap:1rem}button{font:inherit;text-align:left;padding:1rem;border:1px solid #ccd3df;border-radius:.75rem;background:#fff;cursor:pointer}button:hover{background:#f4f7fb}small{display:block;color:#667085;margin-top:.25rem}#status{min-height:1.5rem}</style></head>
<body><main><h1>Local NSS Golf accounts</h1><p>These synthetic users and their Discord identities exist only in the local Supabase stack.</p>${accountButtons}<button id="signout">Sign out</button><p id="status" role="status"></p></main>
<script type="module">import { createBrowserSupabaseClient } from "/auth/supabase-auth.js";
const client=createBrowserSupabaseClient();const status=document.querySelector("#status");
document.querySelectorAll("[data-email]").forEach((button)=>button.addEventListener("click",async()=>{status.textContent="Signing in...";const {error}=await client.auth.signInWithPassword({email:button.dataset.email,password:${JSON.stringify(localPassword)}});if(error){status.textContent=error.message;return;}location.assign(button.dataset.target);}));
document.querySelector("#signout").addEventListener("click",async()=>{await client.auth.signOut();status.textContent="Signed out.";});</script></body></html>`;
}

// With `productionRelay`, the server is the production view: no local accounts, and the pages'
// Supabase address is the relay.
function createAppServer(status, { productionRelay } = {}) {
  return createServer((request, response) => {
    let url;
    let pathname;
    try {
      url = new URL(`http://${appHost}:${appPort}${request.url ?? ""}`);
      pathname = canonicalPathname(url.pathname);
    } catch {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    if (productionRelay && (pathname === productionViewPath || pathname.startsWith(`${productionViewPath}/`))) {
      void productionRelay(request, response, pathname.slice(productionViewPath.length), url.search);
      return;
    }
    if (!request.url || !["GET", "HEAD"].includes(request.method ?? "")) {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    if (!productionRelay && pathname.toLowerCase() === "/__local/login") {
      const body = localLoginPage(status);
      response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" });
      response.end(request.method === "HEAD" ? undefined : body);
      return;
    }
    if (pathname === sheetRelayPath) {
      const enabled = Boolean(productionRelay) || (process.env.NSSGOLF_DEV_PUBLIC_DATA || "production") === "production";
      void relaySheetRead(request, response, enabled);
      return;
    }
    if (pathname.toLowerCase().startsWith("/__local/")) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    const path = safeAssetPath(pathname);
    if (!path) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    const extension = extname(path).toLowerCase();
    const source = readFileSync(path);
    const body = extension === ".html" ? injectLocalConfig(source.toString("utf8"), status) : source;
    response.writeHead(200, { "Cache-Control": "no-store", "Content-Type": mimeTypes.get(extension) });
    response.end(request.method === "HEAD" ? undefined : body);
  });
}

function startApp() {
  startStack();
  const server = createAppServer(parseStatus());
  server.listen(appPort, appHost, () => {
    console.log(`Local preview: http://${appHost}:${appPort}`);
    console.log(`Local accounts: http://${appHost}:${appPort}/__local/login`);
    console.log(`Public data: ${process.env.NSSGOLF_DEV_PUBLIC_DATA || "production"}; authentication and edits: local`);
    if ((process.env.NSSGOLF_DEV_PUBLIC_DATA || "production") === "production") console.log(`Public sheet reads: relayed through ${sheetRelayPath}`);
  });
}

function startLiveApp() {
  if (!existsSync(join(root, "index.html"))) throw new Error(`${root} is not a checkout of this site.`);
  const address = `http://${appHost}:${liveAppPort}`;
  // An empty publishable key leaves the pages on their own production key.
  const server = createAppServer(
    { API_URL: `${address}${productionViewPath}`, PUBLISHABLE_KEY: "", publicReads: "local", livePreview: true },
    { productionRelay: createProductionRelay({ upstream: `https://${productionSupabaseHost}` }) },
  );
  server.listen(liveAppPort, appHost, () => {
    console.log(`Production view: ${address}`);
    console.log("Public data is read from production, anonymously and read-only. Sign-in and edits are unavailable here; use `npm run dev` for those.");
  });
}

async function signIn(status, email) {
  return requestJson(`${status.API_URL}/auth/v1/token?grant_type=password`, {
    key: status.PUBLISHABLE_KEY,
    body: { email, password: localPassword },
  });
}

// The production view's wiring, checked against the local stack so the check never reaches production.
async function smokeProductionView(status) {
  const view = { PUBLISHABLE_KEY: "", publicReads: "local", livePreview: true };
  const server = createAppServer(view, { productionRelay: createProductionRelay({ upstream: status.API_URL }) });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, appHost, resolveListen);
  });
  const viewUrl = `http://${appHost}:${server.address().port}`;
  view.API_URL = `${viewUrl}${productionViewPath}`;
  try {
    const homepage = await (await fetch(`${viewUrl}/`)).text();
    if (!homepage.includes(view.API_URL) || homepage.includes(status.API_URL)) {
      throw new Error("Production view did not point its pages at the read-only relay.");
    }
    if ((await fetch(`${viewUrl}/__local/login`)).status !== 404) throw new Error("Production view offered the local accounts.");
    const rows = await requestJson(`${view.API_URL}/rest/v1/internal_ranked_gpi_ratings?run_id=eq.9001&select=discord_user_id`, {
      key: status.PUBLISHABLE_KEY,
      method: "GET",
    });
    if (!Array.isArray(rows) || rows.length !== 3) throw new Error("Production view relay did not return a public read.");
    const headers = { apikey: status.PUBLISHABLE_KEY, "Content-Type": "application/json" };
    const write = await fetch(`${view.API_URL}/rest/v1/internal_ranked_gpi_ratings`, { method: "POST", headers, body: "{}" });
    const session = await fetch(`${view.API_URL}/auth/v1/user`, { headers });
    if (write.status !== 405 || session.status !== 403) throw new Error("Production view relay accepted a write or an Auth request.");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  }
}

async function smoke() {
  startStack();
  const status = parseStatus();
  const server = createAppServer(status);
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, appHost, resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local smoke server did not start.");
  const previewUrl = `http://${appHost}:${address.port}`;
  try {
    const homepage = await (await fetch(`${previewUrl}/`)).text();
    if (!homepage.includes(status.API_URL) || homepage.includes(productionSupabaseHost)) {
      throw new Error("Local preview did not inject the isolated Supabase configuration.");
    }
    if (!homepage.includes(`"publicReads":"${process.env.NSSGOLF_DEV_PUBLIC_DATA || "production"}"`)) {
      throw new Error("Local preview did not select the requested public-data source.");
    }
    for (const path of ["/AGENTS.md", "/package.json", "/supabase/config.toml", "/scripts/local-development.mjs", "/%2e%2e/supabase/config.toml"]) {
      if ((await fetch(`${previewUrl}${path}`)).status !== 404) throw new Error(`${path} exposed a protected repository file.`);
    }
    const publicRows = await requestJson(`${status.API_URL}/rest/v1/internal_ranked_gpi_ratings?run_id=eq.9001&select=discord_user_id`, {
      key: status.PUBLISHABLE_KEY,
      method: "GET",
    });
    if (!Array.isArray(publicRows) || publicRows.length !== 3) throw new Error("Public local GPI fixture was unavailable.");

    for (const [competition, edition] of Object.entries({
      masters: "2026", championship: "2026", noptational: "2026", lightningcup: "2026",
      worldopen: "2026", worldcup: "2025", proleague: "7", superleague: "6",
    })) {
      const result = await requestJson(`${status.API_URL}/rest/v1/rpc/published_tournament_results`, {
        key: status.PUBLISHABLE_KEY, body: { p_competition: competition, p_edition: edition },
      });
      if (!result?.entrants?.length || !(result.matches?.length || result.stroke_rounds?.length)) {
        throw new Error(`No published tournament fixture for ${competition} ${edition}.`);
      }
    }
    const [adminSession, playerSession] = await Promise.all(users.map((user) => signIn(status, user.email)));
    const actor = async (session) => requestJson(`${status.API_URL}/rest/v1/rpc/get_my_discord_actor`, {
      key: status.PUBLISHABLE_KEY,
      token: session.access_token,
      body: {},
    });
    const [adminActor, playerActor] = await Promise.all([actor(adminSession), actor(playerSession)]);
    if (adminActor?.[0]?.is_admin !== true || playerActor?.[0]?.is_admin !== false) {
      throw new Error("Synthetic admin/player authorization boundaries were incorrect.");
    }
    const denied = await fetch(`${status.API_URL}/rest/v1/rpc/get_tournament_admin_edit_context`, {
      method: "POST",
      headers: {
        apikey: status.PUBLISHABLE_KEY,
        Authorization: `Bearer ${playerSession.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    if (denied.ok) throw new Error("Synthetic non-admin could access the tournament admin context.");
    const adminContext = await requestJson(`${status.API_URL}/rest/v1/rpc/get_tournament_admin_edit_context`, {
      key: status.PUBLISHABLE_KEY,
      token: adminSession.access_token,
      body: {},
    });
    if (!Array.isArray(adminContext) || adminContext.length < 1) throw new Error("Synthetic admin could not access the tournament admin context.");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  }
  await smokeProductionView(status);
  console.log("Verified local authentication, public-data source selection, protected files, fixtures, and admin isolation.");
}

async function main() {
  const command = process.argv[2];
  if (command === "app") return startApp();
  if (command === "check") return check();
  if (command === "live") return startLiveApp();
  if (command === "reset") return reset();
  if (command === "smoke") return smoke();
  if (command === "start") return startStack();
  if (command === "verify") {
    startStack();
    return verify();
  }
  if (command === "stop") {
    runSupabase(["stop", "--project-id", projectId]);
    return console.log("Local NSS Golf stack stopped; its data volume was preserved.");
  }
  throw new Error("Usage: node scripts/local-development.mjs <app|check|live|reset|smoke|start|stop|verify>");
}

try {
  await main();
} catch (error) {
  console.error(redact(error instanceof Error ? error.message : error));
  process.exitCode = 1;
}
