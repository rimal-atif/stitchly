import { Router } from 'express';
import { chat, getAssistantStatus } from '../controllers/assistantController.js';

// AI Boutique Assistant — mounted at /api/assistant, open to guests and customers (read-only catalogue answers)
const router = Router();

router.get('/status', getAssistantStatus);
router.post('/chat', chat);

export default router;
