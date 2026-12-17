import mongoose from 'mongoose';
import Category from '../models/Category.js';
import Product from '../models/Product.js';
import { publicPriceFields } from '../utils/pricing.js';

/*
 * Shared rules for what customers are allowed to see.
 * A product is visible when it is active AND its category (and every parent category) is active.
 * Used by the public store API, the wishlist and reviews.
 */

export const LOW_STOCK_THRESHOLD = 5;

export const stockStatus = (stock) => {
  if (stock <= 0) return 'out_of_stock';
  if (stock <= LOW_STOCK_THRESHOLD) return 'low_stock';
  return 'in_stock';
};

// Shape a product for customers — admin-only fields (isActive, updatedAt, …) are never included
export const toPublicProduct = (p, { withDetails = false } = {}) => ({
  _id: p._id,
  name: p.name,
  ...publicPriceFields(p), // price = what the customer pays (sale price when on sale), originalPrice, onSale
  images: p.images,
  category: p.category
    ? {
        _id: p.category._id,
        name: p.category.name,
        // parent (e.g. Eastern Wear) when the caller loaded it
        ...(p.category.parentCategory?.name ? { parent: { _id: p.category.parentCategory._id, name: p.category.parentCategory.name } } : {}),
      }
    : null,
  productType: p.productType,
  sizes: p.sizes,
  colors: p.colors,
  fabric: p.fabric,
  occasions: p.occasions || [],
  seasons: p.seasons || [],
  styles: p.styles || [],
  stock: p.stock,
  stockStatus: stockStatus(p.stock),
  isFeatured: p.isFeatured,
  isNewArrival: p.isNewArrival,
  ratingAverage: p.ratingAverage || 0,
  ratingCount: p.ratingCount || 0,
  createdAt: p.createdAt,
  ...(withDetails ? { description: p.description } : {}),
});

// Those of ALL given categories that customers may see (active, with active parents)
export const visibleCategories = (all) => {
  const byId = new Map(all.map((c) => [c._id.toString(), c]));

  const isVisible = (cat, depth = 0) => {
    if (!cat.isActive) return false;
    if (!cat.parentCategory) return true;
    const parent = byId.get(cat.parentCategory.toString());
    return Boolean(parent) && depth < 10 && isVisible(parent, depth + 1);
  };

  return all.filter((c) => isVisible(c));
};
export const getVisibleCategories = async () => visibleCategories(await Category.find().select('name description image parentCategory isActive').lean());

// The category itself plus every visible subcategory below it
export const withDescendants = (rootIds, categories) => {
  const ids = new Set([].concat(rootIds).map(String));
  let added = true;
  while (added) {
    added = false;
    for (const c of categories) {
      const parentId = c.parentCategory?.toString();
      const id = c._id.toString();
      if (parentId && ids.has(parentId) && !ids.has(id)) {
        ids.add(id);
        added = true;
      }
    }
  }
  return [...ids];
};

// Returns the product (lean, category populated) if a customer may see it, otherwise null
export const findVisibleProduct = async (id) => {
  if (!mongoose.isValidObjectId(id)) return null;
  const product = await Product.findOne({ _id: id, isActive: true })
    .populate({ path: 'category', select: 'name parentCategory', populate: { path: 'parentCategory', select: 'name' } })
    .lean();
  if (!product?.category) return null;
  const visibleIds = (await getVisibleCategories()).map((c) => c._id.toString());
  return visibleIds.includes(product.category._id.toString()) ? product : null;
};
