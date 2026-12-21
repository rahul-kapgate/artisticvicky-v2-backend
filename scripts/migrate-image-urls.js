import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const TARGETS = [
  ["courses", "image"],
  ["student_art_work", "image"],
  ["mock_questions", "image_url"],
  ["pyq_questions", "image_url"],
  ["live_tests", "question_snapshot"],
  ["video_lectures", "thumbnail_url"],
];

const PREFIXES = new Set([
  "Courses-images", "masterclass-images", "students-artworks",
  "mock-test-images", "pyq-images",
]);

export function mapLegacyUrl(value, config, storage, keys) {
  if (typeof value !== "string" || !value) return value;
  let url;
  try { url = new URL(value); } catch { return value; }
  const bucket = config.awsBucket.toLowerCase();
  const region = config.awsRegion.toLowerCase();
  const virtualHosts = new Set([
    `${bucket}.s3.${region}.amazonaws.com`,
    `${bucket}.s3-${region}.amazonaws.com`,
    `${bucket}.s3.amazonaws.com`,
  ]);
  const pathHosts = new Set([
    `s3.${region}.amazonaws.com`,
    `s3-${region}.amazonaws.com`,
    "s3.amazonaws.com",
  ]);
  let rawKey;
  if (virtualHosts.has(url.hostname)) {
    rawKey = url.pathname.slice(1);
  } else if (pathHosts.has(url.hostname) && url.pathname.startsWith(`/${config.awsBucket}/`)) {
    rawKey = url.pathname.slice(config.awsBucket.length + 2);
  } else {
    // Don't silently ignore a URL from the configured bucket in an unexpected format.
    if (url.hostname.startsWith(bucket + ".s3") && url.hostname.endsWith(".amazonaws.com")) {
      throw new Error("Unexpected S3 region or URL format");
    }
    return value;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new Error("Unexpected S3 URL protocol or authority");
  }
  const key = decodeURIComponent(rawKey);
  const parts = key.split("/");
  if (
    parts.length < 2 || !PREFIXES.has(parts[0]) ||
    parts.some(part => !part || part === "." || part === ".." || part.includes("\\"))
  ) {
    throw new Error("Unrecognized or unsafe object path: " + key);
  }
  keys.add(key);
  return storage.getPublicUrl(key).data.publicUrl;
}

export function transformValue(value, column, map) {
  if (column !== "question_snapshot") return map(value);
  // Update only image URL properties, never question text or answers.
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([key, val]) =>
        [key, key === "image_url" ? map(val) : walk(val)]
      ));
    }
    return node;
  }
  if (value !== null && !Array.isArray(value)) {
    throw new Error("Unexpected question_snapshot format");
  }
  return walk(value);
}

function identity(row) { return JSON.stringify([row.table, row.column, row.id]); }

async function scan(client, storage, config) {
  const changes = [];
  const blockers = [];
  const keys = new Set();
  const counts = [];
  for (const [table, column] of TARGETS) {
    let offset = 0;
    let matched = 0;
    for (;;) {
      const { data, error } = await client.from(table).select(`id,${column}`)
        .order("id", { ascending: true }).range(offset, offset + 499);
      if (error) throw new Error(`Cannot scan ${table}: ${error.message}`);
      if (!data.length) break;
      for (const row of data) {
        const rowKeys = new Set();
        try {
          const before = row[column];
          const after = transformValue(before, column, value =>
            mapLegacyUrl(value, config, storage, rowKeys));
          if (!isDeepStrictEqual(before, after)) {
            changes.push({ table, column, id: row.id, before, after });
            for (const key of rowKeys) keys.add(key);
            matched++;
          }
        } catch (error) {
          blockers.push({ table, column, id: row.id, reason: error.message });
        }
      }
      offset += data.length;
    }
    counts.push({ table, scanned: offset, rowsToMigrate: matched });
  }
  return { changes, blockers, keys: [...keys].sort(), counts };
}

async function checkObjects(storage, keys) {
  const missing = [];
  let checked = 0;
  for (const key of keys) {
    try {
      const { data, error } = await storage.download(key);
      if (error || !data || data.size === 0) throw error || new Error("Empty object");
      checked++;
    } catch (error) {
      missing.push({ key, reason: error?.message || String(error) });
    }
  }
  console.log(`Verified destination objects: ${checked}/${keys.length}`);
  if (missing.length) console.table(missing);
  return missing;
}

async function currentValue(client, change) {
  const { data, error } = await client.from(change.table)
    .select(`id,${change.column}`).eq("id", change.id).single();
  if (error) throw new Error(`Cannot read ${identity(change)}: ${error.message}`);
  return data[change.column];
}

async function validatePlan(plan, config, storage) {
  if (plan.version !== 1 || !isDeepStrictEqual(plan.config, config) ||
      !Array.isArray(plan.changes) || plan.blockers?.length || plan.missing?.length) {
    throw new Error("Plan is blocked or was created using different configuration");
  }
  const keys = new Set();
  const ids = new Set();
  for (const change of plan.changes) {
    if (!TARGETS.some(([t, c]) => t === change.table && c === change.column) ||
        change.id == null || ids.has(identity(change))) {
      throw new Error("Invalid or duplicate plan record");
    }
    ids.add(identity(change));
    const computed = transformValue(change.before, change.column,
      v => mapLegacyUrl(v, config, storage, keys));
    if (isDeepStrictEqual(change.before, computed) || !isDeepStrictEqual(change.after, computed)) {
      throw new Error("Plan contains an inconsistent URL mapping");
    }
  }
  return [...keys].sort();
}

