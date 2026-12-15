import { customerStats, getCustomerById, listCustomers } from '../services/customerAdminService.js';

/*
 * Customers (read only) — mounted at /api/admin/customers (admin token required, see adminRoutes.js).
 * Database work and the privacy rules: services/customerAdminService.js.
 */

// GET /api/admin/customers?search=&orders=with|without&sort=newest|oldest|spending|orders&page=&limit=
export const getCustomers = async (req, res) => {
  res.json({ success: true, ...(await listCustomers(req.query)) });
};

// GET /api/admin/customers/stats
export const getCustomerStats = async (req, res) => {
  res.json({ success: true, stats: await customerStats() });
};

// GET /api/admin/customers/:id — profile + purchase summary + complete order history
export const getCustomer = async (req, res) => {
  res.json({ success: true, ...(await getCustomerById(req.params.id)) });
};
