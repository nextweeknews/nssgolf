import { DEFAULT_SEASON_CONFIGURATION, normalizeSeasonConfiguration } from "./season-configuration-core.mjs";

import { SEASON_CONFIGURATION_URL, SEASON_CONFIGURATION_KEY } from "./supabase-public-config.mjs";

const CONFIG_PROMISE_KEY = Symbol.for("nssgolf.seasonConfiguration");
export const SAVED_SEASON_CONFIGURATION_KEY = "nssgolf.seasonConfiguration.v1";
const SEASON_CACHE_GENERATION_KEY = "nssgolf.seasonConfiguration.generation";
// A saved copy this recent is used without waiting for the network; an older one only as a fallback.
export const SAVED_SEASON_CONFIGURATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function browserStorage(){
  try{
    return globalThis.localStorage || null;
  }catch{
    return null;
  }
}

// Each invalidation switches the storage slot, including for other tabs with requests in flight.
function activeSeasonCacheKey(storage){
  try{
    const generation = storage?.getItem(SEASON_CACHE_GENERATION_KEY);
    return generation ? `${SAVED_SEASON_CONFIGURATION_KEY}.${generation}` : SAVED_SEASON_CONFIGURATION_KEY;
  }catch{
    return null;
  }
}

// Returns the copy saved for this data source, or null. Storage may be missing, blocked or hold anything.
export function readSavedSeasonConfiguration(storage, source, now = Date.now()){
  try{
    const entry = JSON.parse(storage?.getItem(activeSeasonCacheKey(storage)) || "null");
    if(!entry || entry.source !== source || !entry.configuration || typeof entry.configuration !== "object") return null;
    const age = now - Number(entry.savedAt);
    return {
      configuration:normalizeSeasonConfiguration(entry.configuration),
      fresh:age >= 0 && age < SAVED_SEASON_CONFIGURATION_MAX_AGE_MS,
    };
  }catch{
    return null;
  }
}

export function saveSeasonConfiguration(storage, source, configuration, now = Date.now(), cacheKey = activeSeasonCacheKey(storage)){
  try{
    if(!cacheKey || cacheKey !== activeSeasonCacheKey(storage)) return;
    storage?.setItem(cacheKey, JSON.stringify({
      source,
      savedAt:now,
      configuration:normalizeSeasonConfiguration(configuration),
    }));
  }catch{
    // A full or blocked store only means the next page waits for the network again.
  }
}

// After an admin changes the seasons, drop the saved copy so their next page reads the new values.
export function forgetSavedSeasonConfiguration(storage = browserStorage()){
  try{
    const previousKey = activeSeasonCacheKey(storage);
    storage?.removeItem(previousKey);
    storage?.setItem(SEASON_CACHE_GENERATION_KEY, crypto.getRandomValues(new Uint32Array(4)).join("-"));
  }catch{
    // Nothing to forget.
  }
}

const SEASON_COLUMNS = "ranked_league_season,nssr_ranked_league_season,shotgun_pro_league_season,shotgun_pro_league_stage,super_league_season";
const SEASON_COLUMNS_BEFORE_NSSR = "ranked_league_season,shotgun_pro_league_season,shotgun_pro_league_stage,super_league_season";

async function fetchSeasonConfiguration(){
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 2500);
  const request = (columns) => fetch(
    `${SEASON_CONFIGURATION_URL}/rest/v1/season_configuration?id=eq.current&select=${columns}`,
    {
      headers:{ apikey:SEASON_CONFIGURATION_KEY },
      cache:"no-store",
      signal:controller.signal,
    },
  );
  try{
    let response = await request(SEASON_COLUMNS);
    // A database without the NSSR season yet (a local preview reading production
    // before its release) refuses the column: read the other seasons alone.
    if(response.status === 400) response = await request(SEASON_COLUMNS_BEFORE_NSSR);
    if(!response.ok) throw new Error(`Season configuration request failed (${response.status}).`);
    const [row] = await response.json();
    return normalizeSeasonConfiguration(row);
  }finally{
    globalThis.clearTimeout(timeout);
  }
}

async function resolveSeasonConfiguration(){
  const storage = browserStorage();
  const cacheKey = activeSeasonCacheKey(storage);
  const saved = readSavedSeasonConfiguration(storage, SEASON_CONFIGURATION_URL);
  const latest = fetchSeasonConfiguration().then((configuration) => {
    saveSeasonConfiguration(storage, SEASON_CONFIGURATION_URL, configuration, Date.now(), cacheKey);
    return configuration;
  });

  if(saved?.fresh){
    // Use the saved seasons now; the request above only updates them for the next page.
    latest.catch(() => {});
    return saved.configuration;
  }

  try{
    return await latest;
  }catch(error){
    console.warn("Unable to load season configuration; using the last saved or bundled values.", error);
    return saved?.configuration || DEFAULT_SEASON_CONFIGURATION;
  }
}

// One shared load per page, however many module copies ask for it. Importing this module never waits.
export function loadSeasonConfiguration(){
  return (globalThis[CONFIG_PROMISE_KEY] ||= resolveSeasonConfiguration());
}
