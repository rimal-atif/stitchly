import { Router } from 'express';
import { getRelatedProducts, getStoreCategories, getStoreProduct, getStoreProducts } from '../controllers/storeController.js';
import validateObjectId from '../middleware/validateObjectId.js';

// Public storefront routes — mounted at /api/store
const router = Router();

router.get('/categories', getStoreCategories);
router.get('/products', getStoreProducts);
router.get('/products/:id', validateObjectId('id'), getStoreProduct);
router.get('/products/:id/related', validateObjectId('id'), getRelatedProducts);

export default router;
