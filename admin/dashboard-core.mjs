export const RESULT_EVENTS = Object.freeze([
  {
    key:"proleague",
    label:"Shotgun Pro League",
    color:"#7dd3fc",
    publicPath:"/proleague/index.html",
  },
  {
    key:"superleague",
    label:"Super League",
    color:"#d176ff",
    publicPath:"/superleague/index.html",
  },
  {
    key:"worldopen",
    label:"World Open",
    color:"#5dff9c",
    publicPath:"/worldopen/index.html",
  },
  {
    key:"lightningcup",
    label:"Lightning Cup",
    color:"#f6ff6a",
    publicPath:"/lightningcup/index.html",
  },
  {
    key:"noptational",
    label:"The Noptational",
    color:"#818cf8",
    publicPath:"/noptational.html",
  },
  {
    key:"championship",
    label:"World Championship",
    color:"#bef264",
    publicPath:"/championship.html",
  },
  {
    key:"masters",
    label:"World Golf Masters",
    color:"#facc15",
    publicPath:"/masters.html",
  },
  {
    key:"worldcup",
    label:"World Cup",
    color:"#60a5fa",
    publicPath:"/worldcup.html",
  },
]);

export const ADMIN_SECTIONS = Object.freeze([
  { key:"event-signups", label:"Event Signups", path:"/event-signups.html" },
  { key:"build-list", label:"Build list", path:"/build.html" },
  { key:"championship-points", label:"Championship Points", path:"/championship.html" },
  { key:"custom-player-urls", label:"Custom Player URLs", path:"/admin-settings.html" },
  { key:"action-logs", label:"Action Logs", path:"/admin/action-logs.html" },
]);

// Sections that moved onto the dashboard: their old links open it at the section.
const DASHBOARD_SECTIONS = Object.freeze({ homepage:"homepage" });

const RESULT_EVENT_KEYS = new Set(RESULT_EVENTS.map((event) => event.key));
const ADMIN_SECTION_KEYS = new Set(ADMIN_SECTIONS.map((section) => section.key));

function copyIfPresent(source, target, keys){
  keys.forEach((key) => {
    const value = source.get(key)?.trim();
    if(value) target.set(key, value);
  });
}

export function adminUrl(section, params = {}){
  const search = new URLSearchParams({ section });
  Object.entries(params).forEach(([key, value]) => {
    if(value !== "" && value !== null && value !== undefined) search.set(key, String(value));
  });
  return `/admin/?${search}`;
}

// The editor is addressed by edition and stage keys of the results database.
// Links made before it replaced the sheet editor (the public pages' edit links
// and old bookmarks) carry season, stage, view and year instead.
export function resultsEditorSelection(eventKey, params = new URLSearchParams()){
  const read = (key) => params.get(key)?.trim() || "";
  let edition = read("edition");
  let stage = read("stage");
  const view = read("view");
  if(!edition) edition = read(eventKey === "worldcup" ? "year" : "season");
  if(eventKey === "proleague") edition = edition.replace(/^(\d{4})-all-stars$/, "all-stars-$1");
  if(eventKey === "proleague" && /^\d+$/.test(stage)) stage = `stage-${stage}`;
  if(!stage && eventKey === "superleague"){
    stage = { season:"regular", qualifiers:"qualifier-winners", promotions:"promotions" }[view] || "";
  }
  if(!stage && eventKey === "masters" && ["bracket", "qualifiers"].includes(view)) stage = view;
  if(!stage && eventKey === "worldcup") stage = { "group-stage":"groups", "bracket-stage":"finals" }[view] || "";
  const clean = (value) => (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) ? value : "");
  return { edition:clean(edition.toLowerCase()), stage:clean(stage.toLowerCase()) };
}

