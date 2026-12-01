import mongoose from 'mongoose';
import Review from '../models/Review.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex } from '../utils/validators.js';
import { updateProductRating } from '../services/reviewService.js';

// GET /api/admin/reviews?search=&product=&rating=&status=approved|hidden&page=&limit=
export const getAdminReviews = async (req, res) => {
  const { search = '', product, rating, status } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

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
  res.json({
    success: true,
    reviews,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    counts: { approved: byStatus.approved || 0, hidden: byStatus.hidden || 0 },
  });
};

// GET /api/admin/reviews/products — products that have at least one review (for the filter dropdown)
export const getReviewedProducts = async (req, res) => {
  const rows = await Review.aggregate([
    { $group: { _id: '$product', count: { $sum: 1 } } },
    { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $project: { _id: '$product._id', name: '$product.name', count: 1 } },
    { $sort: { name: 1 } },
  ]);
  res.json({ success: true, products: rows });
};

// PATCH /api/admin/reviews/:id/status  body: { isApproved: true|false }
export const setReviewStatus = async (req, res) => {
  if (typeof req.body?.isApproved !== 'boolean') {
    throw new ApiError(400, 'isApproved must be true or false', { isApproved: 'isApproved must be true or false' });
  }
  const review = await Review.findByIdAndUpdate(req.params.id, { isApproved: req.body.isApproved }, { returnDocument: 'after' })
    .populate('customer', 'name email')
    .populate('product', 'name images isActive');
  if (!review) throw new ApiError(404, 'Review not found');

  await updateProductRating(review.product._id); // approved/hidden changes the public average
  res.json({ success: true, message: review.isApproved ? 'Review approved' : 'Review hidden', review });
};

// DELETE /api/admin/reviews/:id
export const deleteAdminReview = async (req, res) => {
  const review = await Review.findById(req.params.id);
  if (!review) throw new ApiError(404, 'Review not found');
  await review.deleteOne();
  await updateProductRating(review.product);
  res.json({ success: true, message: 'Review deleted' });
};
