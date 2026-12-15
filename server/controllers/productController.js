import { toPublicPath } from '../utils/fileStorage.js';
import * as products from '../services/productAdminService.js';

/*
 * Admin products — mounted at /api/admin/products (admin token required, see adminRoutes.js).
 * Rules and database work: services/productAdminService.js (stock: services/inventoryService.js).
 */
const uploadedPaths = (req) => (req.files || []).map(toPublicPath);

// GET /api/admin/products/meta — options used by the product form
export const getProductMeta = (req, res) => {
  res.json({ success: true, ...products.productMeta() });
};

// GET /api/admin/products?search=&category=&status=&stock=&sort=&page=&limit=
export const getProducts = async (req, res) => {
  res.json({ success: true, ...(await products.listProducts(req.query)) });
};

// GET /api/admin/products/:id
export const getProduct = async (req, res) => {
  res.json({ success: true, product: await products.getProductById(req.params.id) });
};

// POST /api/admin/products  (multipart: fields + "images" files)
export const createProduct = async (req, res) => {
  const product = await products.createProduct(req.user, req.body || {}, uploadedPaths(req));
  res.status(201).json({ success: true, message: 'Product created', product });
};

// PUT /api/admin/products/:id  (multipart: fields, "existingImages", new "images" files, stock + expectedStock)
export const updateProduct = async (req, res) => {
  const product = await products.updateProduct(req.params.id, req.user, req.body || {}, uploadedPaths(req));
  res.json({ success: true, message: 'Product updated', product });
};

// PATCH /api/admin/products/:id/status  body: { isActive: true|false }
export const setProductStatus = async (req, res) => {
  const product = await products.setProductStatus(req.params.id, req.user, req.body?.isActive);
  res.json({ success: true, message: `Product ${product.isActive ? 'activated' : 'deactivated'}`, product });
};

// PATCH /api/admin/products/:id/stock  body: { stock, expectedStock? } — same operation as /admin/inventory/:id/stock
export const updateProductStock = async (req, res) => {
  const product = await products.updateProductStock(req.params.id, req.user, req.body || {});
  res.json({ success: true, message: 'Stock updated', product });
};

// DELETE /api/admin/products/:id  — also removes its image files
export const deleteProduct = async (req, res) => {
  const product = await products.deleteProduct(req.params.id, req.user);
  res.json({ success: true, message: `Product "${product.name}" deleted` });
};
