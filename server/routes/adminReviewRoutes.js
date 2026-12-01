import { Router } from 'express';
import {
  deleteAdminReview,
  getAdminReviews,
  getReviewedProducts,
  setReviewStatus,
} from '../controllers/adminReviewController.js';
import validateObjectId from '../middleware/validateObjectId.js';

// Mounted at /api/admin/reviews — admin authentication is applied in adminRoutes.js
const router = Router();

router.get('/', getAdminReviews);
router.get('/products', getReviewedProducts);
router.patch('/:id/status', validateObjectId('id'), setReviewStatus);
router.delete('/:id', validateObjectId('id'), deleteAdminReview);

export default router;
