import mongoose from 'mongoose';
import Review from '../models/Review.js';
import ApiError from '../utils/ApiError.js';
import { validateReviewInput } from '../utils/validators.js';
import { findVisibleProduct } from '../services/catalogService.js';
import { getRatingSummary, toPublicReview, updateProductRating } from '../services/reviewService.js';
import { REVIEW_COMMENT_MAX, REVIEW_COMMENT_MIN, REVIEWS_REQUIRE_APPROVAL } from '../config/reviews.js';

const LIMITS = { min: REVIEW_COMMENT_MIN, max: REVIEW_COMMENT_MAX };

const REVIEW_SORTS = {
  newest: { createdAt: -1 },
  highest: { rating: -1, createdAt: -1 },
  lowest: { rating: 1, createdAt: -1 },
};

// GET /api/store/products/:id/reviews?page=&limit=&sort=newest|highest|lowest
// Public. Only approved reviews are listed. A logged-in customer also receives their own review
// (even if it is waiting for approval or hidden) as "myReview".
export const getProductReviews = async (req, res) => {
  const product = await findVisibleProduct(req.params.id);
  if (!product) throw new ApiError(404, 'Product not found');

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 5));
  const filter = { product: product._id, isApproved: true };

  const [reviews, total, summary, mine] = await Promise.all([
    Review.find(filter)
      .populate('customer', 'name')
      .sort(REVIEW_SORTS[req.query.sort] || REVIEW_SORTS.newest)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Review.countDocuments(filter),
    getRatingSummary(product._id),
    req.user?.role === 'customer'
      ? Review.findOne({ product: product._id, customer: req.user._id }).populate('customer', 'name').lean()
      : null,
  ]);

  res.json({
    success: true,
    summary,
    reviews: reviews.map((r) => toPublicReview(r, { isMine: mine?._id.equals(r._id) })),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    myReview: mine ? toPublicReview(mine, { isMine: true }) : null,
    requiresApproval: REVIEWS_REQUIRE_APPROVAL,
  });
};

// POST /api/store/products/:id/reviews  (customers only)
export const createReview = async (req, res) => {
  const product = await findVisibleProduct(req.params.id);
  if (!product) throw new ApiError(404, 'Product not found');

  const { errors, data } = validateReviewInput(req.body, LIMITS);
  if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);

  if (await Review.exists({ product: product._id, customer: req.user._id })) {
    throw new ApiError(409, 'You have already reviewed this product — you can edit your existing review instead');
  }

  const review = await Review.create({
    product: product._id,
    customer: req.user._id,
    rating: data.rating,
    comment: data.comment,
    isApproved: !REVIEWS_REQUIRE_APPROVAL,
  });
  await updateProductRating(product._id);
  await review.populate('customer', 'name');

  res.status(201).json({
    success: true,
    message: review.isApproved ? 'Thank you! Your review has been published.' : 'Thank you! Your review will appear once it is approved.',
    review: toPublicReview(review, { isMine: true }),
  });
};

// Loads a review that belongs to the logged-in customer (404 for anything else, so ids of other people's reviews reveal nothing)
const findOwnReview = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, 'Invalid review id');
  const review = await Review.findById(req.params.id);
  if (!review) throw new ApiError(404, 'Review not found');
  if (!review.customer.equals(req.user._id)) throw new ApiError(403, 'You can only change your own reviews');
  return review;
};

// PUT /api/reviews/:id  (customers only, own review)
export const updateReview = async (req, res) => {
  const review = await findOwnReview(req);

  const { errors, data } = validateReviewInput(req.body, LIMITS);
  if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);

  review.rating = data.rating;
  review.comment = data.comment;
  // With approval required, an edited review goes back to the moderation queue.
  // Otherwise the current status is kept (a review hidden by the admin stays hidden).
  if (REVIEWS_REQUIRE_APPROVAL) review.isApproved = false;
  await review.save();
  await updateProductRating(review.product);
  await review.populate('customer', 'name');

  res.json({ success: true, message: 'Your review has been updated', review: toPublicReview(review, { isMine: true }) });
};

// DELETE /api/reviews/:id  (customers only, own review)
export const deleteReview = async (req, res) => {
  const review = await findOwnReview(req);
  await review.deleteOne();
  await updateProductRating(review.product);
  res.json({ success: true, message: 'Your review has been deleted' });
};
