import { toPublicPath } from '../utils/fileStorage.js';
import * as categories from '../services/categoryAdminService.js';

/*
 * Admin categories — mounted at /api/admin/categories (admin token required, see adminRoutes.js).
 * Rules and database work: services/categoryAdminService.js.
 */
const uploadedPath = (req) => (req.file ? toPublicPath(req.file) : '');

// GET /api/admin/categories?search=&status=active|inactive
export const getCategories = async (req, res) => {
  const list = await categories.listCategories(req.query);
  res.json({ success: true, count: list.length, categories: list });
};

// GET /api/admin/categories/:id  — includes subcategories and linked products
export const getCategory = async (req, res) => {
  res.json({ success: true, category: await categories.getCategoryById(req.params.id) });
};

// POST /api/admin/categories  (multipart: fields + optional "image" file)
export const createCategory = async (req, res) => {
  const category = await categories.createCategory(req.user, req.body || {}, uploadedPath(req));
  res.status(201).json({ success: true, message: 'Category created', category });
};

// PUT /api/admin/categories/:id  (multipart; send removeImage=true to clear the image)
export const updateCategory = async (req, res) => {
  const category = await categories.updateCategory(req.params.id, req.user, req.body || {}, uploadedPath(req));
  res.json({ success: true, message: 'Category updated', category });
};

// PATCH /api/admin/categories/:id/status  body: { isActive: true|false }
export const setCategoryStatus = async (req, res) => {
  const category = await categories.setCategoryStatus(req.params.id, req.user, req.body?.isActive);
  res.json({ success: true, message: `Category ${category.isActive ? 'activated' : 'deactivated'}`, category });
};

// DELETE /api/admin/categories/:id — refused while products or subcategories are linked to it
export const deleteCategory = async (req, res) => {
  const category = await categories.deleteCategory(req.params.id, req.user);
  res.json({ success: true, message: `Category "${category.name}" deleted` });
};
