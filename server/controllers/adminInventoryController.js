import { listInventory, updateInventoryStock as saveStock } from '../services/inventoryService.js';

/*
 * Inventory — mounted at /api/admin/inventory (admin token required, see adminRoutes.js).
 * Rules and database work: services/inventoryService.js.
 */

// GET /api/admin/inventory?search=&category=&stock=in|low|out&sort=&page=&limit=
export const getInventory = async (req, res) => {
  res.json({ success: true, ...(await listInventory(req.query)) });
};

// PATCH /api/admin/inventory/:id/stock   body: { stock, expectedStock? } — expectedStock = the number the admin saw
export const updateInventoryStock = async (req, res) => {
  const { product, summary } = await saveStock(req.params.id, req.user, req.body || {});
  res.json({ success: true, message: `Stock for "${product.name}" set to ${product.stock}`, product, summary });
};
