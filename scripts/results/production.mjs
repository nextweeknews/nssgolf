// Only hashes and rehearsal totals belong in the repository. The archived
// spreadsheets and the import receipt stay in the project's private storage.
import { createHash } from "node:crypto";
import { adapterFor } from "./adapters/index.mjs";
import { readWorkbook } from "./xlsx.mjs";
import { loadDocument } from "./load.mjs";
import { runParity } from "./parity.mjs";

export const bucketName = "results-import-20261204";
export const snapshots = [
  ["masters", "d408fb551c26a7f71ceeea6ef02831f6e3c3493e08844fe886e270fc97db6de9", 74, 0],
  ["championship", "93efd07b8095836b319fa453703c1bdd8aaa5c3ebd741cc985bcf9b4fe9fa93f", 448, 0],
  ["noptational", "0bae1b83928272f07dc6eb4d2f5e0be2bd6bf67ea438c4b128ec0beababc95b4", 353, 4],
  ["world-open", "fe8b499d025f3331cd3c326a582ae8aeed6ff496783b89043fa7d2bd9ef6162b", 295, 0],
  ["lightning-cup", "ceb6af8dfd3b53b568ff3484940a4000436ed2f2dfbea173875b91ca02253ac8", 757, 0],
  ["world-cup", "89279fd51f5a5e44e17e717549a5a52f7a86abe1e6058af724f393745e8dfc6a", 2840, 0],
  ["super-league", "c9c345e8b668e3a41a5ec44e77527f6d73eacb75015b4c11d9ef1aa4c7cce31f", 6402, 43],
  ["pro-league", "4eb200a991e51844c6086dc7eb94f4d18838540bd469e2b741a03d434fd3f05e", 12578, 66],
];

// Only these operator messages can appear in the public Actions log. Parser,
// database and Storage errors can contain source cells or details of a row.
export class OperatorError extends Error {}

export async function storageResult(call, action) {
  const { data, error } = await call;
  if (error) throw new OperatorError(`Storage failed to ${action}.`);
  return data;
}

export async function prepareBucket(storage, prepare) {
  const buckets = await storageResult(storage.listBuckets(), "list buckets");
  const bucket = buckets.find(({ id }) => id === bucketName);
  if (!bucket && prepare) {
    await storageResult(storage.createBucket(bucketName, { public: false }), "create the private import bucket");
  } else if (bucket?.public !== false) {
    throw new OperatorError("The private import bucket is missing or public.");
  }
  return storage.from(bucketName);
}

const receiptPath = "import-receipt.json";

async function getReceipt(bucket) {
  const matches = await storageResult(bucket.list("", { search: receiptPath }), "locate the import receipt");
  if (!matches.some(({ name }) => name === receiptPath)) return null;
  const file = await storageResult(bucket.download(receiptPath), "read the import receipt");
  const receipt = JSON.parse(await file.text());
  if (!receipt || !["loading", "verified"].includes(receipt.state) || !/^\d+$/.test(receipt.run)) {
    throw new OperatorError("The import receipt is invalid.");
  }
  return receipt;
}

async function saveReceipt(bucket, state, run) {
  const bytes = Buffer.from(JSON.stringify({ state, run }));
  await storageResult(bucket.upload(receiptPath, bytes, {
    contentType: "application/json", cacheControl: "0", upsert: state === "verified",
  }), "record import progress");
}

export async function claimImport(bucket, database, run) {
  const receipt = await getReceipt(bucket);
  if (receipt?.state === "verified") return false;
  if (receipt) {
    if (receipt.run !== run) throw new OperatorError("Resume the original GitHub Actions run to finish the partial import.");
    return true;
  }
  const competitions = await database.select("results_competitions", { columns: "competition_key", order: "competition_key" });
  if (competitions.length) throw new OperatorError("Results already exist without an import receipt. Use verify.");
  await saveReceipt(bucket, "loading", run);
  return true;
}

export async function importSnapshots({ operation, run, bucket, database }) {
  if (!["verify", "import"].includes(operation) || !/^\d+$/.test(run)) throw new OperatorError("Invalid import operation or run ID.");
  const inputs = [];
  const counts = {};
  for (const [name, hash, compared, differences] of snapshots) {
    const file = await storageResult(bucket.download(name + ".xlsx"), "download " + name);
    const bytes = Buffer.from(await file.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new OperatorError(`Snapshot checksum mismatch for ${name}.`);
    const workbook = readWorkbook(bytes);
    const document = adapterFor(name.replaceAll("-", "")).build(workbook);
    for (const [table, count] of Object.entries(document.counts())) {
      if (table !== "expectations") counts[table] = (counts[table] ?? 0) + count;
    }
    inputs.push({ name, workbook, document, compared, differences });
  }

  const write = operation === "import" && await claimImport(bucket, database, run);

  if (write) {
    // A frozen first import, including a retry of the same inputs, cannot
    // have stale rows. Do not allow the general-purpose loader to prune any.
    const firstImport = { ...database, removeIds() { throw new OperatorError("Unexpected stale results rows. Import stopped."); } };
    for (const { name, document } of inputs) {
      console.log(`Loading ${name}.`);
      await loadDocument(document, firstImport);
    }
  }

  for (const [table, expected] of Object.entries(counts)) {
    const primaryKey = table === "competitions" ? "competition_key" : "id";
    const rows = await database.select("results_" + table, { columns: primaryKey, order: primaryKey });
    if (rows.length !== expected) throw new OperatorError(`Row count mismatch for results_${table}. Expected ${expected}, found ${rows.length}.`);
    console.log(`results_${table}: ${rows.length} rows.`);
  }
  for (const { name, document, workbook, compared, differences } of inputs) {
    console.log(`Verifying ${name}.`);
    const report = await runParity(document, database, { workbook });
    if (report.compared !== compared || report.differences !== differences ||
        report.explainedDifferences !== differences || report.unexplained !== 0) {
      throw new OperatorError(`Workbook parity failed for ${name}. Found ${report.compared} comparisons, ${report.differences} differences, ${report.explainedDifferences} explained and ${report.unexplained} uncovered formula cells.`);
    }
    console.log(`${name}: ${compared} comparisons, ${differences} documented differences.`);
  }
  if (write) await saveReceipt(bucket, "verified", run);
}
