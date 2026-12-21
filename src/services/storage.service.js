import { randomUUID } from "node:crypto";

const imagePrefixes = new Set([
  "Courses-images",
  "masterclass-images",
  "students-artworks",
  "mock-test-images",
  "pyq-images",
  "affiliate-product-images",
]);

function getBucket(client) {
  const bucket = process.env.SUPABASE_STORAGE_BUCKET;
  if (!bucket) {
    throw new Error("SUPABASE_STORAGE_BUCKET is required");
  }
  return client.storage.from(bucket);
}

function isSafePath(value) {
  return value.split("/").every(
    (part) => part && part !== "." && part !== ".." && !part.includes("\\"),
  );
}

export async function uploadImage(client, file, folder) {
  if (!file?.buffer || !imagePrefixes.has(folder.split("/")[0]) || !isSafePath(folder)) {
    throw new Error("Invalid image or storage folder");
  }

  const storage = getBucket(client);
  const safeName = (file.originalname || "image").replace(/[^a-zA-Z0-9._-]/g, "_");
  const key = `${folder}/${Date.now()}_${randomUUID()}_${safeName}`;
  const contentType = file.mimetype === "image/jpg" ? "image/jpeg" : file.mimetype;

  const { error } = await storage.upload(key, file.buffer, {
    contentType,
    cacheControl: "3600",
    upsert: false,
  });
  if (error) throw error;

  const { data } = storage.getPublicUrl(key);
  return { key, url: data.publicUrl };
}

// During migration, leave legacy S3 objects and unrelated URLs untouched.
export async function deleteImage(client, imageUrl, allowedPrefixes) {
  if (!imageUrl) return false;

  const storage = getBucket(client);
  const base = new URL(storage.getPublicUrl("").data.publicUrl);
  const basePath = `${base.pathname.replace(/\/+$/, "")}/`;
  let key;

  try {
    const url = new URL(imageUrl);
    if (url.origin !== base.origin || !url.pathname.startsWith(basePath)) {
      return false;
    }
    key = decodeURIComponent(url.pathname.slice(basePath.length));
  } catch {
    return false;
  }

  if (!isSafePath(key) || !allowedPrefixes.includes(key.split("/")[0])) {
    return false;
  }

  const { error } = await storage.remove([key]);
  if (error) throw error;
  return true;
}
