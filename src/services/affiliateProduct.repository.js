import { AffiliateError } from "./affiliateProduct.validation.js";

const CATEGORY = "affiliate_product_categories";
const PRODUCT = "affiliate_products";
const CATEGORY_FIELDS = "id,name,slug,is_active,sort_order,created_at,updated_at";
const PUBLIC_FIELDS = "id,name,description,image_url,platform,category_id,is_active,is_featured,sort_order,created_at,updated_at";
const PRODUCT_FIELDS = PUBLIC_FIELDS + ",affiliate_url,click_count,created_by";
const selectProduct = (admin) => `${admin ? PRODUCT_FIELDS : PUBLIC_FIELDS},category:${CATEGORY}!inner(${CATEGORY_FIELDS})`;

function check(result) {
  if (result.error) {
    if (result.error.code === "23505") throw new AffiliateError(409, "A record with this value already exists");
    if (result.error.code === "23503") throw new AffiliateError(409, "Category does not exist or is still in use");
    throw result.error;
  }
  return result.data;
}
const paged = (result, options) => ({
  data: check(result), pagination: {
    page: options.page, count: options.count, total: result.count ?? 0,
    totalPages: Math.ceil((result.count ?? 0) / options.count),
  },
});

export function createAffiliateRepository(client) {
  return {
    async listProducts(options, admin) {
      let q = client.from(PRODUCT).select(selectProduct(admin), { count: "exact" });
      if (!admin) q = q.eq("is_active", true).eq("category.is_active", true);
      if (options.category_id) q = q.eq("category_id", options.category_id);
      if (options.category_slug) q = q.eq("category.slug", options.category_slug);
      if (options.featured !== undefined) q = q.eq("is_featured", options.featured);
      if (options.is_active !== undefined && admin) q = q.eq("is_active", options.is_active);
      if (options.search) q = q.ilike("name", `%${options.search.replace(/[%_*\\]/g, "\\$&")}%`);
      const from = options.page * options.count;
      return paged(await q.order("is_featured", { ascending: false })
        .order("sort_order").order("created_at", { ascending: false }).order("id")
        .range(from, from + options.count - 1), options);
    },
    async getProduct(id, admin) {
      let q = client.from(PRODUCT).select(selectProduct(admin)).eq("id", id);
      if (!admin) q = q.eq("is_active", true).eq("category.is_active", true);
      return check(await q.maybeSingle());
    },
    async createProduct(data) {
      return check(await client.from(PRODUCT).insert(data).select(selectProduct(true)).single());
    },
    async updateProduct(id, updatedAt, data) {
      return check(await client.from(PRODUCT).update(data).eq("id", id)
        .eq("updated_at", updatedAt).select(selectProduct(true)).maybeSingle());
    },
    async deleteProduct(id, updatedAt) {
      return check(await client.from(PRODUCT).delete().eq("id", id)
        .eq("updated_at", updatedAt).select("id").maybeSingle());
    },
    async listCategories(options, admin) {
      let q = client.from(CATEGORY).select(CATEGORY_FIELDS, { count: "exact" });
      if (!admin) q = q.eq("is_active", true);
      if (admin && options.is_active !== undefined) q = q.eq("is_active", options.is_active);
      if (options.search) q = q.ilike("name", `%${options.search.replace(/[%_*\\]/g, "\\$&")}%`);
      const from = options.page * options.count;
      return paged(await q.order("sort_order").order("name").order("id")
        .range(from, from + options.count - 1), options);
    },
    async getCategory(id) {
      return check(await client.from(CATEGORY).select(CATEGORY_FIELDS).eq("id", id).maybeSingle());
    },
    async createCategory(data) {
      return check(await client.from(CATEGORY).insert(data).select(CATEGORY_FIELDS).single());
    },
    async updateCategory(id, data) {
      return check(await client.from(CATEGORY).update(data).eq("id", id).select(CATEGORY_FIELDS).maybeSingle());
    },
    async deleteCategory(id) {
      return check(await client.from(CATEGORY).delete().eq("id", id).select("id").maybeSingle());
    },
    async recordClick(id) {
      const rows = check(await client.rpc("affiliate_record_click", { p_product_id: id }));
      return rows?.[0] ?? null;
    },
    async analytics() {
      return check(await client.rpc("affiliate_product_analytics"));
    },
  };
}
