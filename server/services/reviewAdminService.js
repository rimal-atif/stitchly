import mongoose from 'mongoose';
import Review from '../models/Review.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex } from '../utils/validators.js';
import { updateProductRating } from './reviewService.js';
import { audit, actorOf, auditFailures } from './auditService.js';

/*
 * Review moderation, independent of Express. Audit records name the product and the rating, never the customer or
 * the text of the review.
 */

/** query: { search, product, rating, status: approved|hidden, page, limit } */
export const listReviews = async (query = {}) => {
  const { search = '', product, rating, status } = query;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));

  const filter = {};
  if (product) {
    if (!mongoose.isValidObjectId(product)) throw new ApiError(400, 'Invalid product filter');
    filter.product = product;
  }
  if (rating) {
    const r = Number(rating);
    if (!Number.isInteger(r) || r < 1 || r > 5) throw new ApiError(400, 'Rating filter must be 1–5');
    filter.rating = r;
  }
  if (status === 'approved') filter.isApproved = true;
  if (status === 'hidden') filter.isApproved = false;

  // Search in the comment, the customer's name/email and the product's name
  if (search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim().slice(0, 100)), 'i');
    const [users, products] = await Promise.all([
      User.find({ $or: [{ name: regex }, { email: regex }] }).select('_id').lean(),
      Product.find({ name: regex }).select('_id').lean(),
    ]);
    filter.$or = [
      { comment: regex },
      { customer: { $in: users.map((u) => u._id) } },
      { product: { $in: products.map((p) => p._id) } },
    ];
  }

  const [reviews, total, counts] = await Promise.all([
    Review.find(filter)
      .populate('customer', 'name email')
      .populate('product', 'name images isActive')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Review.countDocuments(filter),
    Review.aggregate([{ $group: { _id: '$isApproved', count: { $sum: 1 } } }]),
  ]);

  const byStatus = Object.fromEntries(counts.map((c) => [c._id ? 'approved' : 'hidden', c.count]));
  return {
    reviews,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    counts: { approved: byStatus.approved || 0, hidden: byStatus.hidden || 0 },
  };
};

/** Products that have at least one review (for the filter dropdown) */
export const reviewedProducts = () =>
  Review.aggregate([
    { $group: { _id: '$product', count: { $sum: 1 } } },
    { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $project: { _id: '$product._id', name: '$product.name', count: 1 } },
    { $sort: { name: 1 } },
  ]);

const entryFor = (action, admin, review) => ({
  action,
  actor: actorOf(admin),
  targetType: 'review',
  targetId: review._id,
  targetLabel: review.product?.name || '',
});

/** One review with its product (for moderation); null when it does not exist. */
export const findReview = (id) => Review.findById(id).populate('product', 'name').lean();

/** Reviews whose id ends with these characters (the short number shown to the admin). */
export const findReviewsByShortId = (ending) =>
  /^[a-f\d]{6,23}$/i.test(ending) ? Review.find({ $expr: { $regexMatch: { input: { $toString: '$_id' }, regex: `${ending.toLowerCase()}$` } } }).limit(5).populate('product', 'name').lean() : Promise.resolve([]);

/**
 * Approves (shows) or hides a review and refreshes the product's public rating.
 * unchangedSince (optional): the review's updatedAt the admin decided on; refused (409 CHANGED) if it was edited since.
 */
export const setReviewStatus = async (id, admin, isApproved, { unchangedSince } = {}) => {
  if (typeof isApproved !== 'boolean') {
    throw new ApiError(400, 'isApproved must be true or false', { isApproved: 'isApproved must be true or false' });
  }
  return auditFailures(entryFor('review.status_changed', admin, { _id: id }), async () => {
    const before = await Review.findOneAndUpdate({ _id: id, ...(unchangedSince ? { updatedAt: unchangedSince } : {}) }, { isApproved }, { returnDocument: 'before' }).select('isApproved').lean();
    if (!before && unchangedSince && (await Review.exists({ _id: id }))) throw new ApiError(409, 'This review was changed in the meantime.', { code: 'CHANGED' });
    const review = before && (await Review.findById(id).populate('customer', 'name email').populate('product', 'name images isActive'));
    if (!review) throw new ApiError(404, 'Review not found');

    if (before.isApproved !== isApproved) {
      await audit({
        ...entryFor('review.status_changed', admin, review),
        summary: `${isApproved ? 'Approved' : 'Hidden'} (${review.rating}-star review)`,
        details: { changes: [{ field: 'isApproved', from: before.isApproved, to: isApproved }], rating: review.rating, product: review.product ? String(review.product._id) : null },
      });
    }
    if (review.product) await updateProductRating(review.product._id); // approved/hidden changes the public average
    return review;
  });
};

export const deleteReview = async (id, admin) => {
  const review = await Review.findById(id).populate('product', 'name').lean();
  if (!review) throw new ApiError(404, 'Review not found');
  await auditFailures(entryFor('review.deleted', admin, review), async () => {
    const { deletedCount } = await Review.deleteOne({ _id: id });
    if (!deletedCount) throw new ApiError(404, 'Review not found'); // another request deleted it a moment ago
    await audit({
      ...entryFor('review.deleted', admin, review),
      summary: `Deleted (${review.rating}-star review, ${review.isApproved ? 'approved' : 'hidden'})`,
      details: { rating: review.rating, isApproved: review.isApproved, product: review.product ? String(review.product._id) : null },
    });
  });
  if (review.product) await updateProductRating(review.product._id);
};
