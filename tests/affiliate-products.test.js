import test from "node:test";
import assert from "node:assert/strict";
import { productInput, categoryInput, listInput, validateAffiliateUrl, validateImage, AffiliateError } from "../src/services/affiliateProduct.validation.js";
import { createAffiliateProductService } from "../src/services/affiliateProduct.service.js";
import { createAffiliateRepository } from "../src/services/affiliateProduct.repository.js";
import { createAffiliateProductControllers } from "../src/controllers/affiliateProductController.js";

const id = "123e4567-e89b-12d3-a456-426614174000";
const categoryId = "123e4567-e89b-12d3-a456-426614174001";
const payload = { name: "Pencils", affiliate_url: "https://amzn.to/sample?tag=abc&x=1",
  platform: "Amazon", category_id: categoryId };
const file = { originalname: "sample.png", mimetype: "image/png", buffer: Buffer.from([137,80,78,71,13,10,26,10,1]) };

function fixture(overrides = {}) {
  const calls = [];
  const category = { id: categoryId, is_active: true };
  let row = { id, ...payload, image_url: "old-url", updated_at: "stamp", is_active: true, click_count: 0 };
  const repo = {
    async getCategory(value) { return value === categoryId ? category : null; },
    async listProducts(options, admin) { calls.push(["list", options, admin]); return { data: [], pagination: {} }; },
    async getProduct(value, admin) { calls.push(["get", value, admin]); return value === id && (admin || row?.is_active) ? row : null; },
    async createProduct(data) { calls.push(["create", data]); return data; },
    async updateProduct(value, stamp, data) {
      calls.push(["update", value, stamp, data]);
      if (stamp !== row.updated_at) return null;
      row = { ...row, ...data, updated_at: "next-stamp" }; return row;
    },
    async deleteProduct(value, stamp) { calls.push(["delete", value, stamp]); row = null; return { id: value }; },
    async listCategories(options, admin) { calls.push(["categories", options, admin]); return { data: [], pagination: {} }; },
    async createCategory(data) { calls.push(["createCategory", data]); return data; },
    async updateCategory(value, data) { calls.push(["updateCategory", value, data]); return { id: value, ...data }; },
    async deleteCategory(value) { calls.push(["deleteCategory", value]); return { id: value }; },
    async recordClick(value) { calls.push(["click", value]); return value === id ? { affiliate_url: payload.affiliate_url } : null; },
    async analytics() { return { total_products: 1, total_clicks: 0 }; },
    ...overrides,
  };
  const images = {
    async upload(value) { calls.push(["upload", value.mimetype]); return { url: "new-url" }; },
    async remove(url) { calls.push(["remove", url]); },
  };
  return { calls, service: createAffiliateProductService(repo, images, { error() {} }) };
}

