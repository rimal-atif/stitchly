import { Router } from 'express';
import { getDashboardStats } from '../controllers/adminController.js';
import { protect, adminOnly } from '../middleware/authMiddleware.js';
import categoryRoutes from './categoryRoutes.js';
import productRoutes from './productRoutes.js';
import adminReviewRoutes from './adminReviewRoutes.js';
import adminOrderRoutes from './adminOrderRoutes.js';
import adminInventoryRoutes from './adminInventoryRoutes.js';
import adminCustomerRoutes from './adminCustomerRoutes.js';

const router = Router();

// Every route in this file requires a valid token AND the admin role
router.use(protect, adminOnly);

router.get('/dashboard/stats', getDashboardStats);
router.use('/categories', categoryRoutes);
router.use('/products', productRoutes);
router.use('/reviews', adminReviewRoutes);
router.use('/orders', adminOrderRoutes);
router.use('/inventory', adminInventoryRoutes);
router.use('/customers', adminCustomerRoutes);

export default router;
