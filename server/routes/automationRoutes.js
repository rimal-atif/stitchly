import { Router } from 'express';
import { requireAutomationSignature } from '../middleware/automationAuth.js';
import { acknowledge, getPendingEvents, reportDelivery } from '../controllers/automationController.js';

// n8n -> Stitchly automation API. Every route requires a signed request (no JWT, no customer/admin access).
const router = Router();

router.use(requireAutomationSignature);
router.get('/events/pending', getPendingEvents);
router.post('/events/:eventId/ack', acknowledge);
router.post('/events/:eventId/delivery', reportDelivery);

export default router;
