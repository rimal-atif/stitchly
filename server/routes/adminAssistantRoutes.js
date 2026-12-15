import { Router } from 'express';
import { adminOnly, protect } from '../middleware/authMiddleware.js';
import validateObjectId from '../middleware/validateObjectId.js';
import { cancelPrepared, confirmPrepared, getInfo, getSession, getSessions, postMessage, renewPrepared } from '../controllers/adminAssistantController.js';

const router = Router();

// The admin router already requires an admin; repeated here so this router is safe wherever it is mounted
router.use(protect, adminOnly);

router.get('/', getInfo);
router.get('/sessions', getSessions);
router.get('/sessions/:id', validateObjectId('id'), getSession);
router.post('/messages', postMessage);
// A prepared change is carried out only through this button route (services/adminAssistant/confirmations.js)
router.post('/confirmations/:id/confirm', confirmPrepared);
router.post('/confirmations/:id/cancel', cancelPrepared);
router.post('/confirmations/:id/renew', renewPrepared);

export default router;
