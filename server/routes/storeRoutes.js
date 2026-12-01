import { Router } from 'express';
import { getRelatedProducts, getStoreCategories, getStoreProduct, getStoreProducts } from '../controllers/storeController.js';
import { createReview, getProductReviews } from '../controllers/reviewController.js';
import validateObjectId from '../middleware/validateObjectId.js';
import { customerOnly, optionalAuth, protect } from '../middleware/authMiddleware.js';

// Public storefront routes — mounted at /api/store
const router = Router();

router.get('/categories', getStoreCategories);
router.get('/products', getStoreProducts);
router.get('/products/:id', validateObjectId('id'), getStoreProduct);
router.get('/products/:id/related', validateObjectId('id'), getRelatedProducts);

// Reviews: anyone can read; only logged-in customers can write
router
  .route('/products/:id/reviews')
  .all(validateObjectId('id'))
  .get(optionalAuth, getProductReviews)
  .post(protect, customerOnly, createReview);

export default router;
