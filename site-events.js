import { rankedSeasonInfo } from "/home-leagues-data.mjs?v=7524437d6757";

import { RESORT_SEASON } from "/ranked/data.mjs?v=b1a07f7415ea";

// The sidebar's Discord invitations, one for each game's community, in its league colours.
const COMMUNITIES = [
  ["resort", "https://discord.gg/nssrgolf", "Switch Sports Resort Golf"],
  ["nss", "https://discord.gg/nssgolf", "Original Switch Sports Golf"],
];
// The signed-in player's current servers, keyed by community, with when they joined (null if unknown).
// The top bar reports them; until then, and when signed out, every community shows its invitation.
let memberships = {};

export function setCommunityMemberships(value) {
  memberships = value && typeof value === "object" ? value : {};
  renderCommunities();
}

export function communityLabel(name, joinedAt, member) {
  if (!member) return { text: `Join the ${name} Community`, label: `Join the ${name} Community (opens Discord in a new tab)` };
  const date = joinedAt ? new Date(joinedAt) : null;
  const text = date && !Number.isNaN(date.getTime())
    ? `Joined ${date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}`
    : "Joined";
  return { text, label: `${text}, ${name} Community (opens Discord in a new tab)` };
}

// A member's button keeps linking to the server, saying when they joined instead of inviting them.
function renderCommunities() {
  const sidebar = document.getElementById("siteEventsSidebar");
  if (!sidebar) return;
  for (const [game, , name] of COMMUNITIES) {
    const link = sidebar.querySelector(`.events-discord.is-${game}`);
    if (!link) continue;
    const member = Object.prototype.hasOwnProperty.call(memberships, game);
    const { text, label } = communityLabel(name, memberships[game], member);
    link.querySelector(".events-discord-copy").textContent = text;
    link.setAttribute("aria-label", label);
    link.classList.toggle("is-member", member);
    if (member) link.title = `${name} Community`;
    else link.removeAttribute("title");
  }
}

export function mountEventsSidebar({ proSeason, proStage, rankedSeason, resortSeason = RESORT_SEASON, superSeason }) {
  const topbar = document.querySelector(".topbar");
  if (!topbar || document.getElementById("siteEventsSidebar")) return;
  const sidebar = document.createElement("aside");
  sidebar.id = "siteEventsSidebar";
  sidebar.className = "site-events-sidebar";
  sidebar.setAttribute("aria-label", "Events and tournaments");
  sidebar.innerHTML = `
    <nav aria-label="Events">
      <a class="events-home" href="/index.html"><svg class="lucide lucide-house" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>Home</a>
      <h2>Leagues</h2>
      <div class="events-leagues"></div>
      <div class="events-calendar-heading"><h2>Events</h2><label><span class="events-sr-only">Event year</span><select id="eventsSidebarYear"><option>2026</option><option>2025</option><option>2024</option></select></label></div>
      <div class="events-tournaments"></div>
      <h2 class="events-explore-heading">Explore</h2>
      <a class="events-utility" href="/gpi.html">Golf Power Index <span aria-hidden="true">↗</span></a>
      <a class="events-utility" href="/records.html">Records <span aria-hidden="true">↗</span></a>
    </nav>
    <div class="events-community">${COMMUNITIES.map(([game, href]) => `<a class="events-discord is-${game}" href="${href}" target="_blank" rel="noopener noreferrer"><span class="events-discord-icon" aria-hidden="true"></span><span class="events-discord-copy"></span></a>`).join("")}</div>`;
  const ranked = rankedSeasonInfo(rankedSeason);
  const superNumber = Number(String(superSeason).match(/\d+/)?.[0]);
  // Pro League seasons before 6 had no stages.
  const proStaged = Number(proSeason) >= 6 && proStage;
  const leagueRows = [
    ["NSSR Golf Ranked", `S${resortSeason}`, "/ranked/resort/", "#ff6c53", `Season ${resortSeason}`],
    ["NSS Golf Ranked", `S${ranked.season}`, "/ranked/", "#16bac9", `Season ${ranked.season}`],
    ["Shotgun Pro League", `S${proSeason}${proStaged ? `S${proStage}` : ""}`, "/proleague/index.html", "#5eb96f", `Season ${proSeason}${proStaged ? `, Stage ${proStage}` : ""}`],
    ["Super League", `S${superNumber}`, `/superleague/index.html?season=${superNumber}&page=season`, "#b48cf2", `Season ${superNumber}`],
  ];
  // Leagues and events share one row shape: a short coloured label (season or month), then the name.
  function linkRow([name, label, href, color, description], event = false) {
    const link = document.createElement("a");
    link.className = event ? "events-tournament" : "events-league";
    link.href = href;
    link.style.setProperty("--event-color", color);
    const marker = document.createElement("span");
    marker.className = "events-label";
    marker.textContent = label;
    const text = document.createElement("span");
    text.className = "events-link-copy";
    text.textContent = name;
    if (description) {
      marker.setAttribute("aria-hidden", "true");
      link.setAttribute("aria-label", `${name}, ${description}`);
      link.title = `${name} · ${description}`;
    }
    if (href.startsWith("https://")) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
    const current = new URL(href, location.origin);
    const canonicalPath = path => path.replace(/\/index\.html$/, "").replace(/\/+$/, "");
    const pageQuery = new URLSearchParams(location.search);
    const samePeriod = ["season", "year"].every(key => !current.searchParams.has(key) || current.searchParams.get(key) === (pageQuery.get(key) || (key === "year" ? "2026" : String(superNumber))));
    if (current.origin === location.origin && canonicalPath(current.pathname) === canonicalPath(location.pathname) && samePeriod) link.setAttribute("aria-current", "page");
    link.append(marker, text);
    return link;
  }
  sidebar.querySelector(".events-leagues").append(...leagueRows.map(row => linkRow(row)));
  const tournaments = [
    ["World Open", "JAN", "/worldopen/index.html", "#62ca9f"],
    ["Super League S6", "APR", "/superleague/index.html?season=6&page=season", "#bca1f1"],
    ["Lightning Cup", "MAY", "/lightningcup/index.html", "#e2d76d"],
    ["The Noptational", "JUN", "/noptational.html", "#9b9fe8"],
    ["World Championship", "JUL", "/championship.html", "#9cdb84"],
    ["World Golf Masters", "AUG", "/masters.html", "#e5bd6c"],
    ["Super League S7", "SEP", "/superleague/index.html?season=7&page=season", "#bca1f1"],
    ["World Cup", "NOV", "/worldcup.html?year=2026", "#79a7f2"],
  ];
  const yearSelect = sidebar.querySelector("select");
  const requestedYear = new URLSearchParams(location.search).get("year");
  if (["2024", "2025"].includes(requestedYear)) yearSelect.value = requestedYear;
  function renderEvents() {
    const rows = yearSelect.value === "2026" ? tournaments : [["World Cup", "NOV", `/worldcup.html?year=${yearSelect.value}`, "#79a7f2"]];
    sidebar.querySelector(".events-tournaments").replaceChildren(...rows.map(row => linkRow(row, true)));
  }
  yearSelect.addEventListener("change", renderEvents);
  renderEvents();
  if (location.pathname === "/" || location.pathname === "/index.html") sidebar.querySelector(".events-home").setAttribute("aria-current", "page");
  document.body.prepend(sidebar);
  renderCommunities();
  const updateTopbarHeight = () => sidebar.style.setProperty("--site-topbar-height", `${topbar.getBoundingClientRect().height}px`);
  updateTopbarHeight();
  new ResizeObserver(updateTopbarHeight).observe(topbar);
}
