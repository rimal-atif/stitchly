import Category from '../models/Category.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, toBoolean, validateCategoryInput } from '../utils/validators.js';
import { deleteUploadedFiles, toPublicPath } from '../utils/fileStorage.js';

// ---------- helpers ----------

const ensureUniqueName = async (name, ignoreId) => {
  const existing = await Category.findOne({
    name: new RegExp(`^${escapeRegex(name)}$`, 'i'),
    ...(ignoreId ? { _id: { $ne: ignoreId } } : {}),
  });
  if (existing) throw new ApiError(409, `A category named "${existing.name}" already exists`, { name: 'This name is already used' });
};

// Parent must exist and must not be the category itself or one of its subcategories (no loops)
const ensureValidParent = async (parentId, categoryId) => {
  if (!parentId) return;
  const parent = await Category.findById(parentId);
  if (!parent) throw new ApiError(400, 'Parent category not found', { parentCategory: 'Parent category not found' });
  if (!categoryId) return;

  let current = parent;
  while (current) {
    if (current._id.equals(categoryId)) {
      throw new ApiError(400, 'A category cannot be placed inside itself or its own subcategory', {
        parentCategory: 'Choose a different parent category',
      });
    }
    current = current.parentCategory ? await Category.findById(current.parentCategory) : null;
  }
};

// Adds productCount and subcategoryCount to each category
const withCounts = async (categories) => {
  const ids = categories.map((c) => c._id);
  const [productCounts, subCounts] = await Promise.all([
    Product.aggregate([{ $match: { category: { $in: ids } } }, { $group: { _id: '$category', count: { $sum: 1 } } }]),
    Category.aggregate([{ $match: { parentCategory: { $in: ids } } }, { $group: { _id: '$parentCategory', count: { $sum: 1 } } }]),
  ]);
  const toMap = (rows) => Object.fromEntries(rows.map((r) => [r._id.toString(), r.count]));
  const products = toMap(productCounts);
  const subs = toMap(subCounts);
  return categories.map((c) => ({
    ...c,
    productCount: products[c._id.toString()] || 0,
    subcategoryCount: subs[c._id.toString()] || 0,
  }));
};

// ---------- controllers ----------

// GET /api/admin/categories?search=&status=active|inactive
export const getCategories = async (req, res) => {
  const { search = '', status } = req.query;
  const filter = {};
  if (search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ name: regex }, { description: regex }];
  }
  if (status === 'active') filter.isActive = true;
  if (status === 'inactive') filter.isActive = false;

  const categories = await Category.find(filter).populate('parentCategory', 'name').sort({ name: 1 }).lean();
  res.json({ success: true, count: categories.length, categories: await withCounts(categories) });
};

// GET /api/admin/categories/:id  — includes subcategories and linked products
export const getCategory = async (req, res) => {
  const category = await Category.findById(req.params.id).populate('parentCategory', 'name').lean();
  if (!category) throw new ApiError(404, 'Category not found');

  const [subcategories, products, productCount] = await Promise.all([
    Category.find({ parentCategory: category._id }).select('name isActive').sort({ name: 1 }).lean(),
    Product.find({ category: category._id })
      .select('name price stock images isActive')
      .sort({ createdAt: -1 })
      .limit(12)
      .lean(),
    Product.countDocuments({ category: category._id }),
  ]);

  res.json({ success: true, category: { ...category, productCount, subcategories, products } });
};

// POST /api/admin/categories  (multipart: fields + optional "image" file)
export const createCategory = async (req, res) => {
  const uploaded = req.file ? toPublicPath(req.file) : '';
  try {
    const { errors, data } = validateCategoryInput(req.body);
    if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);
    await ensureUniqueName(data.name);
    await ensureValidParent(data.parentCategory);

    const category = await Category.create({ ...data, image: uploaded });
    res.status(201).json({ success: true, message: 'Category created', category });
  } catch (error) {
    await deleteUploadedFiles([uploaded]);
    throw error;
  }
};

// PUT /api/admin/categories/:id  (multipart; send removeImage=true to clear the image)
export const updateCategory = async (req, res) => {
  const uploaded = req.file ? toPublicPath(req.file) : '';
  try {
    const category = await Category.findById(req.params.id);
    if (!category) throw new ApiError(404, 'Category not found');

    const { errors, data } = validateCategoryInput(req.body);
    if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);
    await ensureUniqueName(data.name, category._id);
    await ensureValidParent(data.parentCategory, category._id);

    const oldImage = category.image;
    const replaceImage = Boolean(uploaded) || toBoolean(req.body.removeImage);
    category.set({ ...data, ...(replaceImage ? { image: uploaded } : {}) });
    await category.save();

    if (replaceImage && oldImage) await deleteUploadedFiles([oldImage]);
    res.json({ success: true, message: 'Category updated', category });
  } catch (error) {
    await deleteUploadedFiles([uploaded]);
    throw error;
  }
};

// PATCH /api/admin/categories/:id/status  body: { isActive: true|false }
export const setCategoryStatus = async (req, res) => {
  if (typeof req.body?.isActive !== 'boolean') {
    throw new ApiError(400, 'isActive must be true or false', { isActive: 'isActive must be true or false' });
  }
  const category = await Category.findByIdAndUpdate(
    req.params.id,
    { isActive: req.body.isActive },
    { returnDocument: 'after', runValidators: true }
  );
  if (!category) throw new ApiError(404, 'Category not found');
  res.json({
    success: true,
    message: `Category ${category.isActive ? 'activated' : 'deactivated'}`,
    category,
  });
};

// DELETE /api/admin/categories/:id
// Safety rule: a category that still has products or subcategories cannot be deleted.
export const deleteCategory = async (req, res) => {
  const category = await Category.findById(req.params.id);
  if (!category) throw new ApiError(404, 'Category not found');

  const [productCount, subcategoryCount] = await Promise.all([
    Product.countDocuments({ category: category._id }),
    Category.countDocuments({ parentCategory: category._id }),
  ]);

  if (productCount > 0 || subcategoryCount > 0) {
    const parts = [];
    if (productCount) parts.push(`${productCount} product${productCount === 1 ? '' : 's'}`);
    if (subcategoryCount) parts.push(`${subcategoryCount} subcategor${subcategoryCount === 1 ? 'y' : 'ies'}`);
    throw new ApiError(
      409,
      `"${category.name}" cannot be deleted because ${parts.join(' and ')} ${productCount + subcategoryCount === 1 ? 'is' : 'are'} linked to it. Move or delete them first, or deactivate the category instead.`,
      { productCount, subcategoryCount }
    );
  }

  await category.deleteOne();
  await deleteUploadedFiles([category.image]);
  res.json({ success: true, message: `Category "${category.name}" deleted` });
};
