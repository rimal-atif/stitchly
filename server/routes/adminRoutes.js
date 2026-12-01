import { Router } from 'express';
import { protect, adminOnly } from '../middleware/authMiddleware.js';
import categoryRoutes from './categoryRoutes.js';

const router = Router();

// Every route in this file requires a valid token AND the admin role
router.use(protect, adminOnly);

router.use('/categories', categoryRoutes);

export default router;
