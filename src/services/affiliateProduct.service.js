import { randomUUID } from "node:crypto";
import {
  AffiliateError, validateId, productInput, categoryInput, statusInput,
  listInput, validateImage, validateAffiliateUrl,
} from "./affiliateProduct.validation.js";

const notFound = (type) => { throw new AffiliateError(404, `${type} not found`); };
const conflict = () => { throw new AffiliateError(409, "Product changed; reload and try again"); };
const assertFields = (data) => {
  if (!Object.keys(data).length) throw new AffiliateError(400, "No fields provided to update");
};

export function createAffiliateProductService(repo, images, logger = console) {
  async function getProduct(id, admin = false) {
    const product = await repo.getProduct(validateId(id), admin);
    if (!product) notFound("Product");
    return product;
  }

  async function ensureCategory(id) {
    if (!(await repo.getCategory(id))) notFound("Category");
  }

  async function cleanup(url) {
    if (!url) return;
    try { await images.remove(url); }
    catch (err) { logger.error("Affiliate image cleanup failed", err.message); }
  }

  // On unclassified transport failures, retain the newly uploaded image:
  // the database update might have committed even if its response was lost.
  // Explicit SQL constraint rejection or optimistic-lock conflict is safe.
  async function cleanupRejected(url, err) {
    if (err instanceof AffiliateError && err.status === 409 ||
        typeof err?.code === "string" && /^(22|23)/.test(err.code)) {
      await cleanup(url);
    }
  }

  return {
    async listProducts(query, admin = false) { return repo.listProducts(listInput(query, admin), admin); },
    getProduct,
    async createProduct(body, file, adminId) {
      const data = productInput(body, true);
      if (adminId == null || !String(adminId).trim() || String(adminId).length > 128) {
        throw new AffiliateError(401, "Missing admin identity");
      }
      const validatedFile = validateImage(file);
      await ensureCategory(data.category_id);
      const uploaded = await images.upload(validatedFile);
      try {
        return await repo.createProduct({
          ...data, id: randomUUID(), image_url: uploaded.url, created_by: String(adminId),
        });
      } catch (err) { await cleanupRejected(uploaded.url, err); throw err; }
    },
    async updateProduct(id, body, file) {
      const data = productInput(body ?? {});
      if (!file) assertFields(data);
      const current = await getProduct(id, true);
      if (data.category_id) await ensureCategory(data.category_id);
      let uploaded;
      if (file) {
        uploaded = await images.upload(validateImage(file));
        data.image_url = uploaded.url;
      }
      let updated;
      try {
        updated = await repo.updateProduct(current.id, current.updated_at, data);
        if (!updated) conflict();
      } catch (err) { await cleanupRejected(uploaded?.url, err); throw err; }
      if (uploaded) await cleanup(current.image_url);
      return updated;
    },
    async setProductStatus(id, body) {
      const data = statusInput(body);
      const current = await getProduct(id, true);
      const updated = await repo.updateProduct(current.id, current.updated_at, data);
      if (!updated) conflict();
      return updated;
    },
    async deleteProduct(id) {
      const current = await getProduct(id, true);
      if (!(await repo.deleteProduct(current.id, current.updated_at))) conflict();
      await cleanup(current.image_url);
    },
    async listCategories(query, admin = false) {
      return repo.listCategories(listInput({ count: "100", ...query }, admin), admin);
    },
    async createCategory(body) { return repo.createCategory(categoryInput(body, true)); },
    async updateCategory(id, body) {
      const data = categoryInput(body);
      assertFields(data);
      const result = await repo.updateCategory(validateId(id), data);
      if (!result) notFound("Category");
      return result;
    },
    async deleteCategory(id) {
      if (!(await repo.deleteCategory(validateId(id)))) notFound("Category");
    },
    async click(id) {
      const result = await repo.recordClick(validateId(id));
      if (!result) notFound("Product");
      try { return { affiliate_url: validateAffiliateUrl(result.affiliate_url) }; }
      catch { throw new AffiliateError(500, "Stored affiliate URL is invalid"); }
    },
    async analytics() { return repo.analytics(); },
  };
}
