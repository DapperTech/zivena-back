import { sendCatalogPhoto } from "./referencePhoto";
import { Router } from "express";
import { validate } from "../../middlewares/validate";
import { sendSuccess } from "../../shared/http/response";
import { NotFoundAppError } from "../../shared/errors/AppError";
import {
  catalogQuerySchema, catalogRequestSchema, catalogIdRequestSchema,
  catalogSlugRequestSchema, subcategoriesRequestSchema
} from "./catalog.dto";
import { WebsiteCatalogRepository } from "./catalog.repository";
import { publicSkuPattern } from "../products/publicIdentity";

export const createLegacyProductRedirectRoutes = (repository = new WebsiteCatalogRepository()): Router => {
  const router = Router();
  router.get("/producto/:reference", async (req, res, next) => {
    const reference = String(req.params.reference);
    if (!/^[a-z0-9_-]{1,360}$/i.test(reference)) return next();
    const slug = await repository.legacyProductSlug(reference);
    const query = req.originalUrl.indexOf("?");
    if (slug) {
      res.redirect(301, "/producto/" + encodeURIComponent(slug) + "/" + (query >= 0 ? req.originalUrl.slice(query) : ""));
      return;
    }
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(reference) && await repository.productBySlug(reference)) {
      res.setHeader("Cache-Control", "no-store");
      res.redirect(302, "/ficha-catalogo/?producto=" + encodeURIComponent(reference));
      return;
    }
    next();
  });
  return router;
};

/** Public website API v2: GET routes only, independent from panel API v1. */
export const createWebsiteCatalogRoutes = (
  repository = new WebsiteCatalogRepository()
): Router => {
  const router = Router();

  router.get("/images/:sku/:slot", async (req, res) => {
    const { sku, slot } = req.params;
    if (!publicSkuPattern.test(sku) || !/^\d{1,4}(?:-\d{1,4})?$/.test(slot)) {
      throw new NotFoundAppError("Photo not found");
    }
    const sources = await repository.photo(sku, slot, req.query.thumbnail === "1");
    if (!sources.length) throw new NotFoundAppError("Photo not found");
    await sendCatalogPhoto(sources, res);
  });
  router.get("/categories", async (_req, res) => {
    sendSuccess(res, await repository.categories());
  });
  router.get("/subcategories", validate(subcategoriesRequestSchema), async (req, res) => {
    const { query } = subcategoriesRequestSchema.parse({ query: req.query, params: {}, body: {} });
    sendSuccess(res, await repository.subcategories(query.category));
  });
  router.get("/products", validate(catalogRequestSchema), async (req, res) => {
    sendSuccess(res, await repository.products(catalogQuerySchema.parse(req.query)));
  });
  // Register before /products/:id so "hot" is never interpreted as a product ID.
  router.get("/products/hot", validate(catalogRequestSchema), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    sendSuccess(res, await repository.products({ ...catalogQuerySchema.parse(req.query), isHot: true }));
  });
  router.get("/products/slug/:slug", validate(catalogSlugRequestSchema), async (req, res) => {
    const product = await repository.productBySlug(String(req.params.slug));
    if (!product) throw new NotFoundAppError("Product not found");
    sendSuccess(res, product);
  });
  router.get("/products/:id", validate(catalogIdRequestSchema), async (req, res) => {
    const product = await repository.product(String(req.params.id));
    if (!product) throw new NotFoundAppError("Product not found");
    sendSuccess(res, product);
  });

  return router;
};

export const websiteCatalogRoutes = createWebsiteCatalogRoutes();
