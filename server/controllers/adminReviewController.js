import * as reviews from '../services/reviewAdminService.js';

/*
 * Review moderation — mounted at /api/admin/reviews (admin token required, see adminRoutes.js).
 * Rules and database work: services/reviewAdminService.js.
 */

// GET /api/admin/reviews?search=&product=&rating=&status=approved|hidden&page=&limit=
export const getAdminReviews = async (req, res) => {
  res.json({ success: true, ...(await reviews.listReviews(req.query)) });
};

// GET /api/admin/reviews/products — products that have at least one review (for the filter dropdown)
export const getReviewedProducts = async (req, res) => {
  res.json({ success: true, products: await reviews.reviewedProducts() });
};

// PATCH /api/admin/reviews/:id/status  body: { isApproved: true|false }
export const setReviewStatus = async (req, res) => {
  const review = await reviews.setReviewStatus(req.params.id, req.user, req.body?.isApproved);
  res.json({ success: true, message: review.isApproved ? 'Review approved' : 'Review hidden', review });
};

// DELETE /api/admin/reviews/:id
export const deleteAdminReview = async (req, res) => {
  await reviews.deleteReview(req.params.id, req.user);
  res.json({ success: true, message: 'Review deleted' });
};
