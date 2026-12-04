import { CategoryModel } from "../categories/category.model";
import { ProductModel } from "../products/product.model";
import { ProductVisibilityModel } from "../productVisibility/productVisibility.model";
import { SitemapData } from "./seo.types";

type SitemapProduct = {
  publicSlug: string;
  source?: { extractedAt?: string };
};

type SitemapCategory = {
  slug: string;
  source?: { extractedAt?: string };
};

export class SeoRepository {
  async sitemapData(): Promise<SitemapData> {
    const hidden = await ProductVisibilityModel.distinct("sku", { isVisible: false });
    const [products, categories] = await Promise.all([
      ProductModel.find({ publicSlug: { $type: "string" }, sku: { $nin: hidden } }, { _id: 0, publicSlug: 1, "source.extractedAt": 1 }).lean(),
      CategoryModel.find({}, { _id: 0, slug: 1, "source.extractedAt": 1 }).lean()
    ]);

    return {
      products: (products as unknown as SitemapProduct[]).map((product) => ({
        slug: product.publicSlug,
        lastModified: product.source?.extractedAt
      })),
      categories: (categories as unknown as SitemapCategory[]).map((category) => ({
        slug: category.slug,
        lastModified: category.source?.extractedAt
      }))
    };
  }
}
