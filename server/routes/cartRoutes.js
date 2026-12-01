import { Router } from 'express';
import { addToCart, clearCart, getCart, removeCartItem, updateCartItem } from '../controllers/cartController.js';
import { customerOnly, protect } from '../middleware/authMiddleware.js';

// Shopping cart — mounted at /api/cart. Logged-in customers only.
const router = Router();

router.use(protect, customerOnly);

router.route('/').get(getCart).post(addToCart).delete(clearCart);
router.route('/:itemId').patch(updateCartItem).delete(removeCartItem);

export default router;
