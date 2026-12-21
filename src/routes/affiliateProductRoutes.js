import express from "express";
import multer from "multer";
import { supabase } from "../config/supabaseClient.js";
import { verifyToken } from "../middlewares/authMiddleware.js";
import { isAdmin } from "../middlewares/roleMiddleware.js";
import { uploadImage, deleteImage } from "../services/storage.service.js";
import { createAffiliateRepository } from "../services/affiliateProduct.repository.js";
import { createAffiliateProductService } from "../services/affiliateProduct.service.js";
import { createAffiliateProductControllers } from "../controllers/affiliateProductController.js";

const folder = "affiliate-product-images";
const service = createAffiliateProductService(createAffiliateRepository(supabase), {
  upload: file => uploadImage(supabase, file, folder),
  remove: url => deleteImage(supabase, url, [folder]),
});
const c = createAffiliateProductControllers(service);

const multerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 12, fieldSize: 16 * 1024, parts: 14 },
}).single("file");

const upload = (req, res, next) => multerUpload(req, res, error => {
  if (!error) return next();
  return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
    success: false, message: error.code === "LIMIT_FILE_SIZE" ? "Image must be at most 5 MB" : "Invalid image upload",
  });
});

const publicRouter = express.Router();
publicRouter.get("/", c.listPublic);
publicRouter.get("/categories", c.categoriesPublic);
publicRouter.get("/:id", c.detailPublic);
publicRouter.post("/:id/click", c.click);

const adminRouter = express.Router();
adminRouter.use(verifyToken, isAdmin);
adminRouter.get("/", c.listAdmin);
adminRouter.get("/analytics", c.analytics);
adminRouter.get("/categories", c.categoriesAdmin);
adminRouter.post("/categories", c.categoryCreate);
adminRouter.put("/categories/:id", c.categoryUpdate);
adminRouter.delete("/categories/:id", c.categoryRemove);
adminRouter.get("/:id", c.detailAdmin);
adminRouter.post("/", upload, c.create);
adminRouter.put("/:id", upload, c.update);
adminRouter.patch("/:id/status", c.status);
adminRouter.delete("/:id", c.remove);

export { publicRouter, adminRouter };
