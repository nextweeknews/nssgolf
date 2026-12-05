// Entry point for the manual production workflow. Raw workbook and database
// errors must never be printed to the public Actions log.
import { createClient } from "@supabase/supabase-js";
import { createProductionDatabase, RESULTS_PRODUCTION_URL } from "./results/database.mjs";
import { importSnapshots, OperatorError, prepareBucket } from "./results/production.mjs";

try {
  const { GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY, GITHUB_RUN_ID, RESULTS_IMPORT_OPERATION: operation } = process.env;
  if (GITHUB_ACTIONS !== "true" || GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      GITHUB_REF !== "refs/heads/main" || GITHUB_REPOSITORY !== "nextweeknews/nssgolf" ||
      !["prepare", "verify", "import"].includes(operation)) {
    throw new OperatorError("Use the manual NSS Golf workflow on main.");
  }
  const url = process.env.NSSGOLF_SUPABASE_URL;
  const key = process.env.NSSGOLF_SUPABASE_SERVICE_ROLE_KEY;
  const database = createProductionDatabase({ url, key });
  const { storage } = createClient(RESULTS_PRODUCTION_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: "error" }) },
  });
  const bucket = await prepareBucket(storage, operation === "prepare");
  if (operation === "prepare") console.log("Private workbook staging is ready.");
  else await importSnapshots({ operation, run: GITHUB_RUN_ID, bucket, database });
} catch (error) {
  console.error(error instanceof OperatorError ? error.message : "Results operation failed. Inspect the last reported stage and reproduce failures privately.");
  process.exitCode = 1;
}
