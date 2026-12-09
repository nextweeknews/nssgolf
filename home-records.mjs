// The homepage's records rail: for each game, the best 18-hole, 9-hole and global score any current
// member holds, with the players who hold it. NSSR records come from its published personal-best view;
// NSS Golf records are the original server's record roles, best first.

import { groupNssrPersonalBests, loadNssrPersonalBests } from "./nssr-personal-bests.mjs";

export const NSS_RECORD_GROUPS = [
  {
    title: "18-hole",
    roleIds: [
      "1558684885600698388", // Record Holder (18 Holes -32)
      "1466897504334516257",
      "1279498515776540796",
      "1279498415444856864",
      "1279498113886982225",
      "1279497781454569563",
      "1279497671815725137",
      "1279496346960789597",
    ],
  },
  {
    title: "9-hole",
    roleIds: [
      "1279496097328398438", // Record Holder (Random 9 -17)
      "1279495906089111573",
      "1279495694578614455",
      "1279495547727909005",
    ],
  },
  {
    title: "Global",
    roleIds: [
      "1247012004028354620", // Record Holder (74 Point Game)
      "1095534496570425354",
      "1077315124613890139",
      "1279487297246462064",
    ],
  },
];

const CATEGORY_LABELS = { "18-hole": "18-Hole", "9-hole": "9-Hole", Global: "Global" };
const DEFAULT_AVATAR = "/logos/golf-small.png";

// A record role's score from its name: "Record Holder (18 Holes -32)" is -32, "66 Point Game" is 66.
export function scoreFromRoleName(name) {
  const text = String(name || "").replace(/[−–—]/g, "-");
  const inner = text.match(/\(([^)]+)\)/)?.[1] || text;
  const signed = inner.match(/[+-]\s*\d+/);
  if (signed) return Number(signed[0].replace(/\s+/g, ""));
  const points = (inner.match(/\b(\d+)\s*(?:point|pt)/i) || text.match(/\b(\d+)\s*(?:point|pt)/i))?.[1];
  if (points) return Number(points);
  const number = inner.match(/\b\d+\b/)?.[0];
  return number ? Number(number) : null;
}

const sortHolders = holders => [...holders].sort((a, b) =>
  holderName(a).localeCompare(holderName(b), undefined, { sensitivity: "base" }));

function holderName(holder) {
  return String(holder.display_name || holder.username || "Player").trim() || "Player";
}

// The best role in each NSS Golf group that a current member holds.
export function nssRecords(roles, links, members) {
  const rolesById = new Map(roles.map(role => [String(role.role_id), role]));
  const membersById = new Map(members.map(member => [String(member.discord_user_id), member]));
  const holdersByRole = new Map();
  for (const link of links) {
    const member = membersById.get(String(link.discord_user_id));
    if (!member) continue;
    const key = String(link.role_id);
    if (!holdersByRole.has(key)) holdersByRole.set(key, new Map());
    holdersByRole.get(key).set(String(member.discord_user_id), member);
  }
  return NSS_RECORD_GROUPS.map(group => {
    for (const roleId of group.roleIds) {
      const holders = [...(holdersByRole.get(roleId)?.values() || [])];
      const score = scoreFromRoleName(rolesById.get(roleId)?.name);
      if (holders.length && score !== null) return { category: group.title, score, holders: sortHolders(holders) };
    }
    return { category: group.title, score: null, holders: [] };
  });
}

// The best NSSR score in each category that has at least one holder (an unclaimed world record is skipped).
export function nssrRecords(rows) {
  return groupNssrPersonalBests(rows).map(group => {
    const role = group.roles.find(candidate => candidate.members.length);
    return role
      ? { category: group.title, score: role.score, holders: sortHolders(role.members) }
      : { category: group.title, score: null, holders: [] };
  });
}

export async function loadNssRecords(client) {
  const roleIds = NSS_RECORD_GROUPS.flatMap(group => group.roleIds);
  async function readAssignments() {
    const links = [];
    const pageSize = 500;
    for (let start = 0; ; start += pageSize) {
      const { data, error } = await client.from("discord_member_roles").select("role_id,discord_user_id")
        .in("role_id", roleIds).order("role_id").order("discord_user_id").range(start, start + pageSize - 1);
      if (error) throw error;
      links.push(...data);
      if (data.length < pageSize) return links;
    }
  }
  const [rolesRes, links] = await Promise.all([
    client.from("discord_roles").select("role_id,name").in("role_id", roleIds),
    readAssignments(),
  ]);
  if (rolesRes.error) throw rolesRes.error;
  const ids = [...new Set(links.map(link => String(link.discord_user_id)).filter(Boolean))];
  // Short URLs, read side by side: one batch waiting on the last would add a round trip per 75 holders.
  const batches = [];
  for (let start = 0; start < ids.length; start += 75) batches.push(ids.slice(start, start + 75));
  const members = (await Promise.all(batches.map(async batch => {
    const membersRes = await client.from("discord_guild_members")
      .select("discord_user_id,username,display_name,avatar_url,server_avatar_url")
      .in("discord_user_id", batch)
      .eq("is_current_member", true);
    if (membersRes.error) throw membersRes.error;
    return membersRes.data || [];
  }))).flat();
  return nssRecords(rolesRes.data || [], links, members);
}

