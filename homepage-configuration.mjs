// The homepage's section order (public.homepage_configuration), read from the same Supabase project as
// the results it shows. The last order read is kept in this browser so the homepage can be arranged
// before the network answers (see the inline script in index.html, which reads the same key).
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

export function readSavedHomepageSections(store = storage()){
  try{
    const entry = JSON.parse(store?.getItem(SAVED_HOMEPAGE_SECTIONS_KEY) || "null");
    return Array.isArray(entry?.sections) ? normalizeHomepageSections(entry.sections) : null;
  }catch{
    return null;
  }
}

function saveHomepageSections(sections, store = storage()){
  try{
    store?.setItem(SAVED_HOMEPAGE_SECTIONS_KEY, JSON.stringify({ sections }));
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

// The current order. A database without the table yet (or any failure) keeps the saved or default order.
export async function loadHomepageSections(){
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 4000);
  try{
    const response = await fetch(`${SUPABASE_URL}/rest/v1/homepage_configuration?id=eq.current&select=sections`, {
      headers:{ apikey:SUPABASE_PUBLISHABLE_KEY },
      cache:"no-store",
      signal:controller.signal,
    });
    if(!response.ok) throw new Error(`Homepage sections request failed (${response.status}).`);
    const [row] = await response.json();
    const sections = normalizeHomepageSections(row?.sections);
    saveHomepageSections(sections);
    return sections;
  }catch(error){
    console.warn("Unable to load the homepage sections; using the last saved or default order.", error);
    return readSavedHomepageSections() || [...DEFAULT_HOMEPAGE_SECTIONS];
  }finally{
    globalThis.clearTimeout(timeout);
  }
}
