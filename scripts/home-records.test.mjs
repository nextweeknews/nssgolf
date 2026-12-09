import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { NSS_RECORD_GROUPS, loadNssRecords, nssRecords, nssrRecords, recordsHtml, recordsSkeleton, scoreFromRoleName, whenShown } from "../home-records.mjs";

test("record scores are read from Discord role names", () => {
  assert.equal(scoreFromRoleName("Record Holder (18 Holes -32)"), -32);
  assert.equal(scoreFromRoleName("🏌️ −31"), -31);
  assert.equal(scoreFromRoleName("Record Holder (Random 9 -17)"), -17);
  assert.equal(scoreFromRoleName("Record Holder (74 Point Game)"), 74);
  assert.equal(scoreFromRoleName("Stuff of Legends (70+ Game)"), 70);
  assert.equal(scoreFromRoleName("66 Point Game"), 66);
  assert.equal(scoreFromRoleName(""), null);
});

test("each NSS Golf record is the best role a current member holds, holders sorted by name", () => {
  const [best18, next18] = NSS_RECORD_GROUPS[0].roleIds;
  const [best9] = NSS_RECORD_GROUPS[1].roleIds;
  const roles = [
    { role_id: best18, name: "Record Holder (18 Holes -32)" },
    { role_id: next18, name: "-31" },
    { role_id: best9, name: "Record Holder (Random 9 -17)" },
  ];
  const links = [
    { role_id: best18, discord_user_id: "9" }, // departed member
    { role_id: next18, discord_user_id: "2" },
    { role_id: next18, discord_user_id: "1" },
    { role_id: next18, discord_user_id: "1" },
    { role_id: best9, discord_user_id: "3" },
  ];
  const members = [
    { discord_user_id: "1", display_name: "zed" },
    { discord_user_id: "2", display_name: "Amy" },
    { discord_user_id: "3", username: "nine" },
  ];
  const [eighteen, nine, global] = nssRecords(roles, links, members);
  assert.deepEqual({ ...eighteen, holders: eighteen.holders.map(holder => holder.discord_user_id) }, { category: "18-hole", score: -31, holders: ["2", "1"] });
  assert.equal(nine.score, -17);
  assert.deepEqual(global, { category: "Global", score: null, holders: [] });
});

test("NSS Golf records read roles, assignments and only current members from the public client", async () => {
  const calls = [];
  const table = name => {
    const query = { filters: [] };
    const chain = {
      select(fields) { query.fields = fields; return chain; },
      in(column, values) { query.filters.push(["in", column, values.length]); return chain; },
      order() { return chain; },
      range() { return chain; },
      eq(column, value) { query.filters.push(["eq", column, value]); return chain; },
      then(resolve) {
        calls.push([name, query]);
        const data = {
          discord_roles: [{ role_id: NSS_RECORD_GROUPS[2].roleIds[0], name: "Record Holder (74 Point Game)" }],
          discord_member_roles: [{ role_id: NSS_RECORD_GROUPS[2].roleIds[0], discord_user_id: "5" }],
          discord_guild_members: [{ discord_user_id: "5", display_name: "Pts" }],
        }[name];
        resolve({ data, error: null });
      },
    };
    return chain;
  };
  const records = await loadNssRecords({ from: table });
  assert.equal(records[2].score, 74);
  assert.deepEqual(calls.find(([name]) => name === "discord_guild_members")[1].filters, [["in", "discord_user_id", 1], ["eq", "is_current_member", true]]);
});

test("NSS records page assignments and keep member lookups short", async () => {
  const best = NSS_RECORD_GROUPS[0].roleIds[0];
  const assignments = Array.from({ length: 1001 }, (_, id) => ({ role_id: best, discord_user_id: String(id) }));
  const offsets = [], sizes = [];
  const client = { from(table) {
    let rows = [];
    const query = {
      select() { return query; }, order() { return query; }, eq() { return query; },
      in(column, ids) {
        if (table === "discord_roles") rows = [{ role_id: best, name: "-32" }];
        if (table === "discord_guild_members") {
          sizes.push(ids.length);
          rows = ids.map(discord_user_id => ({ discord_user_id, username: discord_user_id }));
        }
        return query;
      },
      range(start, end) { offsets.push(start); rows = assignments.slice(start, end + 1); return query; },
      then(ok) { return Promise.resolve({ data: rows, error: null }).then(ok); },
    };
    return query;
  }};
  const [record] = await loadNssRecords(client);
  assert.deepEqual(offsets, [0, 500, 1000]);
  assert.ok(Math.max(...sizes) <= 75);
  assert.equal(record.holders.length, 1001);
});

test("each NSSR record skips an unclaimed role for the best score a member holds", () => {
  const row = (role_id, category, score, discord_user_id, display_name) => ({ role_id, category, score, name: String(score), discord_user_id, display_name });
  const records = nssrRecords([
    row("a", "18-hole", -30, "2", "Tago"),
    row("b", "18-hole", -31, "1", "Cibby"),
    row("c", "Global", 74, null, null),
    row("d", "Global", 70, "4", "Sedin"),
    row("d", "Global", 70, "3", "Hunter"),
  ]);
  assert.deepEqual(records.map(({ category, score, holders }) => [category, score, holders.map(holder => holder.display_name)]), [
    ["18-hole", -31, ["Cibby"]],
    ["9-hole", null, []],
    ["Global", 70, ["Hunter", "Sedin"]],
  ]);
});

