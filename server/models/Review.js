import mongoose from 'mongoose';

const reviewSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    rating: {
      type: Number,
      required: [true, 'Rating is required'],
      min: [1, 'Rating must be between 1 and 5'],
      max: [5, 'Rating must be between 1 and 5'],
      validate: { validator: Number.isInteger, message: 'Rating must be a whole number' },
    },
    comment: { type: String, trim: true, default: '', maxlength: 1000 },
    // Moderation: only approved reviews are shown publicly and counted in ratings.
    // New reviews are approved automatically unless REVIEWS_REQUIRE_APPROVAL=true (see config/reviews.js);
    // the admin can hide (unapprove) or re-approve any review.
    isApproved: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// One review per customer per product
reviewSchema.index({ customer: 1, product: 1 }, { unique: true });
// Fast lookups for a product's public reviews and for the admin list
reviewSchema.index({ product: 1, isApproved: 1, createdAt: -1 });
reviewSchema.index({ createdAt: -1 });

const Review = mongoose.model('Review', reviewSchema);
export default Review;
