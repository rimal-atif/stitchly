import { listOrders } from '../orderAdminService.js';
import { listProducts } from '../productAdminService.js';
import { listCustomers } from '../customerAdminService.js';
import { listCategories } from '../categoryAdminService.js';
import { withDescendants } from '../catalogService.js';
import { ToolArgumentError } from './args.js';

/*
 * Turns what the admin (or the AI) wrote into one record: "item:2" is the second order (product, customer) in
 * the previous answer, a 24-digit id
 * is used as it is, anything else is searched. Returns { id } for exactly one match, otherwise { choices: [...] }.
 */
const ID = /^[a-f\d]{24}$/i;
export const ITEM = /^item:(\d{1,2})$/i;

export const fromRefs = (type, value, refs = []) => {
  const item = ITEM.exec(value);
  if (!item) return ID.test(value) ? { id: value.toLowerCase() } : null;
  const ref = refs.filter((r) => r.type === type)[Number(item[1]) - 1];
  if (!ref) throw new ToolArgumentError(`The previous answer has no ${type} number ${item[1]}`);
  return { id: ref.id };
};
const same = (a, b) => String(a || '').trim().toLowerCase() === b.trim().toLowerCase();

export const findOrder = async (value, refs) => {
  const direct = fromRefs('order', value, refs);
  if (direct) return direct;
  const term = value.replace(/^(?:order\s*)?(?:number|no\.?|#)?\s*/i, '').trim();
  const { orders } = await listOrders({ search: term, limit: 10 });
  const exact = orders.filter((o) => same(o.orderNumber, term));
  const byNumber = exact.length ? exact : orders.filter((o) => o.orderNumber.toLowerCase().includes(term.toLowerCase()));
  if (byNumber.length === 1) return { id: String(byNumber[0]._id) };
  return { choices: byNumber.length ? byNumber : orders };
};

export const findProduct = async (value, refs) => {
  const direct = fromRefs('product', value, refs);
  if (direct) return direct;
  const { products } = await listProducts({ search: value, sort: 'name_asc', limit: 50 });
  const exact = products.filter((p) => same(p.name, value));
  if (exact.length === 1) return { id: String(exact[0]._id) };
  const byName = products.filter((p) => p.name.toLowerCase().includes(value.toLowerCase()));
  const found = exact.length ? exact : byName.length ? byName : products;
  return found.length === 1 ? { id: String(found[0]._id) } : { choices: found.slice(0, 10) };
};

export const findCustomer = async (value, refs) => {
  const direct = fromRefs('customer', value, refs);
  if (direct) return direct;
  const { customers } = await listCustomers({ search: value, limit: 10 });
  const exact = customers.filter((c) => same(c.name, value) || same(c.email, value));
  const found = exact.length ? exact : customers;
  return found.length === 1 ? { id: String(found[0]._id) } : { choices: found };
};

/** A category by name with its subcategories → { name, ids }, or null when there is no such category. */
export const findCategory = async (value) => {
  const all = await listCategories();
  const term = value.trim().toLowerCase();
  const found = all.find((c) => c.name.toLowerCase() === term) || all.find((c) => c.name.toLowerCase().includes(term));
  if (!found) return null;
  const flat = all.map((c) => ({ _id: c._id, parentCategory: c.parentCategory?._id || null }));
  return { name: found.name, ids: withDescendants(found._id, flat) };
};
