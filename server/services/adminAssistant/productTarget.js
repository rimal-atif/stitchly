import { getProductById, listProducts } from '../productAdminService.js';
import { formatRs, pick, productItem } from './format.js';
import { askWhich, pointedAt } from './actions/target.js';

/*
 * Which product a change is about (used by actions/stock.js and status.js). Several products share a name, so a name selects a
 * product only when exactly one has it; otherwise the admin chooses from a list showing category, price and stock. From then
 * on only the product's id is used.
 */
const PAGE = 50; // the most listProducts() returns at once
const PAGES = 10;
const CHOICES = 20;

const row = (p, status) => productItem(p, {
  detail: [p.category?.name || 'No category', `#${String(p._id).slice(-6)}`, p.isActive ? status && 'Active' : 'Inactive'].filter(Boolean).join(' · '),
  value: p.salePrice ? `${formatRs(p.salePrice)} (was ${formatRs(p.price)})` : formatRs(p.price),
});
const load = (id) => getProductById(id).catch((err) => {
  if (err?.statusCode === 404) return null;
  throw err;
});

/** Every product whose name contains the words, or null when there are too many to look at */
const named = async (name) => {
  const all = [];
  for (let page = 1; page <= PAGES; page += 1) {
    const { products, pagination } = await listProducts({ search: name, sort: 'name_asc', page, limit: PAGE });
    all.push(...products);
    if (page >= pagination.pages) return [...new Map(all.map((p) => [String(p._id), p])).values()].filter((p) => p.name.toLowerCase().includes(name.toLowerCase()));
  }
  return null;
};

/**
 * @param ctx  { lang, message, turns, refs, draft } as for every action
 * @param inactive  true for a change that also makes sense for an inactive product (activating it)
 * @returns { id } or { ask, blocks }
 */
export const findProductTarget = async (value, ctx, { inactive = false } = {}) => {
  const { lang } = ctx;
  const usable = (p) => inactive || p.isActive;
  const none = pick(lang, 'Which product do you mean? Please write its full name.', 'Kaunsa product? Poora naam likh dein.');
  const choose = (products, empty) => {
    if (products.length > CHOICES) return { ask: pick(lang, `${products.length} products match. Please write the full name.`, `${products.length} products milte hain. Poora naam likh dein.`), blocks: [] };
    return askWhich(lang, 'product', products.map((p) => row(p, inactive)), empty);
  };
  const off = (p) => ({ ask: pick(lang, `${p.name} is inactive, so this is not possible. Nothing was changed.`, `${p.name} inactive hai, is liye ye nahi ho sakta. Kuch change nahi hua.`), blocks: [] });

  const at = pointedAt('product', value, ctx);
  if (at.id) {
    const product = await load(at.id);
    if (!product) return { ask: pick(lang, 'That product no longer exists. Nothing was changed.', 'Wo product ab mojood nahi. Kuch change nahi hua.'), blocks: [] };
    return usable(product) ? { id: String(product._id) } : off(product);
  }
  if (at.choose) return choose((await Promise.all(at.choose.slice(0, CHOICES).map(load))).filter((p) => p && usable(p)), none);
  const name = (at.value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) return { ask: none, blocks: [] };

  const found = await named(name);
  if (!found) return { ask: pick(lang, 'Too many products match. Please write the full name.', 'Bohat se products milte hain. Poora naam likh dein.'), blocks: [] };
  const exact = found.filter((p) => p.name.toLowerCase() === name.toLowerCase());
  const candidates = exact.length ? exact : found;
  // An inactive one with the same name still makes the name unclear, so "only one is active" does not decide it
  if (candidates.length === 1) return usable(candidates[0]) ? { id: String(candidates[0]._id) } : off(candidates[0]);
  return choose(candidates.filter(usable), pick(lang, `I could not find ${inactive ? 'a' : 'an available'} product called "${name}".`, `"${name}" naam ka koi ${inactive ? '' : 'available '}product nahi mila.`));
};
