// One published edition per request. Parallel panels share the same read;
// refreshing a page starts with fresh results.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./supabase-public-config.mjs";

const reads = new Map();
export function readTournamentEdition(competition, edition) {
  const key = JSON.stringify([competition, String(edition)]);
  const cached = reads.get(key);
  if (cached && Date.now() < cached.expires) return cached.promise;
  const request = fetch(`${SUPABASE_URL}/rest/v1/rpc/published_tournament_results`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY },
    cache: "no-store",
    body: JSON.stringify({ p_competition: competition, p_edition: String(edition) }),
  }).then(async response => {
    if (!response.ok) throw new Error(`Tournament results could not be loaded (${response.status}).`);
    return response.json();
  }).catch(error => {
    if (reads.get(key)?.promise === request) reads.delete(key);
    throw error;
  });
  reads.set(key, { promise: request, expires: Date.now() + 15000 });
  return request;
}

// The keys of a competition's published editions, oldest first. A deleted
// edition is not listed.
const editionLists = new Map();
export function readPublishedEditions(competition) {
  const cached = editionLists.get(competition);
  if (cached && Date.now() < cached.expires) return cached.promise;
  const request = fetch(`${SUPABASE_URL}/rest/v1/rpc/published_tournament_editions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_PUBLISHABLE_KEY },
    cache: "no-store",
    body: JSON.stringify({ p_competition: competition }),
  }).then(async response => {
    if (!response.ok) throw new Error(`Tournament editions could not be loaded (${response.status}).`);
    const keys = await response.json();
    return Array.isArray(keys) ? keys.map(String) : [];
  }).catch(error => {
    if (editionLists.get(competition)?.promise === request) editionLists.delete(competition);
    throw error;
  });
  editionLists.set(competition, { promise: request, expires: Date.now() + 15000 });
  return request;
}
