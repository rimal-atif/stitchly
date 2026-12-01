import { Router } from 'express';
import { getCustomer, getCustomers, getCustomerStats } from '../controllers/adminCustomerController.js';
import validateObjectId from '../middleware/validateObjectId.js';

// Mounted at /api/admin/customers — admin authentication is applied in adminRoutes.js
const router = Router();

router.get('/', getCustomers);
router.get('/stats', getCustomerStats);
router.get('/:id', validateObjectId('id'), getCustomer);

export default router;
