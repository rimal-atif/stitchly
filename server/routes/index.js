import { Router } from 'express';
import healthRoutes from './healthRoutes.js';
import authRoutes from './authRoutes.js';
import adminRoutes from './adminRoutes.js';
import storeRoutes from './storeRoutes.js';
import wishlistRoutes from './wishlistRoutes.js';
import reviewRoutes from './reviewRoutes.js';
import cartRoutes from './cartRoutes.js';
import orderRoutes from './orderRoutes.js';
import stylistRoutes from './stylistRoutes.js';
import assistantRoutes from './assistantRoutes.js';
import supportRoutes from './supportRoutes.js';
import automationRoutes from './automationRoutes.js';

// Central API router
const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes); // login, register, me (admins + customers)
router.use('/store', storeRoutes); // public storefront (+ writing reviews as a customer)
router.use('/wishlist', wishlistRoutes); // customers only
router.use('/reviews', reviewRoutes); // customers: edit/delete own reviews
router.use('/cart', cartRoutes); // customers: shopping bag
router.use('/orders', orderRoutes); // customers: checkout + own orders
router.use('/stylist', stylistRoutes); // AI outfit stylist (guests + customers)
router.use('/assistant', assistantRoutes); // AI boutique assistant (guests + customers)
router.use('/support', supportRoutes); // support chat: AI first, Chatwoot handover (guests + customers)
router.use('/admin', adminRoutes); // admin only
router.use('/automation', automationRoutes); // n8n only — signed requests (N8N_INBOUND_SECRET), no JWT access

export default router;
