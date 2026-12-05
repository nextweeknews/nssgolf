const DEFAULT_SUPABASE_URL = "https://kwaprkwemtxizorpnrzq.supabase.co";
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_gJ6-wdgZYpDBF1YxxNrlLg_BrtYUeL_";
const runtimeConfig = globalThis.NSSGOLF_SUPABASE_CONFIG || {};
export const SUPABASE_URL = (String(runtimeConfig.url || "").trim() || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
export const SUPABASE_PUBLISHABLE_KEY = String(runtimeConfig.publishableKey || "").trim() || DEFAULT_SUPABASE_PUBLISHABLE_KEY;

if(/service[_-]?role/i.test(SUPABASE_PUBLISHABLE_KEY)){
  throw new Error("Public data requires a publishable key, not a service-role key.");
}
