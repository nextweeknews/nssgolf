import assert from "node:assert/strict";
import { test } from "node:test";
import { createDatabase, createProductionDatabase, RESULTS_PRODUCTION_URL } from "./database.mjs";
import { bucketName, claimImport, importSnapshots, prepareBucket } from "./production.mjs";

test("production client accepts only the fixed HTTPS origin and leaves the local client loopback-only", () => {
  for (const url of ["http://localhost", RESULTS_PRODUCTION_URL + ".invalid", RESULTS_PRODUCTION_URL + "/rest", "http://kwaprkwemtxizorpnrzq.supabase.co"]) {
    assert.throws(() => createProductionDatabase({ url, key: "test" }));
  }
  assert.throws(() => createDatabase({ url: RESULTS_PRODUCTION_URL, key: "test" }));
  assert.throws(() => createProductionDatabase({ url: RESULTS_PRODUCTION_URL }));
  assert.equal(createProductionDatabase({ url: RESULTS_PRODUCTION_URL + "/", key: "test" }).url, RESULTS_PRODUCTION_URL);
});

test("staging refuses a public bucket or an absent bucket outside prepare", async () => {
  const storage = { listBuckets: () => ({ data: [{ id: bucketName, public: true }] }) };
  await assert.rejects(prepareBucket(storage, true), /missing or public/);
  storage.listBuckets = () => ({ data: [] });
  await assert.rejects(prepareBucket(storage, false), /missing or public/);
});

test("an import requires an empty target, exclusively claims it, and restricts a partial retry to its owning run", async () => {
  let receipt;
  const bucket = {
    list: () => ({ data: receipt ? [{ name: "import-receipt.json" }] : [] }),
    download: () => ({ data: new Blob([JSON.stringify(receipt)]) }),
    upload: (path, bytes, options) => {
      assert.equal(path, "import-receipt.json");
      assert.equal(options.upsert, false);
      receipt = JSON.parse(bytes.toString());
      return { data: {} };
    },
  };
  const db = { select: () => [{ competition_key: "existing" }] };
  await assert.rejects(claimImport(bucket, db, "12"), /already exist/);
  assert.equal(receipt, undefined);
  db.select = () => [];
  assert.equal(await claimImport(bucket, db, "12"), true);
  assert.deepEqual(receipt, { state: "loading", run: "12" });
  assert.equal(await claimImport(bucket, db, "12"), true);
  await assert.rejects(claimImport(bucket, db, "13"), /original GitHub/);
  receipt.state = "verified";
  assert.equal(await claimImport(bucket, db, "12"), false);
  assert.equal(await claimImport(bucket, db, "13"), false);
});

test("a changed snapshot stops before any database or receipt operation", async () => {
  const bucket = { download: () => ({ data: new Blob(["changed workbook"]) }) };
  await assert.rejects(importSnapshots({ operation: "import", run: "12", bucket }), /checksum mismatch for masters/);
});
