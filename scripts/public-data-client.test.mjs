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

function sharedStorage(){
  const entries = new Map();
  return {
    getItem:key => entries.get(key) ?? null,
    setItem:(key, value) => entries.set(key, String(value)),
    removeItem:key => entries.delete(key),
  };
}

test("a season refresh that finishes after another tab invalidates it cannot restore the old seasons", async () => {
  const loader = readFileSync(new URL("../season-configuration-loader.mjs", import.meta.url), "utf8")
    .replace(/^import .*\n/gm, "").replace(/^export /gm, "");
  function page(localStorage, fetch){
    const context = vm.createContext({
      localStorage, crypto:globalThis.crypto, fetch, AbortController, setTimeout, clearTimeout,
      DEFAULT_SEASON_CONFIGURATION, normalizeSeasonConfiguration, SEASON_CONFIGURATION_URL:"https://local.test",
      SEASON_CONFIGURATION_KEY:"test",
    });
    return vm.runInContext(loader + "\n({ loadSeasonConfiguration, forgetSavedSeasonConfiguration, read:() => readSavedSeasonConfiguration(localStorage, SEASON_CONFIGURATION_URL) })", context);
  }
  const response = season => ({ ok:true, json:async () => [{ super_league_season:season }] });
  for(const hasNewCopy of [false, true]){
    const storage = sharedStorage();
    const editor = page(storage, async () => response(7));
    await editor.loadSeasonConfiguration();
    let release;
    const staleTab = page(storage, () => new Promise(resolve => { release = () => resolve(response(7)); }));
    assert.equal((await staleTab.loadSeasonConfiguration()).superLeagueSeason, 7);

    editor.forgetSavedSeasonConfiguration();
    if(hasNewCopy) await page(storage, async () => response(8)).loadSeasonConfiguration();
    release();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(editor.read()?.configuration.superLeagueSeason, hasNewCopy ? 8 : undefined);
    assert.equal((await page(storage, async () => response(8)).loadSeasonConfiguration()).superLeagueSeason, 8);
  }
});

test("a failed account lookup preserves the saved display and retries on the next auth event", async () => {
  const topbar = readFileSync(new URL("../site-topbar.js", import.meta.url), "utf8").replace(/^import .*\n/gm, "");
  const localStorage = sharedStorage();
  const key = "nssgolf.topbarAccount.v1";
  const saved = { userId:"player", displayName:"Saved name", avatarUrl:"https://local.test/saved.png", discordId:"123", playerUrl:"", isAdmin:false, communities:{ nss:"2023-03-14T18:00:00Z" } };
  const session = { access_token:"synthetic", user:{ id:"player", user_metadata:{ name:"Old name", avatar_url:"https://local.test/old.png", sub:"456" } } };
  const liveUser = { id:"player", user_metadata:{ name:"Updated name", avatar_url:"https://local.test/new.png", sub:"789" } };
  let onAuthEvent;
  let requests = 0;
  const client = {
    auth:{
      getSession:async () => ({ data:{ session:null } }),
      onAuthStateChange:callback => { onAuthEvent = callback; },
      getUser:async () => ++requests === 1 ? { error:{ status:503 } } : { data:{ user:liveUser } },
    },
    from:() => ({ select(){ return this; }, eq(){ return this; }, maybeSingle:async () => ({ data:null }) }),
    rpc:async name => name === "get_my_discord_memberships"
      ? (requests === 1 ? { error:{ status:503 } } : { data:[{ community:"nss", joined_at:"2023-03-14T18:00:00Z" }, { community:"resort", joined_at:null }] })
      : { data:false },
  };
  const paints = [];
  const context = vm.createContext({
    createBrowserSupabaseClient:() => client, localStorage, document:{ querySelector:() => null },
    location:{ search:"" }, URLSearchParams, loadSeasonConfiguration:async () => ({}),
    mountEventsSidebar:() => {}, setCommunityMemberships:() => {}, playerUrlPathForSlug:() => "", recordPaint:account => paints.push(account),
  });
  vm.runInContext(topbar, context);
  await new Promise(resolve => setImmediate(resolve));
  // Observe the accounts passed to the renderer while exercising the actual auth events and storage.
  vm.runInContext("ensureTopbarMenu = () => ({}); paintAccount = (_menu, _button, _link, account) => recordPaint(account);", context);
  localStorage.setItem(key, JSON.stringify(saved));
  onAuthEvent("SIGNED_IN", session);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(paints.at(-1))), saved);
  assert.deepEqual(JSON.parse(localStorage.getItem(key)), saved);

  onAuthEvent("TOKEN_REFRESHED", session);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.equal(paints.at(-1).displayName, "Updated name");
  assert.equal(JSON.parse(localStorage.getItem(key)).avatarUrl, liveUser.user_metadata.avatar_url);
  // Discord memberships are saved with the account; a failed lookup keeps the saved ones.
  assert.deepEqual(JSON.parse(localStorage.getItem(key)).communities, { nss:"2023-03-14T18:00:00Z", resort:null });
  onAuthEvent("SIGNED_IN", session);
  assert.equal(requests, 2);
});
