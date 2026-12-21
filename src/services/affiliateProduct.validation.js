export class AffiliateError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const fail = (message) => { throw new AffiliateError(400, message); };
const has = (o, k) => Object.hasOwn(o, k);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateId(value, name = "id") {
  if (typeof value !== "string" || !UUID.test(value)) fail(`Invalid ${name}`);
  return value.toLowerCase();
}

function text(value, name, max, allowEmpty = false) {
  if (typeof value !== "string") fail(`${name} must be a string`);
  const v = value.trim();
  if ((!allowEmpty && !v) || v.length > max) fail(`Invalid ${name} (maximum ${max} characters)`);
  return v;
}

export function validateAffiliateUrl(value) {
  const v = text(value, "affiliate_url", 2048);
  let url;
  try { url = new URL(v); } catch { fail("affiliate_url must be a valid HTTPS URL"); }
  // No server-side fetch is performed. Reject local hosts, IPs, credentials,
  // non-HTTPS URLs, custom ports and whitespace before returning a browser URL.
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      /[\s\\]/.test(v) || !/^https:\/\//i.test(v) ||
      !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/i.test(host) ||
      /(?:^|\.)(localhost|local|internal|test|invalid|example)$/.test(host)) {
    fail("affiliate_url must use a public HTTPS hostname");
  }
  return v; // Preserve affiliate tracking parameters exactly.
}

function bool(value, name) {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  fail(`${name} must be true or false`);
}

function int(value, name, min, max) {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`Invalid ${name}`);
  return value;
}

function object(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("Invalid request body");
}

function fields(body, validators) {
  object(body);
  const result = {};
  for (const key of Object.keys(body)) {
    if (!has(validators, key)) fail(`Unsupported field: ${key}`);
    result[key] = validators[key](body[key]);
  }
  return result;
}

export function productInput(body, create = false) {
  const result = fields(body, {
    name: v => text(v, "name", 150),
    description: v => text(v, "description", 2000, true),
    affiliate_url: validateAffiliateUrl,
    platform: v => text(v, "platform", 80),
    category_id: v => validateId(v, "category_id"),
    is_active: v => bool(v, "is_active"),
    is_featured: v => bool(v, "is_featured"),
    sort_order: v => int(v, "sort_order", 0, 2147483647),
  });
  if (create) {
    for (const key of ["name", "affiliate_url", "platform", "category_id"]) {
      if (!has(result, key)) fail(`${key} is required`);
    }
  }
  return result;
}

export function categoryInput(body, create = false) {
  const result = fields(body, {
    name: v => text(v, "name", 100),
    slug: v => {
      const slug = text(v, "slug", 100).toLowerCase();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail("Invalid slug");
      return slug;
    },
    is_active: v => bool(v, "is_active"),
    sort_order: v => int(v, "sort_order", 0, 2147483647),
  });
  if (create) {
    if (!result.name) fail("name is required");
    if (!result.slug) {
      result.slug = result.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      if (!result.slug) fail("slug is required");
    }
  }
  return result;
}

export function statusInput(body) {
  const result = fields(body, { is_active: v => bool(v, "is_active") });
  if (!has(result, "is_active")) fail("is_active is required");
  return result;
}

export function listInput(query = {}, admin = false) {
  const options = {
    page: has(query, "page") ? int(query.page, "page", 0, 100000) : 0,
    count: has(query, "count") ? int(query.count, "count", 1, 100) : 12,
  };
  if (has(query, "category_id")) options.category_id = validateId(query.category_id, "category_id");
  if (has(query, "category_slug")) {
    options.category_slug = text(query.category_slug, "category_slug", 100);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(options.category_slug)) fail("Invalid category_slug");
  }
  if (has(query, "featured")) options.featured = bool(query.featured, "featured");
  if (has(query, "is_active")) {
    if (!admin) fail("is_active is an admin-only filter");
    options.is_active = bool(query.is_active, "is_active");
  }
  if (has(query, "search")) options.search = text(query.search, "search", 100, true);
  return options;
}

export function validateImage(file) {
  if (!Buffer.isBuffer(file?.buffer) || !file.buffer.length) fail("Product image is required");
  if (file.buffer.length > 5 * 1024 * 1024) throw new AffiliateError(413, "Image must be at most 5 MB");
  const b = file.buffer;
  const mime = file.mimetype === "image/jpg" ? "image/jpeg" : file.mimetype;
  const matches =
    (mime === "image/jpeg" && b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) ||
    (mime === "image/png" && b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) ||
    (mime === "image/webp" && b.length >= 12 && b.toString("ascii",0,4) === "RIFF" && b.toString("ascii",8,12) === "WEBP");
  if (!matches) fail("Only valid JPEG, PNG and WebP image headers are supported");
  return { ...file, mimetype: mime };
}
