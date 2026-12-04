import { ProductModel } from "../products/product.model";
import { CategoryModel } from "../categories/category.model";
import { SubCategoryModel } from "../subCategories/subCategory.model";
import { ProductVisibilityModel } from "../productVisibility/productVisibility.model";
import { websiteProductSearchIndex } from "../products/productSearchIndex";
import { publicSkuPattern } from "../products/publicIdentity";
import type { ProductEntity } from "../products/product.types";
import { CatalogQuery } from "./catalog.dto";
import { catalogPhotoSources, publicDetail, publicSummary } from "./publicProduct";
import { collectCatalogFacets } from "./catalogFacets";

type PublicProductRecord = Omit<ProductEntity, "databaseId"> & { _id?: unknown };

const published = {
  publicSku: { $type: "string" as const }, publicName: { $type: "string" as const }, publicSlug: { $type: "string" as const }
};

const summaryProjection = {
  _id: 0, id: 1, publicSlug: 1, publicSku: 1, publicName: 1, sku: 1, name: 1, categoryIds: 1, subcategoryIds: 1,
  featured: 1, isHot: 1, availability: 1, images: { $slice: 1 }
};

const facetProjection = {
  _id: 0, id: 1,
  additionalAttributes: 1, "specifications.attributes": 1,
  "variants.options.attributeCode": 1, "variants.options.attribute": 1, "variants.options.value": 1,
};

/** Only reads existing collections. No saves, upserts, seeds or index creation. */
export class WebsiteCatalogRepository {
  private async hiddenSkus(): Promise<string[]> {
    return ProductVisibilityModel.distinct("sku", { isVisible: false });
  }

  async categories() {
    const hidden = await this.hiddenSkus();
    const [categories, counts] = await Promise.all([
      CategoryModel.find({}, { _id: 0 }).sort({ sortOrder: 1, id: 1 }).lean(),
      ProductModel.aggregate<{ _id: string; count: number }>([
        { $match: { ...published, sku: { $nin: hidden } } },
        { $unwind: "$categoryIds" },
        { $group: { _id: "$categoryIds", count: { $sum: 1 } } }
      ])
    ]);
    const byId = new Map(counts.map(item => [item._id, item.count]));
    return categories.map(category => ({ ...category, productCount: byId.get(category.id) ?? 0 }));
  }

  async subcategories(category?: string) {
    const hidden = await this.hiddenSkus();
    const [subcategories, counts] = await Promise.all([
      SubCategoryModel.find(category ? { categoryId: category } : {}, { _id: 0 })
        .sort({ sortOrder: 1, id: 1 }).lean(),
      ProductModel.aggregate<{ _id: string; count: number }>([
        { $match: { ...published, sku: { $nin: hidden }, ...(category ? { categoryIds: category } : {}) } },
        { $unwind: "$subcategoryIds" },
        { $group: { _id: "$subcategoryIds", count: { $sum: 1 } } }
      ])
    ]);
    const byId = new Map(counts.map(item => [item._id, item.count]));
    return subcategories.map(subcategory => ({ ...subcategory, productCount: byId.get(subcategory.id) ?? 0 }));
  }

