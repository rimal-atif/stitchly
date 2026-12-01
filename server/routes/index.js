import { Router } from 'express';
import healthRoutes from './healthRoutes.js';
import authRoutes from './authRoutes.js';
import adminRoutes from './adminRoutes.js';
import storeRoutes from './storeRoutes.js';
import wishlistRoutes from './wishlistRoutes.js';
import reviewRoutes from './reviewRoutes.js';
import cartRoutes from './cartRoutes.js';
import orderRoutes from './orderRoutes.js';

// Central API router
const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes); // login, register, me (admins + customers)
router.use('/store', storeRoutes); // public storefront (+ writing reviews as a customer)
router.use('/wishlist', wishlistRoutes); // customers only
router.use('/reviews', reviewRoutes); // customers: edit/delete own reviews
router.use('/cart', cartRoutes); // customers: shopping bag
router.use('/orders', orderRoutes); // customers: checkout + own orders
router.use('/admin', adminRoutes); // admin only

export default router;
