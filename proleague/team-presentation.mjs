// Pro League team colours and logos come from the results database: one
// choice per exact team name, shared by every season and stage with that
// name. The published results carry them on each team row (color_bg,
// color_fg, logo_path). A logo is either a file the site has always served
// (/proleague/logos/...) or a PNG an admin uploaded to the public team-logos
// bucket.
import { SUPABASE_URL } from "../supabase-public-config.mjs";

const TEAM_LOGO_BUCKET = "team-logos";

// The URL of a team's logo, or "" when it has none.
export function teamLogoUrl(logoPath){
  const path = String(logoPath || "").trim();
  if(!path) return "";
  if(path.startsWith("/")) return path;
  return `${SUPABASE_URL}/storage/v1/object/public/${TEAM_LOGO_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

// A team row's colours, or null when it has none.
export function teamStyleOf(team){
  const bg = team?.color_bg ?? team?.colorBg;
  const fg = team?.color_fg ?? team?.colorFg;
  return bg && fg ? { bg, fg } : null;
}

// Teams by name, filled by readProLeagueRange from each published season it
// reads, for the pages that look a team up by the name in their tables. Every
// page imports this module without a version query, as published-results.mjs
// does, so they share one registry. Pages may show a name in capitals, so the
// lookup ignores case.
const teamsByName = new Map();
const nameKey = (name) => String(name || "").trim().toUpperCase();

export function registerProLeagueTeams(teams){
  (teams ?? []).forEach((team) => {
    const key = nameKey(team?.name);
    if(key) teamsByName.set(key, team);
  });
}

// A team's colours by name, or null.
export function getProLeagueTeamStyle(name){
  return teamStyleOf(teamsByName.get(nameKey(name)));
}

// A team's logo URL by name, or "".
export function proLeagueTeamLogoSrc(name){
  return teamLogoUrl(teamsByName.get(nameKey(name))?.logo_path);
}