  async products(query: CatalogQuery) {
    const hidden = await this.hiddenSkus();
    const filter: Record<string, unknown> = {
      ...published,
      sku: { $nin: hidden },
      ...(query.category ? { categoryIds: query.category } : {}),
      ...(query.subcategory ? { subcategoryIds: query.subcategory } : {}),
      ...(query.featured !== undefined ? { featured: query.featured } : {}),
      ...(query.isHot !== undefined ? { isHot: query.isHot ? true : { $ne: true } } : {})
    };
    let rankedIds: string[] | undefined;
    if (query.search) {
      const matches = await websiteProductSearchIndex.search(query.search, query.category);
      rankedIds = matches
        .filter(({ product }) => !query.subcategory || product.subcategoryIds.includes(query.subcategory))
        .map(({ product }) => product.id);
      filter.id = { $in: rankedIds };
    }
    const hasAttributeFilters = Boolean(query.colors?.length || query.capacities?.length);
    const useFacets = query.facets || hasAttributeFilters;
    const selection = useFacets
      ? collectCatalogFacets(await ProductModel.find(filter, facetProjection).lean(), query)
      : undefined;
    if (selection && hasAttributeFilters) filter.id = { $in: selection.ids };
    const projection = query.view === "detail" ? undefined : summaryProjection;
    const total = selection?.ids.length ?? await ProductModel.countDocuments(filter);
    const skip = (query.page - 1) * query.limit;
    let documents: PublicProductRecord[];
    if (total === 0 && selection) {
      documents = [];
    } else if (rankedIds && query.sort === "relevance") {
      // Apply visibility/featured filtering before pagination to keep totals and pages consistent.
      const eligible = selection ? selection.ids.map(id => ({ id })) : await ProductModel.find(filter, { _id: 0, id: 1 }).lean();
      const eligibleIds = new Set(eligible.map(item => item.id));
      const pageIds = rankedIds.filter(id => eligibleIds.has(id)).slice(skip, skip + query.limit);
      const page = await ProductModel.find({ id: { $in: pageIds } }, projection).lean<PublicProductRecord[]>();
      const byId = new Map(page.map(item => [item.id, item]));
      documents = pageIds.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
    } else {
      const sort: Record<string, 1 | -1> = query.sort === "name-desc" ? { publicName: -1, id: 1 }
        : query.sort === "sku" ? { publicSku: 1, id: 1 }
        : query.sort === "name-asc" ? { publicName: 1, id: 1 }
        : { featured: -1, publicName: 1, id: 1 };
      // Sort only identifiers and small fields. Full variant/image documents exceed
      // MongoDB's in-memory sort budget when requesting the final catalog pages.
      const page = await ProductModel.aggregate<{ id: string }>([
        { $match: filter },
        { $project: { _id: 0, id: 1, publicSku: 1, publicName: 1, featured: 1 } },
        { $sort: sort }, { $skip: skip }, { $limit: query.limit }
      ]);
      const pageIds = page.map(item => item.id);
      const results = await ProductModel.find({ id: { $in: pageIds } }, projection).lean<PublicProductRecord[]>();
      const byId = new Map(results.map(item => [item.id, item]));
      documents = pageIds.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
    }
    const totalPages = Math.ceil(total / query.limit);
    return {
      items: documents.map(document => query.view === "detail" ? publicDetail(document) : publicSummary(document)),
      ...(selection ? { facets: selection.facets } : {}),
      pagination: { page: query.page, limit: query.limit, total, totalPages, hasNextPage: query.page < totalPages }
    };
  }

  async product(id: string) {
    const hidden = await this.hiddenSkus();
    const identity = publicSkuPattern.test(id.toUpperCase()) ? { publicSku: id.toUpperCase() } : { id };
    const document = await ProductModel.findOne({ ...published, ...identity, sku: { $nin: hidden } }).lean();
    return document ? publicDetail(document) : null;
  }

  async productBySlug(slug: string) {
    const hidden = await this.hiddenSkus();
    const document = await ProductModel.findOne({ ...published, $or: [{ publicSlug: slug }, { slug }], sku: { $nin: hidden } }).lean();
    return document ? publicDetail(document) : null;
  }

  async legacyProductSlug(reference: string) {
    const hidden = await this.hiddenSkus();
    const product = await ProductModel.findOne({
      ...published, $or: [{ id: reference }, { slug: reference }], sku: { $nin: hidden }
    }, { publicSlug: 1 }).lean();
    return product?.publicSlug;
  }

  async photo(sku: string, slot: string, thumbnail: boolean) {
    const hidden = await this.hiddenSkus();
    const product = await ProductModel.findOne({ publicSku: sku, sku: { $nin: hidden } }, { images: 1, "variants.images": 1 }).lean();
    if (!product) return [];
    const [first, second] = slot.split("-").map(Number);
    const image = second === undefined ? product.images?.[first] : product.variants?.[first]?.images?.[second];
    const sources = [...catalogPhotoSources(image, thumbnail)];
    if (slot === "0" && image) {
      // Keep a catalog card usable if the provider has removed its cover photo.
      for (const alternative of product.images.slice(1, 4)) {
        const source = catalogPhotoSources(alternative, thumbnail).next().value;
        if (source && !sources.some(candidate => candidate.href === source.href)) sources.push(source);
      }
    }
    return sources;
  }
}
