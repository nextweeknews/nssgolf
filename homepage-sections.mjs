// The sections the homepage can show, in the order an admin arranges them on the admin dashboard's
// Homepage section (public.homepage_configuration.sections). The Ranked League and Shotgun Pro League are
// always shown; the Super League and each tournament can be placed anywhere or left out. A tournament
// is shown with its latest published edition.

export const HOMEPAGE_SECTIONS = Object.freeze([
  { key:"ranked", label:"Ranked League", kind:"league", required:true, color:"var(--c-ranked,#38b6ff)" },
  { key:"proleague", label:"Shotgun Pro League", kind:"league", required:true, color:"var(--c-pro,#229a4c)" },
  { key:"superleague", label:"Super League", kind:"league", color:"var(--c-super,#a98bf0)" },
  { key:"worldopen", label:"World Open", kind:"tournament", color:"var(--c-worldopen,#62ca9f)", publicPath:"/worldopen/index.html" },
  { key:"lightningcup", label:"Lightning Cup", kind:"tournament", color:"var(--c-lightning,#e2d76d)", publicPath:"/lightningcup/index.html" },
  { key:"noptational", label:"The Noptational", kind:"tournament", color:"var(--c-noptational,#9b9fe8)", publicPath:"/noptational.html" },
  { key:"championship", label:"World Championship", kind:"tournament", color:"var(--c-championship,#9cdb84)", publicPath:"/championship.html" },
  { key:"masters", label:"World Golf Masters", kind:"tournament", color:"var(--c-masters,#e5bd6c)", publicPath:"/masters.html" },
  { key:"worldcup", label:"World Cup", kind:"tournament", color:"var(--c-worldcup,#5cabd8)", publicPath:"/worldcup.html",
    logo:{ src:"/logos/world-cup-2026.svg", width:1342, height:654 } },
]);

// The homepage until an admin changes it.
export const DEFAULT_HOMEPAGE_SECTIONS = Object.freeze(["ranked", "proleague", "superleague"]);

const BY_KEY = new Map(HOMEPAGE_SECTIONS.map(section => [section.key, section]));

export const homepageSection = key => BY_KEY.get(key) || null;

// A saved list as the homepage shows it: known sections once each, with both required leagues
// (added at the top, in their usual order, if a list somehow lacks them).
export function normalizeHomepageSections(value) {
  const seen = new Set();
  const sections = (Array.isArray(value) ? value : []).map(String).filter(key => {
    if (!BY_KEY.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!sections.length) return [...DEFAULT_HOMEPAGE_SECTIONS];
  const missing = HOMEPAGE_SECTIONS.filter(section => section.required && !seen.has(section.key)).map(section => section.key);
  return [...missing, ...sections];
}

// The sections not shown, in their catalogue order.
export const inactiveHomepageSections = active => HOMEPAGE_SECTIONS.map(section => section.key).filter(key => !active.includes(key));

// Moves a section to a place in the active list (index), or out of it (index null). A required
// league cannot leave the active list.
export function moveHomepageSection(active, key, index) {
  const section = BY_KEY.get(key);
  if (!section) return active;
  const without = active.filter(item => item !== key);
  if (index === null || index === undefined) return section.required ? active : without;
  const at = Math.max(0, Math.min(without.length, index - (active.indexOf(key) > -1 && active.indexOf(key) < index ? 1 : 0)));
  return [...without.slice(0, at), key, ...without.slice(at)];
}

export const sameHomepageSections = (a, b) => a.length === b.length && a.every((key, index) => key === b[index]);
