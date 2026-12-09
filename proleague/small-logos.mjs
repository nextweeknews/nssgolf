// The site's own Pro League team logos (/proleague/logos/<team>.png) also
// have a 96 px copy in /proleague/logos/small/, built by
// scripts/build-small-logos.mjs, for places that draw a logo at icon size
// (up to 48 px). Pages that show logos large keep the originals. An uploaded
// logo, or a site logo without a small copy, keeps its own URL.
export const SMALL_TEAM_LOGOS = new Set([
  "animals", "asterism", "breakers", "burgers", "carrots", "daggers",
  "delirium", "double-eagles", "flag-smokers", "infernix", "mcstrokers",
  "phantom-troupe", "reverie", "snipers", "spocco-cows", "terrific-tigers",
  "treemeisters",
]);

// The icon-size URL for a team logo URL, such as proLeagueTeamLogoSrc gives.
export function smallTeamLogoSrc(src){
  const url = String(src || "");
  const name = url.match(/^\/proleague\/logos\/([a-z0-9-]+)\.png$/)?.[1];
  return name && SMALL_TEAM_LOGOS.has(name) ? `/proleague/logos/small/${name}.png` : url;
}