test("records render a centred score heading over linked, escaped holders with avatar fallbacks", () => {
  const html = recordsHtml("resort", [
    { category: "18-hole", score: -31, holders: [{ discord_user_id: "11", display_name: "A <b>", server_avatar_url: "https://cdn/s.png", avatar_url: "https://cdn/a.png" }] },
    { category: "9-hole", score: null, holders: [] },
    { category: "Global", score: 70, holders: [{ discord_user_id: "x", username: "nolink" }, { discord_user_id: "12" }] },
  ]);
  assert.match(html, /<h4 class="home-record-heading" id="home-record-resort-18-hole"><span class="home-record-category">18-Hole<\/span><span class="home-record-score" aria-label="minus 31">-31<\/span><\/h4>/);
  assert.match(html, /<a class="home-record-holder" href="\/player\.html\?id=11"><img class="home-record-avatar" src="https:\/\/cdn\/s\.png" data-fallbacks="https:\/\/cdn\/a\.png \/logos\/golf-small\.png"[^>]*><span class="home-record-name">A &lt;b&gt;<\/span><\/a>/);
  assert.match(html, /No current holder\./);
  assert.match(html, /70<span class="home-record-unit">pts<\/span>/);
  assert.match(html, /aria-label="70 points"/);
  assert.match(html, /aria-label="2 record holders"/);
  assert.match(html, /<span class="home-record-holder"><img class="home-record-avatar" src="\/logos\/golf-small\.png"[^>]*><span class="home-record-name">nolink<\/span><\/span>/);
  assert.match(html, /<span class="home-record-name">Player<\/span>/);
  assert.equal((recordsSkeleton().match(/home-record is-loading/g) || []).length, 3);
});

test("the homepage rail shows NSSR records above NSS Golf records and no longer loads GPI", async () => {
  const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const resort = page.indexOf('data-home-records="resort"');
  const nss = page.indexOf('data-home-records="nss"');
  assert.ok(resort > 0 && nss > resort);
  assert.match(page, /import \{ showHomeRecords \} from "\/home-records\.mjs\?v=[0-9a-f]{12}"/);
  assert.doesNotMatch(page, /homeGpiList|internal_ranked_gpi_runs|records-summary-table/);
});

test("NSS record holders are read in parallel batches, not one batch after another", async () => {
  const best = NSS_RECORD_GROUPS[0].roleIds[0];
  const assignments = Array.from({ length: 200 }, (_, id) => ({ role_id: best, discord_user_id: String(id) }));
  let pending = 0, peak = 0;
  const client = { from(table) {
    let rows = [];
    let batch = false;
    const query = {
      select() { return query; }, order() { return query; }, eq() { return query; },
      in(column, ids) {
        if (table === "discord_roles") rows = [{ role_id: best, name: "-32" }];
        if (table === "discord_guild_members") { batch = true; rows = ids.map(discord_user_id => ({ discord_user_id })); }
        return query;
      },
      range(start, end) { rows = assignments.slice(start, end + 1); return query; },
      then(ok, fail) {
        if (!batch) return Promise.resolve({ data: rows, error: null }).then(ok, fail);
        peak = Math.max(peak, ++pending);
        return new Promise(resolve => setTimeout(resolve, 5)).then(() => { pending--; return { data: rows, error: null }; }).then(ok, fail);
      },
    };
    return query;
  }};
  const [record] = await loadNssRecords(client);
  assert.equal(record.holders.length, 200);
  assert.equal(peak, 3);
});

test("the records rail waits until it is shown, or the page has loaded, before it reads", () => {
  const observed = [];
  let callback, idle, onLoad;
  const view = {
    document: { readyState: "interactive" },
    IntersectionObserver: class { constructor(run) { callback = run; } observe(element) { observed.push(element); } disconnect() { observed.length = 0; } },
    addEventListener(type, run) { assert.equal(type, "load"); onLoad = run; },
    requestIdleCallback(run) { idle = run; },
  };
  let starts = 0;
  whenShown("rail", () => starts++, view);
  assert.deepEqual(observed, ["rail"]);
  callback([{ isIntersecting: false }]);
  assert.equal(starts, 0);
  callback([{ isIntersecting: true }]);
  assert.equal(starts, 1);
  onLoad();
  idle();
  assert.equal(starts, 1, "a rail already shown is not read again");

  let hiddenStarts = 0;
  whenShown("hidden rail", () => hiddenStarts++, view);
  onLoad();
  assert.equal(hiddenStarts, 0);
  idle();
  assert.equal(hiddenStarts, 1);

  let immediate = 0;
  whenShown("rail", () => immediate++, {});
  assert.equal(immediate, 1, "without IntersectionObserver the records load at once");
});
