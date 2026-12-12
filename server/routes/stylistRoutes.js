import { Router } from 'express';
import { getRecommendations, getStylistOptions } from '../controllers/stylistController.js';

// AI Outfit Stylist (Phase 8) — mounted at /api/stylist, open to guests and customers
const router = Router();

router.get('/options', getStylistOptions);
router.post('/recommendations', getRecommendations);

export default router;
