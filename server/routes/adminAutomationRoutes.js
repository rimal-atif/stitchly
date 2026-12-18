import { Router } from 'express';
import {
  explainException,
  getAuditLog,
  getExceptions,
  getInventoryInsightsHandler,
  getOrderVerification,
  getOverview,
  getSettings,
  getSystemAlertHandler,
  getSystemAlerts,
  patchSettings,
  rerunVerification,
  updateException,
  updateSystemAlertHandler,
  verifyPendingBacklog,
} from '../controllers/adminAutomationController.js';
import { getReport, getReports, postRegenerate, postReport, postSend } from '../controllers/adminReportController.js';
import validateObjectId from '../middleware/validateObjectId.js';

// Mounted at /api/admin/automation — admin authentication is applied in adminRoutes.js
const router = Router();

router.get('/overview', getOverview);
router.get('/settings', getSettings);
router.patch('/settings', patchSettings);
router.get('/exceptions', getExceptions);
router.patch('/exceptions/:id', validateObjectId('id'), updateException);
router.post('/exceptions/:id/explain', validateObjectId('id'), explainException);
router.get('/system-alerts', getSystemAlerts);
router.get('/system-alerts/:id', validateObjectId('id'), getSystemAlertHandler);
router.patch('/system-alerts/:id', validateObjectId('id'), updateSystemAlertHandler);
router.get('/orders/:id/verification', validateObjectId('id'), getOrderVerification);
router.post('/orders/:id/verify', validateObjectId('id'), rerunVerification);
router.post('/verify-pending', verifyPendingBacklog);
router.get('/inventory', getInventoryInsightsHandler);
router.get('/audit', getAuditLog);

// Daily and weekly business reports (docs/BUSINESS-REPORTS.md)
router.get('/reports', getReports);
router.post('/reports', postReport);
router.get('/reports/:type/:period', getReport);
router.post('/reports/:type/:period/regenerate', postRegenerate);
router.post('/reports/:type/:period/send', postSend);

export default router;
