import mongoose from 'mongoose';
import Review from '../models/Review.js';
import Product from '../models/Product.js';

/*
 * Rating statistics are always calculated from the real, APPROVED reviews in MongoDB.
 * The average and count are also stored on the product (ratingAverage / ratingCount)
 * so the shop can sort by "Highest rated" efficiently.
 */

// Average, count and 1–5 star distribution for one product
export const getRatingSummary = async (productId) => {
  const rows = await Review.aggregate([
    { $match: { product: new mongoose.Types.ObjectId(String(productId)), isApproved: true } },
    { $group: { _id: '$rating', count: { $sum: 1 } } },
  ]);

  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let total = 0;
  for (const row of rows) {
    distribution[row._id] = row.count;
    count += row.count;
    total += row._id * row.count;
  }

  return { average: count ? Math.round((total / count) * 10) / 10 : 0, count, distribution };
};

// Recalculate and save the product's rating summary — call after ANY review change
export const updateProductRating = async (productId) => {
  const { average, count } = await getRatingSummary(productId);
  await Product.updateOne({ _id: productId }, { $set: { ratingAverage: average, ratingCount: count } });
  return { average, count };
};

// Public, non-sensitive reviewer name: "Ayesha K."
export const displayName = (name = '') => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Customer';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
};

// Shape a review for the storefront (no email, no user id)
export const toPublicReview = (review, { isMine = false } = {}) => ({
  _id: review._id,
  rating: review.rating,
  comment: review.comment,
  reviewer: displayName(review.customer?.name),
  createdAt: review.createdAt,
  updatedAt: review.updatedAt,
  ...(isMine ? { isMine: true, isApproved: review.isApproved } : {}),
});