async function changeRows(client, changes, rollback) {
  const from = rollback ? "after" : "before";
  const to = rollback ? "before" : "after";
  let updated = 0;
  let unchanged = 0;
  // Check for conflicts before making the first write.
  for (const change of changes) {
    const current = await currentValue(client, change);
    if (!isDeepStrictEqual(current, change[from]) &&
        !isDeepStrictEqual(current, change[to])) {
      throw new Error(`Record changed since dry run: ${identity(change)}`);
    }
  }
  for (const change of changes) {
    const current = await currentValue(client, change);
    if (isDeepStrictEqual(current, change[to])) {
      unchanged++;
      continue;
    }
    if (!isDeepStrictEqual(current, change[from])) {
      throw new Error(`Concurrent change: ${identity(change)}`);
    }
    let query = client.from(change.table)
      .update({ [change.column]: change[to] }).eq("id", change.id);
    // Scalar URLs can be compared atomically. Snapshot JSON type is not
    // assumed; keep write operations paused for the duration of this script.
    if (change.column !== "question_snapshot") {
      query = query.eq(change.column, change[from]);
    }
    const { data, error } = await query.select(`id,${change.column}`).single();
    if (error || !isDeepStrictEqual(data?.[change.column], change[to])) {
      throw new Error(`Update failed or conflicted: ${identity(change)}: ${error?.message || "unexpected result"}`);
    }
    updated++;
  }
  console.table({ planned: changes.length, updated, alreadyInTargetState: unchanged });
}

async function verifyRows(client, changes, expected = "after") {
  for (const change of changes) {
    if (!isDeepStrictEqual(await currentValue(client, change), change[expected])) {
      throw new Error(`Verification mismatch: ${identity(change)}`);
    }
  }
  console.log(`Verified ${changes.length} database records`);
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0] || "--dry-run";
  if (!["--dry-run", "--apply", "--verify", "--rollback"].includes(mode) ||
      (mode === "--dry-run" ? args.length > 1 : args.length !== 2)) {
    throw new Error("Usage: --dry-run | --apply PLAN | --verify PLAN | --rollback PLAN");
  }

  const dotenv = await import("dotenv");
  dotenv.config();
  const { createClient } = await import("@supabase/supabase-js");
  const config = {
    projectUrl: process.env.SUPABASE_URL?.replace(/\/+$/, ""),
    bucket: process.env.SUPABASE_STORAGE_BUCKET,
    awsBucket: process.env.AWS_S3_BUCKET,
    awsRegion: process.env.AWS_REGION,
  };
  if (Object.values(config).some(v => !v) || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET, AWS_S3_BUCKET or AWS_REGION");
  }
  console.log(`Project: ${config.projectUrl}\nSource bucket: ${config.awsBucket}\nDestination bucket: ${config.bucket}`);
  const client = createClient(config.projectUrl, process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const storage = client.storage.from(config.bucket);
  if (mode !== "--rollback") {
    const { data, error } = await client.storage.getBucket(config.bucket);
    if (error || !data?.public) throw new Error("Destination bucket must exist and be public for existing URL contracts");
  }

  if (mode === "--dry-run") {
    const result = await scan(client, storage, config);
    console.table(result.counts);
    const missing = await checkObjects(storage, result.keys);
    if (result.blockers.length) console.table(result.blockers);
    const plan = { version: 1, config, createdAt: new Date().toISOString(), ...result, missing };
    await fs.mkdir("migration-reports", { recursive: true });
    const filename = path.join("migration-reports", `phase3-${Date.now()}.json`);
    await fs.writeFile(filename, JSON.stringify(plan, null, 2), { flag: "wx", mode: 0o600 });
    console.log(`Backup and plan: ${filename}`);
    console.table({ rowsToMigrate: result.changes.length, missingObjects: missing.length, blockedRows: result.blockers.length });
    if (result.blockers.length || missing.length) process.exitCode = 1;
    return;
  }

  const plan = JSON.parse(await fs.readFile(args[1], "utf8"));
  const keys = await validatePlan(plan, config, storage);

  if (mode === "--rollback") {
    await changeRows(client, plan.changes, true);
    await verifyRows(client, plan.changes, "before");
    return;
  }

  if ((await checkObjects(storage, keys)).length) throw new Error("Destination object verification failed");
  if (mode === "--apply") {
    // Re-scan so a new legacy reference cannot be missed by an old plan.
    const now = await scan(client, storage, config);
    const planned = new Map(plan.changes.map(change => [identity(change), change]));
    if (now.blockers.length || now.changes.some(change =>
      !isDeepStrictEqual(planned.get(identity(change)), change))) {
      throw new Error("New or changed AWS references found; stop and review a new dry run");
    }
    await changeRows(client, plan.changes, false);
  }

  await verifyRows(client, plan.changes);
  const remaining = await scan(client, storage, config);
  console.table(remaining.counts);
  if (remaining.changes.length || remaining.blockers.length) {
    throw new Error("Legacy AWS references or blocked rows still remain");
  }
  console.log("Migration verification passed. No configured AWS bucket URLs remain in the scanned fields.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error("Migration stopped:", error.message);
    console.error("Keep the original plan. If apply stopped midway, resolve the issue and rerun it or roll back.");
    process.exitCode = 1;
  });
}