export async function loadNssrRecords(client) {
  return nssrRecords(await loadNssrPersonalBests(client));
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

export function scoreHtml(category, score) {
  if (score === null || score === undefined) return "—";
  if (category === "Global") return `${score}<span class="home-record-unit">pts</span>`;
  return score > 0 ? `+${score}` : String(score);
}

function scoreText(category, score) {
  if (score === null || score === undefined) return "no record";
  if (category === "Global") return `${score} points`;
  return score > 0 ? `+${score}` : String(score).replace("-", "minus ");
}

function holderHtml(holder) {
  const name = escapeHtml(holderName(holder));
  const id = String(holder.discord_user_id || "");
  const avatars = [holder.server_avatar_url, holder.avatar_url].map(url => String(url || "").trim()).filter(Boolean);
  const [src = DEFAULT_AVATAR, ...fallbacks] = avatars;
  const avatar = `<img class="home-record-avatar" src="${escapeHtml(src)}" data-fallbacks="${escapeHtml([...fallbacks, DEFAULT_AVATAR].join(" "))}" alt="" width="24" height="24" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  const body = `${avatar}<span class="home-record-name">${name}</span>`;
  return /^\d+$/.test(id)
    ? `<li><a class="home-record-holder" href="/player.html?id=${id}">${body}</a></li>`
    : `<li><span class="home-record-holder">${body}</span></li>`;
}

// One game's three records: each a score heading, with its category label beside it, over its holders.
export function recordsHtml(game, records) {
  return records.map(({ category, score, holders }) => {
    const id = `home-record-${game}-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const label = CATEGORY_LABELS[category] || category;
    const list = holders.length
      ? `<ul class="home-record-holders" aria-label="${holders.length === 1 ? "Record holder" : `${holders.length} record holders`}">${holders.map(holderHtml).join("")}</ul>`
      : '<p class="home-record-empty">No current holder.</p>';
    return `<section class="home-record" aria-labelledby="${id}">
      <h4 class="home-record-heading" id="${id}"><span class="home-record-category">${escapeHtml(label)}</span><span class="home-record-score" aria-label="${escapeHtml(scoreText(category, score))}">${scoreHtml(category, score)}</span></h4>
      ${list}
    </section>`;
  }).join("");
}

export function recordsSkeleton() {
  return ["18-Hole", "9-Hole", "Global"].map(label => `<section class="home-record is-loading" aria-hidden="true">
      <p class="home-record-heading"><span class="home-record-category">${label}</span><span class="home-record-score"><span class="home-record-bar"></span></span></p>
      <ul class="home-record-holders"><li><span class="home-record-holder"><span class="home-record-avatar"></span><span class="home-record-name"><span class="home-record-bar"></span></span></span></li></ul>
    </section>`).join("");
}

// Broken avatars step through the member's other pictures, then the site logo.
function attachAvatarFallbacks(container) {
  container.addEventListener("error", event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.classList.contains("home-record-avatar")) return;
    const [next, ...rest] = (image.dataset.fallbacks || "").split(" ").filter(Boolean);
    if (!next) return;
    image.dataset.fallbacks = rest.join(" ");
    image.src = next;
  }, true);
}

// On narrow screens the rail is a tab that starts hidden. Read its records once it shows, or once the
// page has finished loading, so they do not compete with the standings on screen.
export function whenShown(element, start, view = globalThis) {
  if (typeof view.IntersectionObserver !== "function") return start();
  let started = false;
  const observer = new view.IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) run();
  });
  function run() {
    if (started) return;
    started = true;
    observer.disconnect();
    start();
  }
  observer.observe(element);
  const idle = () => view.requestIdleCallback ? view.requestIdleCallback(run, { timeout: 2000 }) : view.setTimeout(run, 0);
  if (view.document?.readyState === "complete") idle();
  else view.addEventListener("load", idle, { once: true });
}

// `client` is the public read client, or a function that resolves to it.
export function showHomeRecords(client, root = document) {
  const readClient = typeof client === "function" ? client : () => client;
  const games = [
    { game: "resort", load: loadNssrRecords },
    { game: "nss", load: loadNssRecords },
  ];
  for (const { game, load } of games) {
    const container = root.querySelector(`[data-home-records="${game}"]`);
    if (!container) continue;
    attachAvatarFallbacks(container);
    const show = async () => {
      container.setAttribute("aria-busy", "true");
      container.innerHTML = recordsSkeleton();
      try {
        container.innerHTML = recordsHtml(game, await load(await readClient()));
      } catch {
        container.innerHTML = '<p class="rail-empty">Records could not be loaded. <button type="button" class="home-record-retry">Try again</button></p>';
        container.querySelector("button").addEventListener("click", show);
      } finally {
        container.removeAttribute("aria-busy");
      }
    };
    whenShown(container, () => void show());
  }
}
