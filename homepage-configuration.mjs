// The homepage's section order, whether its Super League section shows the playoffs, and which World Cup
// stage its World Cup section shows (public.homepage_configuration), read once per page from the same Supabase project as the results it
// shows. The last values read are kept in this browser so the homepage can be arranged before the
// network answers (see the inline script in index.html, which reads the same key).
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./supabase-public-config.mjs";
import { DEFAULT_HOMEPAGE_SECTIONS, normalizeHomepageSections } from "./homepage-sections.mjs";

export const SAVED_HOMEPAGE_SECTIONS_KEY = "nssgolf.homepageSections.v1";

function storage(){
  try{
    return globalThis.localStorage || null;
  }catch{
    return null;
  }
}

function readSavedEntry(store){
  try{
    return JSON.parse(store?.getItem(SAVED_HOMEPAGE_SECTIONS_KEY) || "null");
  }catch{
    return null;
  }
}

export function readSavedHomepageSections(store = storage()){
  const entry = readSavedEntry(store);
  return Array.isArray(entry?.sections) ? normalizeHomepageSections(entry.sections) : null;
}

// The playoffs show unless a save hid them.
function playoffsVisible(value){
  return value !== false;
}

// The World Cup section shows the group tables unless a save chose the bracket.
export function worldCupStage(value){
  return value === "bracket" ? "bracket" : "groups";
}

// The columns read, newest first: a database from before a setting refuses its column, and the next
// request leaves it out.
const CONFIGURATION_COLUMNS = Object.freeze([
  "sections,super_league_playoffs_visible,world_cup_stage",
  "sections,super_league_playoffs_visible",
  "sections",
]);

function saveHomepageConfiguration(configuration, store = storage()){
  try{
    store?.setItem(SAVED_HOMEPAGE_SECTIONS_KEY, JSON.stringify(configuration));
  }catch{
    // A blocked store only means the next visit arranges the page once the network answers.
  }
}

// After an admin saves a new order, drop the copy so their next homepage visit reads it fresh.
export function forgetSavedHomepageSections(store = storage()){
  try{
    store?.removeItem(SAVED_HOMEPAGE_SECTIONS_KEY);
  }catch{
    // Nothing to forget.
  }
}

async function fetchHomepageConfiguration(){
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 4000);
  const request = (columns) => fetch(`${SUPABASE_URL}/rest/v1/homepage_configuration?id=eq.current&select=${columns}`, {
    headers:{ apikey:SUPABASE_PUBLISHABLE_KEY },
    cache:"no-store",
    signal:controller.signal,
  });
  try{
    let response;
    for(const columns of CONFIGURATION_COLUMNS){
      response = await request(columns);
      if(response.status !== 400) break;
    }
    if(!response.ok) throw new Error(`Homepage sections request failed (${response.status}).`);
    const [row] = await response.json();
    const configuration = {
      sections:normalizeHomepageSections(row?.sections),
      superLeaguePlayoffsVisible:playoffsVisible(row?.super_league_playoffs_visible),
      worldCupStage:worldCupStage(row?.world_cup_stage),
    };
    saveHomepageConfiguration(configuration);
    return configuration;
  }catch(error){
    console.warn("Unable to load the homepage sections; using the last saved or default order.", error);
    const entry = readSavedEntry(storage());
    return {
      sections:readSavedHomepageSections() || [...DEFAULT_HOMEPAGE_SECTIONS],
      superLeaguePlayoffsVisible:playoffsVisible(entry?.superLeaguePlayoffsVisible),
      worldCupStage:worldCupStage(entry?.worldCupStage),
    };
  }finally{
    globalThis.clearTimeout(timeout);
  }
}

// The current configuration: { sections, superLeaguePlayoffsVisible, worldCupStage }. The homepage's scripts share one
// request. A database without the table yet (or any failure) keeps the saved or default values.
let pending = null;
export function loadHomepageConfiguration(){
  pending ||= fetchHomepageConfiguration();
  return pending;
}

export async function loadHomepageSections(){
  return (await loadHomepageConfiguration()).sections;
}
