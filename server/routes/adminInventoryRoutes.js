import { Router } from 'express';
import { getInventory, updateInventoryStock } from '../controllers/adminInventoryController.js';
import validateObjectId from '../middleware/validateObjectId.js';

// Mounted at /api/admin/inventory — admin authentication is applied in adminRoutes.js
const router = Router();

router.get('/', getInventory);
router.patch('/:id/stock', validateObjectId('id'), updateInventoryStock);

export default router;
