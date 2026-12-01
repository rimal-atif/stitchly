import { Router } from 'express';
import {
  createCategory,
  deleteCategory,
  getCategories,
  getCategory,
  setCategoryStatus,
  updateCategory,
} from '../controllers/categoryController.js';
import validateObjectId from '../middleware/validateObjectId.js';
import { categoryImageUpload, verifyImages } from '../middleware/uploadMiddleware.js';

// Mounted at /api/admin/categories — admin authentication is applied in adminRoutes.js
const router = Router();
const upload = categoryImageUpload();

router.route('/').get(getCategories).post(upload, verifyImages, createCategory);

router
  .route('/:id')
  .all(validateObjectId('id'))
  .get(getCategory)
  .put(upload, verifyImages, updateCategory)
  .delete(deleteCategory);

router.patch('/:id/status', validateObjectId('id'), setCategoryStatus);

export default router;
