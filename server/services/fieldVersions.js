import { withDescendants } from './catalogService.js';

/*
 * What a decision about ONE field was based on. A product's updatedAt changes with every sale and every new review, so a
 * change is refused only when the field it is about (or, for a category, its place in the tree) is different now.
 * Plain values, so they can be stored with a preview and compared later.
 */
export const stockVersion = (p) => ({ stock: p.stock });
// 0, null and "not set" all mean: no sale price
export const priceVersion = (p) => ({ price: p.price, salePrice: p.salePrice || null });
export const productStatusVersion = (p) => ({ isActive: p.isActive });

const idOf = (ref) => (ref ? String(ref._id || ref) : null);
/** Own status and parent, the status of every category above, and every category below. Names and products do not count. */
export const categoryStatusVersion = (id, categories) => {
  const byId = new Map(categories.map((c) => [String(c._id), c]));
  const own = byId.get(String(id));
  if (!own) return null;
  const node = (c) => ({ id: String(c._id), parent: idOf(c.parentCategory), isActive: c.isActive });
  const above = [];
  for (let c = byId.get(idOf(own.parentCategory)); c && above.length < 20; c = byId.get(idOf(c.parentCategory))) above.push(node(c));
  const flat = categories.map((c) => ({ _id: c._id, parentCategory: idOf(c.parentCategory) }));
  const below = withDescendants(own._id, flat).filter((x) => x !== String(own._id)).sort().map((x) => node(byId.get(x)));
  return { isActive: own.isActive, parent: idOf(own.parentCategory), above, below };
};

export const sameVersion = (a, b) => JSON.stringify(a) === JSON.stringify(b);
