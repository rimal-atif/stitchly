import Category from '../models/Category.js';
import Product from '../models/Product.js';
import ApiError from '../utils/ApiError.js';
import { escapeRegex, toBoolean, validateCategoryInput } from '../utils/validators.js';
import { deleteUploadedFiles } from '../utils/fileStorage.js';
import { categoryStatusVersion, sameVersion } from './fieldVersions.js';
import { audit, actorOf, auditFailures, changesBetween, describeChanges } from './auditService.js';

/*
 * Admin category management, independent of Express. Every change takes the signed-in admin and writes one audit record.
 */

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

/** query: { search, status: active|inactive } */
export const listCategories = async (query = {}) => {
  const { search = '', status } = query;
  const filter = {};
  if (search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ name: regex }, { description: regex }];
  }
  if (status === 'active') filter.isActive = true;
  if (status === 'inactive') filter.isActive = false;

  const categories = await Category.find(filter).populate('parentCategory', 'name').sort({ name: 1 }).lean();
  return withCounts(categories);
};

/** One category with its subcategories and latest linked products */
export const getCategoryById = async (id) => {
  const category = await Category.findById(id).populate('parentCategory', 'name').lean();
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

  return { ...category, productCount, subcategories, products };
};

const entryFor = (action, admin, category) => ({
  action,
  actor: actorOf(admin),
  targetType: 'category',
  targetId: category?._id || '',
  targetLabel: category?.name || '',
});

const parseCategory = (body) => {
  const { errors, data } = validateCategoryInput(body);
  if (Object.keys(errors).length) throw new ApiError(400, 'Please correct the highlighted fields', errors);
  return data;
};

/** @param image  public path of the uploaded image ('' = none); removed again if the creation fails */
export const createCategory = async (admin, body, image = '') => {
  try {
    const data = parseCategory(body);
    return await auditFailures(entryFor('category.created', admin, { name: data.name }), async () => {
      await ensureUniqueName(data.name);
      await ensureValidParent(data.parentCategory);
      const category = await Category.create({ ...data, image });
      await audit({
        ...entryFor('category.created', admin, category),
        summary: `Created (${category.isActive ? 'active' : 'inactive'})`,
        details: { parentCategory: data.parentCategory, isActive: category.isActive },
      });
      return category;
    });
  } catch (error) {
    await deleteUploadedFiles([image]);
    throw error;
  }
};

/** body.removeImage = true clears the image; a new uploaded image replaces the old one */
export const updateCategory = async (id, admin, body, uploaded = '') => {
  try {
    const category = await Category.findById(id);
    if (!category) throw new ApiError(404, 'Category not found');
    const data = parseCategory(body);
    const before = category.toObject();
    return await auditFailures(entryFor('category.updated', admin, before), async () => {
      await ensureUniqueName(data.name, category._id);
      await ensureValidParent(data.parentCategory, category._id);

      const replaceImage = Boolean(uploaded) || toBoolean(body.removeImage);
      category.set({ ...data, ...(replaceImage ? { image: uploaded } : {}) });
      await category.save();

      const changes = changesBetween(before, category.toObject(), ['name', 'description', 'parentCategory', 'isActive', 'image'], { opaque: ['description', 'image'] });
      if (changes.length) await audit({ ...entryFor('category.updated', admin, category), summary: describeChanges(changes), details: { changes } });
      if (replaceImage && before.image) await deleteUploadedFiles([before.image]);
      return category;
    });
  } catch (error) {
    await deleteUploadedFiles([uploaded]);
    throw error;
  }
};

/** The status version of one category as it is now (services/fieldVersions.js), or null when it does not exist. */
export const getCategoryStatusVersion = async (id) => categoryStatusVersion(id, await Category.find().select('parentCategory isActive').lean());

/**
 * expected (optional): the version the decision was based on. A different status, parent, or status or position of a category
 * above or below it is refused (409). The category's own fields are compared inside the write; the others right before it.
 */
export const setCategoryStatus = async (id, admin, isActive, { expected } = {}) => {
  if (typeof isActive !== 'boolean') {
    throw new ApiError(400, 'isActive must be true or false', { isActive: 'isActive must be true or false' });
  }
  return auditFailures(entryFor('category.status_changed', admin, { _id: id }), async () => {
    const changed = () => new ApiError(409, 'This category, or one above or below it, was changed meanwhile. Please check and try again.', { code: 'CATEGORY_CHANGED' });
    if (expected) {
      const current = await getCategoryStatusVersion(id);
      if (!current) throw new ApiError(404, 'Category not found');
      if (!sameVersion(current, expected)) throw changed();
    }
    const before = await Category.findOneAndUpdate({ _id: id, ...(expected ? { isActive: expected.isActive, parentCategory: expected.parent } : {}) }, { isActive }, { returnDocument: 'before', runValidators: true }).select('name isActive').lean();
    if (!before && expected && (await Category.exists({ _id: id }))) throw changed();
    const category = before && (await Category.findById(id));
    if (!category) throw new ApiError(404, 'Category not found');
    if (before.isActive !== isActive) {
      await audit({
        ...entryFor('category.status_changed', admin, before),
        summary: isActive ? 'Activated' : 'Deactivated',
        details: { changes: [{ field: 'isActive', from: before.isActive, to: isActive }] },
      });
    }
    return category;
  });
};

/** Safety rule: a category that still has products or subcategories cannot be deleted. */
export const deleteCategory = async (id, admin) => {
  const category = await Category.findById(id);
  if (!category) throw new ApiError(404, 'Category not found');
  return auditFailures(entryFor('category.deleted', admin, category), async () => {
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

    const { deletedCount } = await Category.deleteOne({ _id: category._id });
    if (!deletedCount) throw new ApiError(404, 'Category not found'); // another request deleted it a moment ago
    await audit({
      ...entryFor('category.deleted', admin, category),
      summary: 'Deleted',
      details: { parentCategory: category.parentCategory ? String(category.parentCategory) : null, isActive: category.isActive },
    });
    await deleteUploadedFiles([category.image]);
    return category;
  });
};
