import dotenv from "dotenv";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

dotenv.config();

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_STORAGE_BUCKET,
} = process.env;

if (
  !SUPABASE_URL ||
  !SUPABASE_SERVICE_ROLE_KEY ||
  !SUPABASE_STORAGE_BUCKET
) {
  throw new Error("Missing Supabase environment variables");
}

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: { persistSession: false },
  }
);

const storage = supabase.storage.from(
  SUPABASE_STORAGE_BUCKET
);

const BACKUP_DIR = path.resolve("s3-backup");
const dryRun = process.argv.includes("--dry-run");
const verifyOnly = process.argv.includes("--verify-only");

const mimeTypes = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const hash = (buffer) =>
  createHash("sha256").update(buffer).digest("hex");

async function getFiles(directory) {
  const entries = await fs.readdir(directory, {
    withFileTypes: true,
  });

  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...await getFiles(fullPath));
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

async function verifyFile(objectPath, localBuffer) {
  const { data, error } = await storage.download(
    objectPath
  );

  if (error) {
    throw error;
  }

  const remoteBuffer = Buffer.from(
    await data.arrayBuffer()
  );

  if (hash(localBuffer) !== hash(remoteBuffer)) {
    throw new Error("File checksum mismatch");
  }
}

async function migrate() {
  const files = await getFiles(BACKUP_DIR);
  const images = files.filter((file) =>
    mimeTypes[path.extname(file).toLowerCase()]
  );

  console.log(`Images found: ${images.length}`);

  if (images.length !== 209) {
    throw new Error("Expected 209 images. Check backup folder.");
  }

  let uploaded = 0;
  let verified = 0;
  let existing = 0;
  const failed = [];

  for (const file of images) {
    const objectPath = path
      .relative(BACKUP_DIR, file)
      .split(path.sep)
      .join("/");

    const buffer = await fs.readFile(file);
    const contentType =
      mimeTypes[path.extname(file).toLowerCase()];

    if (dryRun) {
      console.log(`[DRY RUN] ${objectPath}`);
      continue;
    }

    try {
      if (!verifyOnly) {
        const { error } = await storage.upload(
          objectPath,
          buffer,
          {
            contentType,
            cacheControl: "3600",
            upsert: false,
          }
        );

        if (error) {
          // If the file already exists, verify it.
          // Never overwrite an existing object.
          await verifyFile(objectPath, buffer);
          existing++;
        } else {
          uploaded++;
          await verifyFile(objectPath, buffer);
        }
      } else {
        await verifyFile(objectPath, buffer);
      }

      verified++;
      console.log(`[VERIFIED] ${objectPath}`);

    } catch (error) {
      failed.push({
        file: objectPath,
        error: error.message,
      });

      console.error(
        `[FAILED] ${objectPath}: ${error.message}`
      );
    }
  }

  console.log("\nMigration summary");
  console.table({
    total: images.length,
    uploaded,
    existing,
    verified,
    failed: failed.length,
  });

  if (failed.length > 0) {
    console.table(failed);
    process.exitCode = 1;
  }
}

migrate().catch((error) => {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
});