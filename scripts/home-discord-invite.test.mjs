import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

const source = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bootstrap = source.match(/<script id="discordInviteBootstrap">([\s\S]*?)<\/script>/)[1];
const controller = source.slice(source.indexOf("    const discordInviteState = window.homeDiscordInviteState;"), source.indexOf("    async function loadMemberSearchRows()"));

function setup({ user = null, hint = null, expired = false, storageFails = false } = {}) {
  const values = new Map();
  if(user) values.set("sb-kwaprkwemtxizorpnrzq-auth-token", JSON.stringify({ user, expires_at:Date.now() / 1000 + (expired ? -60 : 3600) }));
  if(hint) values.set("nssgolf.home.discordInvite.v1", JSON.stringify(hint));
  const scripts = [];
  const timers = new Map();
  const classes = new Set();
  const root = { dataset:{}, classList:{ add:value => classes.add(value), remove:value => classes.delete(value) } };
  const context = vm.createContext({
    window:{}, document:{ documentElement:root, head:{ appendChild:script => scripts.push(script) }, createElement:() => ({ blocking:"", setAttribute(){} }) },
    localStorage:{ getItem:key => { if(storageFails) throw Error("storage unavailable"); return values.get(key) ?? null; }, setItem:(key, value) => values.set(key, value) },
    URL, Date, Promise,
    setTimeout:fn => { const id = timers.size + 1; timers.set(id, fn); return id; }, clearTimeout:id => timers.delete(id),
  });
  vm.runInContext(bootstrap, context);
  return { context, root, classes, scripts, timers, values, state:context.window.homeDiscordInviteState };
}

const user = { id:"synthetic-user" };
const cached = visible => ({ userId:user.id, visible, expiresAt:Date.now() + 60000 });

test("the first layout collapses a cached member banner and keeps a guest banner visible", () => {
  const member = setup({ user, hint:cached(false) });
  assert.equal(member.root.dataset.discordInvite, "hidden");
  assert.equal(member.scripts.length, 0);
  assert.equal(setup().root.dataset.discordInvite, "visible");
  assert.equal(setup({ storageFails:true }).root.dataset.discordInvite, "visible");
  assert.match(source, /html\[data-discord-invite="hidden"\] \.home-discord-invite\{ display:none; \}/);
});

test("unknown or expired signed-in hints resolve before the first layout, with a bounded wait", () => {
  for(const options of [{user}, {user, hint:cached(false), expired:true}, {user, hint:{...cached(false), userId:"other-user"}}]) {
    const page = setup(options);
    assert.equal(page.root.dataset.discordInvite, "hidden");
    assert.equal(page.classes.has("discord-invite-pending"), true);
    assert.equal(page.state.released, undefined);
    [...page.timers.values()][0]();
    assert.equal(page.state.released, true);
    assert.equal(page.classes.has("discord-invite-pending"), false);
  }
});

async function runController(page, isMember, sessionUser = user) {
  const changes = [];
  page.context.supabase = { auth:{ getSession:async () => ({ data:{ session:sessionUser ? { user:sessionUser } : null } }), getUser:async () => ({ data:{ user:sessionUser }, error:null }) } };
  page.context.userHasDiscordMemberRecord = async () => typeof isMember === "function" ? isMember() : isMember;
  page.context.setDiscordInviteVisible = visible => { changes.push(visible); page.root.dataset.discordInvite = visible ? "visible" : "hidden"; };
  vm.runInContext(controller, page.context);
  changes.length = 0;
  await vm.runInContext("updateDiscordInviteVisibility()", page.context);
  return changes;
}

test("initial membership decides the banner once without an intermediate hide/show", async () => {
  for(const [member, expected] of [[true, false], [false, true]]) {
    const page = setup({user});
    assert.deepEqual(await runController(page, member), [expected]);
    assert.equal(page.state.released, true);
    assert.equal(JSON.parse(page.values.get(page.state.cacheKey)).visible, expected);
  }
  assert.deepEqual(await runController(setup({user, hint:cached(false)}), true), []);
});

test("late responses cache the next visit's state without moving painted content", async () => {
  const page = setup({user});
  [...page.timers.values()][0]();
  assert.deepEqual(await runController(page, false), []);
  assert.equal(page.root.dataset.discordInvite, "hidden");
  assert.equal(JSON.parse(page.values.get(page.state.cacheKey)).visible, true);
  assert.deepEqual(await runController(setup({user, hint:cached(false)}), false, null), [true]);
});