export function tournamentPublicUrl(eventKey, params = new URLSearchParams()){
  const event = RESULT_EVENTS.find((candidate) => candidate.key === eventKey);
  if(!event) return "";

  const { edition, stage } = resultsEditorSelection(eventKey, params);
  const publicParams = new URLSearchParams();
  if(eventKey === "masters"){
    if(["bracket", "qualifiers"].includes(stage)) publicParams.set("view", stage);
  }else if(eventKey === "proleague"){
    if(/^all-stars-\d{4}$/.test(edition)) publicParams.set("season", edition.replace(/^all-stars-(\d{4})$/, "$1-all-stars"));
    else if(/^\d+$/.test(edition)){
      publicParams.set("season", edition);
      const stageNumber = /^stage-(\d+)$/.exec(stage)?.[1];
      if(stageNumber || stage === "championship") publicParams.set("stage", stageNumber || stage);
    }
  }else if(eventKey === "superleague"){
    if(edition) publicParams.set("season", edition);
    const page = stage === "promotions" ? "promotions" : stage.startsWith("qualifier-") ? "qualifiers" : "season";
    if(stage || edition) publicParams.set("page", page);
  }else if(eventKey === "lightningcup"){
    publicParams.set("view", "results");
  }else if(eventKey === "worldcup"){
    if(edition) publicParams.set("year", edition);
    if(stage === "groups") publicParams.set("tab", "group");
    if(stage === "finals") publicParams.set("tab", "bracket");
  }
  return `${event.publicPath}${publicParams.size ? `?${publicParams}` : ""}`;
}

export function parseAdminRoute(search = ""){
  const params = new URLSearchParams(search);
  const requestedSection = params.get("section")?.trim() || "";
  const section = requestedSection === "results-editor" || ADMIN_SECTION_KEYS.has(requestedSection)
    ? requestedSection
    : "home";

  if(section === "home"){
    const anchor = DASHBOARD_SECTIONS[requestedSection];
    return {
      section,
      eventKey:"",
      groupLabel:"Admin",
      label:"Dashboard",
      // Season Configuration and the homepage layout sit at the top of the dashboard;
      // inside the frame they rely on the dashboard's admin check, as the other
      // embedded tools do.
      frameUrl:`/admin/landing.html?embed=1&v=20261209-dashboard-layout${anchor ? `#${anchor}` : ""}`,
      canonicalUrl:"/admin/",
    };
  }

  if(section === "results-editor"){
    const requestedEvent = params.get("eventKey")?.trim() || "";
    const eventKey = RESULT_EVENT_KEYS.has(requestedEvent) ? requestedEvent : RESULT_EVENTS[0].key;
    const event = RESULT_EVENTS.find((candidate) => candidate.key === eventKey);
    const selection = resultsEditorSelection(eventKey, params);
    const frameParams = new URLSearchParams({ competition:eventKey });
    if(selection.edition) frameParams.set("edition", selection.edition);
    if(selection.stage) frameParams.set("stage", selection.stage);
    frameParams.set("embed", "1");
    frameParams.set("v", "20261208-championship");
    return {
      section,
      eventKey,
      groupLabel:"Results Editor",
      label:event.label,
      frameUrl:`/admin/results-database.html?${frameParams}`,
      canonicalUrl:adminUrl(section, { eventKey, ...selection }),
      publicUrl:tournamentPublicUrl(eventKey, params),
    };
  }

  const config = ADMIN_SECTIONS.find((candidate) => candidate.key === section);
  const frameParams = new URLSearchParams();
  if(section === "event-signups") copyIfPresent(params, frameParams, ["event"]);
  if(section === "championship-points") frameParams.set("view", "settings");
  frameParams.set("embed", "1");
  frameParams.set("v", "20260818-season-configuration");
  return {
    section,
    eventKey:"",
    groupLabel:"Admin",
    label:config.label,
    frameUrl:`${config.path}?${frameParams}`,
    canonicalUrl:adminUrl(section, section === "event-signups" && params.get("event") ? { event:params.get("event") } : {}),
  };
}

export function routeFromEmbeddedPage(pathname, search = ""){
  const params = new URLSearchParams(search);
  if(pathname === "/admin/landing.html" || pathname === "/admin/homepage.html") return "/admin/";
  if(pathname === "/admin/results-database.html"){
    const eventKey = params.get("competition")?.trim() || "";
    if(!RESULT_EVENT_KEYS.has(eventKey)) return adminUrl("results-editor");
    return adminUrl("results-editor", { eventKey, ...resultsEditorSelection(eventKey, params) });
  }
  // The sheet editor's address: old bookmarks open the same event in the results editor.
  if(pathname === "/admin/tournament-results.html"){
    const eventKey = params.get("eventKey")?.trim() || "";
    if(!RESULT_EVENT_KEYS.has(eventKey)) return adminUrl("results-editor");
    return adminUrl("results-editor", { eventKey, ...resultsEditorSelection(eventKey, params) });
  }
  if(pathname === "/event-signups.html"){
    return adminUrl("event-signups", params.get("event") ? { event:params.get("event") } : {});
  }
  const section = ADMIN_SECTIONS.find((candidate) => candidate.path === pathname)?.key;
  return section ? adminUrl(section) : "";
}
