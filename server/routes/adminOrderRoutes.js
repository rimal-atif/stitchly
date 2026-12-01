import { Router } from 'express';
import {
  getAdminOrder,
  getAdminOrders,
  getOrderStats,
  retryRestock,
  updateOrderShipping,
  updateOrderStatus,
} from '../controllers/adminOrderController.js';
import validateObjectId from '../middleware/validateObjectId.js';

// Mounted at /api/admin/orders — admin authentication is applied in adminRoutes.js
const router = Router();

router.get('/', getAdminOrders);
router.get('/stats', getOrderStats);
router.get('/:id', validateObjectId('id'), getAdminOrder);
router.patch('/:id/status', validateObjectId('id'), updateOrderStatus);
router.patch('/:id/shipping', validateObjectId('id'), updateOrderShipping);
router.post('/:id/restock', validateObjectId('id'), retryRestock);

export default router;
