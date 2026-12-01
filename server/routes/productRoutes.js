import { Router } from 'express';
import {
  createProduct,
  deleteProduct,
  getProduct,
  getProductMeta,
  getProducts,
  setProductStatus,
  updateProduct,
  updateProductStock,
} from '../controllers/productController.js';
import validateObjectId from '../middleware/validateObjectId.js';
import { productImagesUpload, verifyImages } from '../middleware/uploadMiddleware.js';
import { MAX_PRODUCT_IMAGES } from '../config/uploads.js';

// Mounted at /api/admin/products — admin authentication is applied in adminRoutes.js
const router = Router();
const upload = productImagesUpload(MAX_PRODUCT_IMAGES);

router.get('/meta', getProductMeta);
router.route('/').get(getProducts).post(upload, verifyImages, createProduct);

router
  .route('/:id')
  .all(validateObjectId('id'))
  .get(getProduct)
  .put(upload, verifyImages, updateProduct)
  .delete(deleteProduct);

router.patch('/:id/status', validateObjectId('id'), setProductStatus);
router.patch('/:id/stock', validateObjectId('id'), updateProductStock);

export default router;
