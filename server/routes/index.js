import { Router } from 'express';
import healthRoutes from './healthRoutes.js';

// Central API router
const router = Router();

router.use('/health', healthRoutes);

export default router;