test("preserves tracking parameters and accepts public HTTPS short links", () => {
  assert.equal(validateAffiliateUrl(payload.affiliate_url), payload.affiliate_url);
  assert.equal(validateAffiliateUrl("https://www.amazon.in/dp/ABC?tag=a%2Bb&ref=xyz"), "https://www.amazon.in/dp/ABC?tag=a%2Bb&ref=xyz");
});
test("rejects unsafe and malformed URLs", () => {
  for (const url of ["http://amazon.in/a", "javascript:alert(1)", "https://localhost/a",
    "https://127.0.0.1/a", "https://[::1]/a", "https://user:pass@amazon.in/a",
    "https://host.internal/a", "https://amazon.in:8080/a", "https://amazon.in/a b", "https://amazon.in\\evil"]) {
    assert.throws(() => validateAffiliateUrl(url), AffiliateError, url);
  }
});
test("validates multipart values and ignores no protected fields", () => {
  const data = productInput({ ...payload, is_active: "false", is_featured: "true", sort_order: "10" }, true);
  assert.equal(data.is_active, false); assert.equal(data.is_featured, true); assert.equal(data.sort_order, 10);
  for (const field of ["click_count", "created_by", "image_url", "id"]) {
    assert.throws(() => productInput({ ...payload, [field]: "bad" }, true), /Unsupported/);
  }
  assert.throws(() => productInput({ ...payload, category_id: "bad" }, true), /Invalid/);
  assert.throws(() => productInput({}, true), /required/);
});
test("validates pagination, category filters and public status protection", () => {
  assert.deepEqual(listInput({ page: "0", count: "9", featured: "false" }), { page: 0, count: 9, featured: false });
  assert.throws(() => listInput({ count: "101" }), /Invalid/);
  assert.throws(() => listInput({ is_active: "false" }), /admin-only/);
  assert.equal(listInput({ is_active: "false" }, true).is_active, false);
});
test("generates category slugs and rejects malformed category slugs", () => {
  assert.equal(categoryInput({ name: "Drawing & Sketching" }, true).slug, "drawing-sketching");
  assert.throws(() => categoryInput({ name: "Test", slug: "bad slug" }, true), /Invalid slug/);
});
test("validates image header and rejects fake MIME, missing or oversized files", () => {
  assert.equal(validateImage(file).mimetype, "image/png");
  assert.throws(() => validateImage({ ...file, buffer: Buffer.from("not png") }), /image headers/);
  assert.throws(() => validateImage(), /required/);
  assert.throws(() => validateImage({ ...file, buffer: Buffer.alloc(5 * 1024 * 1024 + 1) }), /5 MB/);
});
test("creates product with server-owned image and admin ID", async () => {
  const { service, calls } = fixture();
  const result = await service.createProduct(payload, file, 12);
  assert.equal(result.image_url, "new-url"); assert.equal(result.created_by, "12");
  assert.deepEqual(calls.map(c => c[0]), ["upload", "create"]);
});
test("invalid category or admin identity never uploads", async () => {
  const { service, calls } = fixture();
  await assert.rejects(service.createProduct({ ...payload, category_id: id }, file, 1), /Category not found/);
  await assert.rejects(service.createProduct(payload, file, null), /Missing admin/);
  assert.deepEqual(calls, []);
});
test("metadata-only update makes no image operations", async () => {
  const { service, calls } = fixture();
  const result = await service.updateProduct(id, { name: "Updated" });
  assert.equal(result.image_url, "old-url");
  assert.deepEqual(calls.map(c => c[0]), ["get", "update"]);
});
test("replacement removes old image only after database commit", async () => {
  const { service, calls } = fixture();
  const result = await service.updateProduct(id, {}, file);
  assert.equal(result.image_url, "new-url");
  assert.deepEqual(calls.map(c => c[0]), ["get", "upload", "update", "remove"]);
  assert.deepEqual(calls.at(-1), ["remove", "old-url"]);
});
test("optimistic update conflict cleans only the rejected new image", async () => {
  const { service, calls } = fixture({ async updateProduct() { return null; } });
  await assert.rejects(service.updateProduct(id, {}, file), /changed/);
  assert.deepEqual(calls.at(-1), ["remove", "new-url"]);
});
test("ambiguous database failure retains images to avoid breaking committed rows", async () => {
  const { service, calls } = fixture({ async updateProduct() { throw new Error("network timeout"); } });
  await assert.rejects(service.updateProduct(id, {}, file), /timeout/);
  assert.equal(calls.some(c => c[0] === "remove"), false);
});
test("confirmed insert rejection cleans newly uploaded image", async () => {
  const { service, calls } = fixture({ async createProduct() { throw new AffiliateError(409, "conflict"); } });
  await assert.rejects(service.createProduct(payload, file, "admin"), /conflict/);
  assert.deepEqual(calls.at(-1), ["remove", "new-url"]);
});
test("delete removes database row before image and conflict never removes image", async () => {
  const { service, calls } = fixture();
  await service.deleteProduct(id);
  assert.deepEqual(calls.map(c => c[0]), ["get", "delete", "remove"]);
  const rejected = fixture({ async deleteProduct() { return null; } });
  await assert.rejects(rejected.service.deleteProduct(id), /changed/);
  assert.equal(rejected.calls.some(c => c[0] === "remove"), false);
});
test("status accepts explicit false and cannot update other fields", async () => {
  const { service } = fixture();
  assert.equal((await service.setProductStatus(id, { is_active: false })).is_active, false);
  await assert.rejects(service.setProductStatus(id, { is_active: true, name: "bad" }), /Unsupported/);
});
test("click accepts only product ID, returns stored URL and not found", async () => {
  const { service } = fixture();
  assert.deepEqual(await service.click(id), { affiliate_url: payload.affiliate_url });
  await assert.rejects(service.click(categoryId), /Product not found/);
  const unsafe = fixture({ async recordClick() { return { affiliate_url: "javascript:alert(1)" }; } });
  await assert.rejects(unsafe.service.click(id), /invalid/);
});
test("category CRUD and analytics return repository data", async () => {
  const { service } = fixture();
  assert.equal((await service.createCategory({ name: "Sketchbooks" })).slug, "sketchbooks");
  assert.equal((await service.updateCategory(categoryId, { name: "Paper" })).name, "Paper");
  await service.deleteCategory(categoryId);
  assert.equal((await service.analytics()).total_products, 1);
});
test("controller returns proper HTTP response and does not forward arbitrary click URL", async () => {
  const { service } = fixture();
  const c = createAffiliateProductControllers(service);
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await c.click({ params: { id }, body: { affiliate_url: "https://evil.com/" } }, res);
  assert.equal(res.code, 200); assert.equal(res.body.data.affiliate_url, payload.affiliate_url);
  await c.detailPublic({ params: { id: "bad" } }, res);
  assert.equal(res.code, 400); assert.equal(res.body.success, false);
  await c.create({ body: payload, file, user: { id: 1 } }, res);
  assert.equal(res.code, 201);
});
test("repository public query filters both statuses and excludes private fields", async () => {
  const calls = [];
  const q = {
    select(...args) { calls.push(["select", ...args]); return this; },
    eq(...args) { calls.push(["eq", ...args]); return this; },
    order(...args) { calls.push(["order", ...args]); return this; },
    range(...args) { calls.push(["range", ...args]); return Promise.resolve({ data: [], count: 0 }); },
  };
  const repo = createAffiliateRepository({ from(table) { calls.push(["from", table]); return q; } });
  await repo.listProducts({ page: 1, count: 9 }, false);
  const fields = calls.find(c => c[0] === "select")[1];
  assert.ok(!fields.includes("affiliate_url") && !fields.includes("created_by") && !fields.includes("click_count"));
  assert.ok(fields.includes("!inner"));
  assert.ok(calls.some(c => JSON.stringify(c) === JSON.stringify(["eq","is_active",true])));
  assert.ok(calls.some(c => JSON.stringify(c) === JSON.stringify(["eq","category.is_active",true])));
  assert.deepEqual(calls.at(-1), ["range", 9, 17]);
});
test("repository increments click through atomic RPC", async () => {
  const repo = createAffiliateRepository({ async rpc(name, args) {
    assert.equal(name, "affiliate_record_click"); assert.deepEqual(args, { p_product_id: id });
    return { data: [{ affiliate_url: payload.affiliate_url }] };
  } });
  assert.equal((await repo.recordClick(id)).affiliate_url, payload.affiliate_url);
});

test("shared Supabase storage supports affiliate-product-images folder", async () => {
  const { uploadImage, deleteImage } = await import("../src/services/storage.service.js");
  process.env.SUPABASE_STORAGE_BUCKET = "artisticvicky-assets";
  const root = "https://example.supabase.co/storage/v1/object/public/artisticvicky-assets/";
  const calls = [];
  const fake = { storage: { from(bucket) {
    assert.equal(bucket, "artisticvicky-assets");
    return {
      async upload(key, body, options) { calls.push(key); assert.equal(options.upsert, false); return {}; },
      getPublicUrl(key) { return { data: { publicUrl: root + key } }; },
      async remove(keys) { calls.push(...keys); return {}; },
    };
  } } };
  const result = await uploadImage(fake, file, "affiliate-product-images");
  assert.ok(result.key.startsWith("affiliate-product-images/"));
  assert.equal(await deleteImage(fake, result.url, ["affiliate-product-images"]), true);
  assert.deepEqual(calls, [result.key, result.key]);
});
