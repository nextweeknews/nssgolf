import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { DEFAULT_SEASON_CONFIGURATION, normalizeSeasonConfiguration } from "../season-configuration-core.mjs";

const source = readFileSync(new URL("../auth/supabase-auth.js", import.meta.url), "utf8")
  .replace(/^import .*\n/m, "").replace(/^export /gm, "");

function setup(publicReads) {
  const requests = [];
  const context = vm.createContext({
    NSSGOLF_SUPABASE_CONFIG:{url:"http://127.0.0.1:54521",publishableKey:"local-publishable",publicReads},
    URL, Request,
    createClient:(url, key, options) => ({url,key,options}),
    fetch:async request => {requests.push(request);return new Response("[]");},
  });
  vm.runInContext(source + "\nglobalThis.clients={auth:createBrowserSupabaseClient(),public:createPublicReadSupabaseClient()};", context);
  return {context,requests,auth:context.clients.auth,publicClient:context.clients.public};
}

test("production presentation data has an isolated anonymous client while auth stays local", async () => {
  const {context,auth,publicClient,requests} = setup("production");
  assert.equal(auth.url, "http://127.0.0.1:54521");
  assert.equal(auth.options.auth.persistSession, true);
  assert.equal(publicClient.url, "https://kwaprkwemtxizorpnrzq.supabase.co");
  assert.equal(publicClient.options.auth.persistSession, false);
  assert.equal(publicClient.options.auth.autoRefreshToken, false);
  assert.equal(publicClient.options.auth.detectSessionInUrl, false);
  assert.notEqual(auth, publicClient);
  assert.equal(vm.runInContext("createPublicReadSupabaseClient()", context), publicClient);
  await publicClient.options.global.fetch(`${publicClient.url}/rest/v1/ranked?select=season,payload`, {headers:{Authorization:"Bearer local-session"}});
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get("Authorization"), null);
  assert.equal(requests[0].headers.get("apikey"), publicClient.key);
});

test("public data rejects writes, RPCs, Auth endpoints, and other origins before any network request", () => {
  const {publicClient,requests} = setup("production");
  const fetch = publicClient.options.global.fetch;
  for (const method of ["POST","PATCH","PUT","DELETE"]) {
    assert.throws(() => fetch(`${publicClient.url}/rest/v1/ranked`, {method}), /table reads only/);
  }
  for (const path of ["/auth/v1/user","/rest/v1/rpc/set_season_configuration","/storage/v1/object/list/public"]) {
    assert.throws(() => fetch(`${publicClient.url}${path}`), /table reads only/);
  }
  assert.throws(() => fetch("https://example.test/rest/v1/ranked"), /table reads only/);
  assert.equal(requests.length, 0);
});

test("fixture mode routes public reads locally without changing local Auth", async () => {
  const {auth,publicClient,requests} = setup("local");
  assert.equal(auth.url, "http://127.0.0.1:54521");
  assert.equal(publicClient.url, auth.url);
  await publicClient.options.global.fetch(`${publicClient.url}/rest/v1/ranked`, {method:"HEAD"});
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "HEAD");
  assert.equal(requests[0].headers.get("apikey"), "local-publishable");
});

test("public season configuration follows the selected data source", async () => {
  const connectionSource = readFileSync(new URL("../supabase-public-config.mjs", import.meta.url), "utf8").replace(/^export /gm, "");
  const configSource = ["../season-configuration-loader.mjs", "../config.js"]
    .map(path => readFileSync(new URL(path, import.meta.url), "utf8").replace(/^import .*\n/gm, "").replace(/^export /gm, ""))
    .join("\n");
  for (const publicReads of ["production","local"]) {
    let target;
    const context = vm.createContext({
      NSSGOLF_SUPABASE_CONFIG:{url:"http://127.0.0.1:54521",publishableKey:"local-publishable",publicReads},
      DEFAULT_SEASON_CONFIGURATION, normalizeSeasonConfiguration, AbortController, setTimeout, clearTimeout,
      fetch:async url => {target = url;return {ok:true,json:async () => [{ranked_league_season:14,shotgun_pro_league_season:8,shotgun_pro_league_stage:2,super_league_season:7}]};},
    });
    await vm.runInContext(`(async () => {${connectionSource}\n${configSource}\n globalThis.season=CURRENT_RANKED_LEAGUE_SEASON;})()`, context);
    assert.equal(context.season, "Season_14");
    assert.equal(new URL(target).origin, publicReads === "production" ? "https://kwaprkwemtxizorpnrzq.supabase.co" : "http://127.0.0.1:54521");
  }
});
