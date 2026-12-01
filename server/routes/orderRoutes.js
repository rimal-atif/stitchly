import { Router } from 'express';
import { createOrder, getMyOrder, getMyOrders } from '../controllers/orderController.js';
import { customerOnly, protect } from '../middleware/authMiddleware.js';

// Customer orders — mounted at /api/orders. Logged-in customers only.
// (Admin order management is a later phase and will live under /api/admin.)
const router = Router();

router.use(protect, customerOnly);

router.post('/', createOrder);
router.get('/my-orders', getMyOrders);
router.get('/:orderId', getMyOrder);

export default router;
