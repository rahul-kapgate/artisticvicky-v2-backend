import { AffiliateError } from "../services/affiliateProduct.validation.js";

export function createAffiliateProductControllers(service) {
  const handle = (action, status = 200, message) => async (req, res) => {
    try {
      const result = await action(req);
      const payload = result?.pagination ? result : result === undefined ? {} : { data: result };
      return res.status(status).json({ success: true, ...(message ? { message } : {}), ...payload });
    } catch (error) {
      if (error instanceof AffiliateError) return res.status(error.status).json({ success: false, message: error.message });
      console.error("Affiliate API failed:", error?.code || error?.message);
      return res.status(500).json({ success: false, message: "Internal server error" });
    }
  };
  return {
    listPublic: handle(req => service.listProducts(req.query)),
    detailPublic: handle(req => service.getProduct(req.params.id)),
    categoriesPublic: handle(req => service.listCategories(req.query)),
    click: handle(req => service.click(req.params.id)),
    listAdmin: handle(req => service.listProducts(req.query, true)),
    detailAdmin: handle(req => service.getProduct(req.params.id, true)),
    create: handle(req => service.createProduct(req.body, req.file, req.user?.id), 201, "Product created"),
    update: handle(req => service.updateProduct(req.params.id, req.body, req.file), 200, "Product updated"),
    status: handle(req => service.setProductStatus(req.params.id, req.body), 200, "Product status updated"),
    remove: handle(req => service.deleteProduct(req.params.id), 200, "Product deleted"),
    categoriesAdmin: handle(req => service.listCategories(req.query, true)),
    categoryCreate: handle(req => service.createCategory(req.body), 201, "Category created"),
    categoryUpdate: handle(req => service.updateCategory(req.params.id, req.body), 200, "Category updated"),
    categoryRemove: handle(req => service.deleteCategory(req.params.id), 200, "Category deleted"),
    analytics: handle(() => service.analytics()),
  };
}
