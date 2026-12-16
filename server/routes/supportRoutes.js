import { Router } from 'express';
import { customerOnly, optionalAuth, protect } from '../middleware/authMiddleware.js';
import { chatwootWebhook, getChatIdentity, getInbox, getSession, postContact, postHandover, postMessage, postWhatsAppCode } from '../controllers/supportController.js';

// Website support chat — mounted at /api/support (guests + customers; see supportController.js)
const router = Router();

router.get('/session', optionalAuth, getSession);
router.post('/messages', optionalAuth, postMessage);
router.post('/handover', optionalAuth, postHandover);
router.post('/contact', optionalAuth, postContact); // Contact Us form → Chatwoot inbox
router.get('/inbox', getInbox); // Contact Us chat: conversation? unread replies?
router.get('/chat-identity', protect, getChatIdentity); // signed identity for the Contact Us chat
router.post('/whatsapp-code', protect, customerOnly, postWhatsAppCode); // connects a WhatsApp chat to the account
router.post('/chatwoot/webhook', chatwootWebhook); // Chatwoot → Stitchly, HMAC-signed

export default router;
