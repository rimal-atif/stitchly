import { Router } from 'express';
import { adminOnly, protect } from '../middleware/authMiddleware.js';
import validateObjectId from '../middleware/validateObjectId.js';
import { getInfo, getSession, getSessions, postMessage } from '../controllers/adminAssistantController.js';

const router = Router();

// The admin router already requires an admin; repeated here so this router is safe wherever it is mounted
router.use(protect, adminOnly);

router.get('/', getInfo);
router.get('/sessions', getSessions);
router.get('/sessions/:id', validateObjectId('id'), getSession);
router.post('/messages', postMessage);

export default router;
