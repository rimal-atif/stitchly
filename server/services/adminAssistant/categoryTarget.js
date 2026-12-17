import { listCategories } from '../categoryAdminService.js';
import { pick, plural } from './format.js';
import { askWhich, pointedAt } from './actions/target.js';

/*
 * Which category a change or question is about. Like productTarget.js: one match is used by its id, several are always a
 * question, and nothing is picked because it happens to be the first.
 */
const CHOICES = 20;

export const categoryItem = (c) => ({
  title: c.name,
  detail: [c.parentCategory?.name ? `in ${c.parentCategory.name}` : 'Main category', plural(c.productCount, 'product')].join(' · '),
  badge: c.isActive ? 'Active' : 'Inactive',
  tone: c.isActive ? 'on' : 'off',
  ref: { type: 'category', id: String(c._id) },
});

/** Categories with exactly this name, otherwise those containing it */
export const categoriesNamed = async (value) => {
  const name = value.trim().replace(/\s+/g, ' ').toLowerCase();
  const short = name.replace(/^the\s+/, '').replace(/^category\s+(?=\S)/, '').replace(/\s+category$/, '');
  const all = await listCategories();
  for (const n of [name, short]) {
    const exact = all.filter((c) => c.name.toLowerCase() === n);
    if (exact.length) return exact;
  }
  return short.length < 2 ? [] : all.filter((c) => c.name.toLowerCase().includes(short));
};

/** @returns { id } or { ask, blocks } */
export const findCategoryTarget = async (value, ctx) => {
  const { lang } = ctx;
  const none = pick(lang, 'Which category do you mean? Please write its full name.', 'Kaunsi category? Poora naam likh dein.');
  const at = pointedAt('category', value, ctx);
  if (at.id) return { id: at.id };
  if (at.choose) {
    const shown = new Map((await listCategories()).map((c) => [String(c._id), c]));
    return askWhich(lang, 'category', at.choose.slice(0, CHOICES).map((id) => shown.get(id)).filter(Boolean).map(categoryItem), none);
  }
  if (!at.value) return { ask: none, blocks: [] };
  const found = await categoriesNamed(at.value);
  if (found.length === 1) return { id: String(found[0]._id) };
  if (found.length > CHOICES) return { ask: none, blocks: [] };
  return askWhich(lang, 'category', found.map(categoryItem), pick(lang, `I could not find a category called "${at.value}". Nothing was changed.`, `"${at.value}" naam ki koi category nahi mili. Kuch change nahi hua.`));
};
