import { Router } from 'express';
import { deleteReview, updateReview } from '../controllers/reviewController.js';
import { customerOnly, protect } from '../middleware/authMiddleware.js';

// A customer's own reviews — mounted at /api/reviews
const router = Router();

router.use(protect, customerOnly);
router.route('/:id').put(updateReview).delete(deleteReview);

export default router;
