import mongoose from 'mongoose';
import WishlistItem from '../models/WishlistItem.js';
import ApiError from '../utils/ApiError.js';
import { findVisibleProduct, getVisibleCategories, toPublicProduct } from '../services/catalogService.js';
import { sellingPrice } from '../utils/pricing.js';

/*
 * Wishlist — customers only (enforced in routes/wishlistRoutes.js).
 * Every query is filtered by req.user._id, so a customer can only ever see or change their own items.
 */

const checkProductId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, 'Invalid product id');
};

// GET /api/wishlist
// Products that were later hidden by the admin stay in the list but are marked unavailable,
// so the customer understands why and can remove them.
export const getWishlist = async (req, res) => {
  const [items, visible] = await Promise.all([
    WishlistItem.find({ customer: req.user._id })
      .sort({ createdAt: -1 })
      .populate({ path: 'product', populate: { path: 'category', select: 'name' } })
      .lean(),
    getVisibleCategories(),
  ]);
  const visibleIds = new Set(visible.map((c) => c._id.toString()));

  const list = items
    .filter((item) => item.product) // product was deleted
    .map((item) => {
      const p = item.product;
      const available = p.isActive && p.category && visibleIds.has(p.category._id.toString());
      return {
        addedAt: item.createdAt,
        available,
        product: available
          ? toPublicProduct(p)
          : { _id: p._id, name: p.name, images: p.images.slice(0, 1), price: sellingPrice(p) },
      };
    });

  res.json({ success: true, count: list.length, items: list });
};

// GET /api/wishlist/ids — just the product ids (used to show filled hearts on product cards)
export const getWishlistIds = async (req, res) => {
  const items = await WishlistItem.find({ customer: req.user._id }).select('product').lean();
  res.json({ success: true, productIds: items.map((i) => i.product) });
};

// GET /api/wishlist/check/:productId
export const checkWishlist = async (req, res) => {
  checkProductId(req.params.productId);
  const exists = await WishlistItem.exists({ customer: req.user._id, product: req.params.productId });
  res.json({ success: true, inWishlist: Boolean(exists) });
};

// POST /api/wishlist  body: { productId }
export const addToWishlist = async (req, res) => {
  const productId = req.body?.productId;
  checkProductId(productId);

  const product = await findVisibleProduct(productId);
  if (!product) throw new ApiError(404, 'This product is not available');

  try {
    await WishlistItem.create({ customer: req.user._id, product: product._id });
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'This product is already in your wishlist');
    throw error;
  }

  const count = await WishlistItem.countDocuments({ customer: req.user._id });
  res.status(201).json({ success: true, message: 'Added to your wishlist', count });
};

// DELETE /api/wishlist/:productId
export const removeFromWishlist = async (req, res) => {
  checkProductId(req.params.productId);
  const result = await WishlistItem.deleteOne({ customer: req.user._id, product: req.params.productId });
  if (!result.deletedCount) throw new ApiError(404, 'This product is not in your wishlist');
  const count = await WishlistItem.countDocuments({ customer: req.user._id });
  res.json({ success: true, message: 'Removed from your wishlist', count });
};

// DELETE /api/wishlist — remove everything
export const clearWishlist = async (req, res) => {
  const result = await WishlistItem.deleteMany({ customer: req.user._id });
  res.json({ success: true, message: 'Your wishlist has been cleared', removed: result.deletedCount });
};
