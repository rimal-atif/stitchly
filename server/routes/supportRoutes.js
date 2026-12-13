import { Router } from 'express';
import { optionalAuth } from '../middleware/authMiddleware.js';
import { chatwootWebhook, getSession, postHandover, postMessage } from '../controllers/supportController.js';

// Website support chat — mounted at /api/support (guests + customers; see supportController.js)
const router = Router();

router.get('/session', optionalAuth, getSession);
router.post('/messages', optionalAuth, postMessage);
router.post('/handover', optionalAuth, postHandover);
router.post('/chatwoot/webhook', chatwootWebhook); // Chatwoot → Stitchly, HMAC-signed

export default router;
