import { Router } from 'express';
import { getMe, googleLink, googleLogin, googleSettings, login, register, updateMe } from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';

const router = Router();

router.post('/register', register);
router.post('/login', login);
router.route('/google').get(googleSettings).post(googleLogin); // customers only
router.post('/google/link', googleLink);
router.route('/me').get(protect, getMe).put(protect, updateMe);

export default router;
