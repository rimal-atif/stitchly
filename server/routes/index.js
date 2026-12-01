import { Router } from 'express';
import healthRoutes from './healthRoutes.js';
import authRoutes from './authRoutes.js';
import adminRoutes from './adminRoutes.js';
import storeRoutes from './storeRoutes.js';

// Central API router
const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes); // login, register, me (admins + customers)
router.use('/store', storeRoutes); // public storefront (+ writing reviews as a customer)
router.use('/admin', adminRoutes); // admin only

export default router;
