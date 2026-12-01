import { Router } from 'express';
import {
  addToWishlist,
  checkWishlist,
  clearWishlist,
  getWishlist,
  getWishlistIds,
  removeFromWishlist,
} from '../controllers/wishlistController.js';
import { customerOnly, protect } from '../middleware/authMiddleware.js';

// Customer wishlist — mounted at /api/wishlist. Logged-in customers only.
const router = Router();

router.use(protect, customerOnly);

router.route('/').get(getWishlist).post(addToWishlist).delete(clearWishlist);
router.get('/ids', getWishlistIds);
router.get('/check/:productId', checkWishlist);
router.delete('/:productId', removeFromWishlist);

export default router;
