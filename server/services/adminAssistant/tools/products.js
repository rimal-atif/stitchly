import { getInventorySummary, listInventory } from '../../inventoryService.js';
import { getInventoryInsights } from '../../inventoryInsightsService.js';
import { getProductById, listProducts } from '../../productAdminService.js';
import { listCategories } from '../../categoryAdminService.js';
import { getCategoryStatusImpact, getProductStatusImpact } from '../../statusImpactService.js';
import { LOW_STOCK_THRESHOLD, withDescendants } from '../../catalogService.js';
import { listReviews } from '../../reviewAdminService.js';
import { REVIEWS_REQUIRE_APPROVAL } from '../../../config/reviews.js';
import { isOnSale, sellingPrice } from '../../../utils/pricing.js';
import { findCategory, findProduct, fromRefs } from '../lookup.js';
import { categoriesNamed, categoryItem } from '../categoryTarget.js';
import { oneOf, whole, words } from '../args.js';
import { figures, formatRs, list, pick, plural, productItem, reviewItem } from '../format.js';

const CATEGORY_ARG = words(60, 'category name');
const PRODUCT_ARG = words(120, 'product name, or item:N from the previous answer');
const noCategory = (lang, name) => ({ text: pick(lang, `There is no category matching "${name}".`, `"${name}" naam ki koi category nahi mili.`), blocks: [] });

// The list services take one category; asking for a main category also means its subcategories
const acrossCategories = async (category, load, compare, limit) => {
  if (!category) return load({});
  const pages = await Promise.all(category.ids.map((id) => load({ category: id })));
  return { products: pages.flatMap((p) => p.products).sort(compare).slice(0, limit), total: pages.reduce((s, p) => s + p.total, 0) };
};
const byName = (a, b) => a.name.localeCompare(b.name);
const byStock = (a, b) => a.stock - b.stock || byName(a, b);
const COMPARE = { newest: (a, b) => b.createdAt - a.createdAt, price_asc: (a, b) => a.price - b.price, price_desc: (a, b) => b.price - a.price, name_asc: byName, stock_asc: byStock };

/** The product meant by a name or item:N → { id } or the { answer } to give instead. */
const oneProduct = async (value, { lang, refs }) => {
  const found = await findProduct(value, refs);
  if (found.id) return found;
  if (!found.choices.length) return { answer: { text: pick(lang, `I could not find a product matching "${value}".`, `"${value}" naam ka koi product nahi mila.`), blocks: [] } };
  return {
    answer: {
      text: pick(lang, `${plural(found.choices.length, 'product')} match "${value}". Which one do you mean?`, `"${value}" se ${found.choices.length} products milte hain. Kaunsa dekhna hai?`),
      blocks: [list('Matching products', found.choices.map((p) => productItem(p, { value: formatRs(sellingPrice(p)) })))],
    },
  };
};

const searchProducts = {
  name: 'search_products',
  about: 'Find products by name, fabric, category, stock or active/inactive status, with price and stock.',
  args: {
    search: words(80, 'words from the product name'), category: CATEGORY_ARG, stock: oneOf(['in', 'low', 'out']), status: oneOf(['active', 'inactive']),
    sort: oneOf(Object.keys(COMPARE)), limit: whole(1, 20),
  },
  run: async ({ search = '', category: wanted, stock, status, sort = 'newest', limit = 10 }, { lang }) => {
    const category = wanted ? await findCategory(wanted) : null;
    if (wanted && !category) return noCategory(lang, wanted);
    const { products, total } = await acrossCategories(category, async (extra) => {
      const r = await listProducts({ search, stock, status, sort, limit, ...extra });
      return { products: r.products, total: r.pagination.total };
    }, COMPARE[sort], limit);
    const what = pick(lang,
      [status, stock === 'out' ? 'out-of-stock' : stock === 'low' ? 'low-stock' : '', 'products', search && `matching "${search}"`, category && `in ${category.name}`].filter(Boolean).join(' '),
      [search && `"${search}"`, category && `${category.name} mein`, status, stock === 'out' ? 'out of stock' : stock === 'low' ? 'low stock' : '', 'products'].filter(Boolean).join(' '));
    if (!total) return { text: pick(lang, `There are no ${what}.`, `${what}: koi nahi mila.`), blocks: [] };
    const shown = products.length < total ? pick(lang, ` Showing ${products.length}.`, ` ${products.length} dikha raha hoon.`) : '';
    return {
      text: `${pick(lang, `${total.toLocaleString('en-PK')} ${total === 1 ? what.replace('products', 'product') : what}.`, `${what}: ${total} mile hain.`)}${shown}`,
      blocks: [list('Products', products.map((p) => productItem(p, { value: formatRs(sellingPrice(p)) })), { more: { to: '/admin/products', search: search ? { search } : {} } })],
    };
  },
};

const productDetails = {
  name: 'product_details',
  about: 'One product: whether it is active and shown in the shop, regular price, sale price, available stock, sizes, colours, category and rating.',
  args: { product: PRODUCT_ARG },
  required: ['product'],
  run: async ({ product }, ctx) => {
    const { lang } = ctx;
    const found = await oneProduct(product, ctx);
    if (!found.id) return found.answer;
    const p = (await getProductById(found.id)).toObject();
    const visible = (await getProductStatusImpact(found.id))?.visible;
    const level = p.stock <= 0
      ? 'out of stock'
      : p.stock <= LOW_STOCK_THRESHOLD ? pick(lang, `low on stock (${p.stock} left)`, `kam stock mein (${p.stock} baqi)`) : pick(lang, `in stock (${p.stock})`, `stock mein (${p.stock})`);
    return {
      text: pick(lang,
        `${p.name} is ${level} and sells for ${formatRs(sellingPrice(p))}.${p.isActive ? '' : ' It is inactive, so customers cannot see it.'}`,
        `${p.name} ${level} hai, price ${formatRs(sellingPrice(p))}.${p.isActive ? '' : ' Ye inactive hai, customers ko nazar nahi aata.'}`),
      blocks: [
        list('Product', [productItem(p)]),
        figures('Details', [
          ['Status', p.isActive ? 'Active' : 'Inactive', visible ? 'shown in the shop' : p.isActive ? 'hidden, because its category is not shown' : 'hidden from customers'],
          ['Price', formatRs(sellingPrice(p)), isOnSale(p) ? `Sale, regular ${formatRs(p.price)}` : ''],
          ['Regular price', formatRs(p.price)],
          ['Sale price', p.salePrice ? formatRs(p.salePrice) : 'None'],
          ['Stock', p.stock, 'shared by all sizes and colours'],
          ['Category', [p.category?.parentCategory?.name, p.category?.name].filter(Boolean).join(' › ') || '—'],
          ['Sizes', p.sizes.join(', ') || '—'],
          ['Colours', p.colors.join(', ') || '—'],
          ['Rating', p.ratingCount ? `${p.ratingAverage.toFixed(1)} / 5` : 'No reviews', p.ratingCount ? plural(p.ratingCount, 'review') : ''],
        ]),
      ],
    };
  },
};

const stockList = {
  name: 'stock_list',
  about: `Products that are low on stock (1 to ${LOW_STOCK_THRESHOLD} left) or out of stock.`,
  args: { level: oneOf(['low', 'out']), category: CATEGORY_ARG, limit: whole(1, 20) },
  required: ['level'],
  run: async ({ level, category: wanted, limit = 20 }, { lang }) => {
    const category = wanted ? await findCategory(wanted) : null;
    if (wanted && !category) return noCategory(lang, wanted);
    const { products, total } = await acrossCategories(category, async (extra) => {
      const r = await listInventory({ stock: level, sort: 'stock_asc', limit, ...extra });
      return { products: r.products, total: r.pagination.total };
    }, byStock, limit);
    const where = category ? pick(lang, ` in ${category.name}`, ` (${category.name})`) : '';
    const name = level === 'low' ? pick(lang, `low on stock (${LOW_STOCK_THRESHOLD} or fewer left)`, `kam stock mein (${LOW_STOCK_THRESHOLD} ya kam)`) : 'out of stock';
    if (!total) return { text: pick(lang, `No products${where} are ${name}.`, `Koi product${where} ${name} nahi hai.`), blocks: [] };
    const shown = products.length < total ? pick(lang, ` Showing ${products.length}.`, ` ${products.length} dikha raha hoon.`) : '';
    return {
      text: pick(lang, `${plural(total, 'product')}${where} ${total === 1 ? 'is' : 'are'} ${name}.${shown}`, `${total} products${where} ${name} hain.${shown}`),
      blocks: [list(level === 'low' ? 'Low stock' : 'Out of stock', products.map((p) => productItem(p)), { more: { to: '/admin/inventory', search: { stock: level } } })],
    };
  },
};

const inventorySummary = {
  name: 'inventory_summary',
  about: 'Total units in stock and how many products are low or out of stock, also per category.',
  args: {},
  run: async (_args, { lang }) => {
    const [s, insights] = await Promise.all([getInventorySummary(), getInventoryInsights({ view: 'all' })]);
    const rows = new Map();
    for (const i of insights.items) {
      const key = i.category || 'No category';
      const row = rows.get(key) || { products: 0, units: 0, low: 0, out: 0 };
      row.products += 1;
      row.units += Math.max(0, i.stock || 0);
      if (i.flags.lowStock) row.low += 1;
      if (i.flags.outOfStock) row.out += 1;
      rows.set(key, row);
    }
    return {
      text: pick(lang,
        `${plural(s.totalStock, 'unit')} in stock across ${plural(s.totalProducts, 'product')}. ${s.lowStock} ${s.lowStock === 1 ? 'is' : 'are'} low on stock and ${s.outOfStock} ${s.outOfStock === 1 ? 'is' : 'are'} out of stock.`,
        `${s.totalProducts} products ke ${s.totalStock} units stock mein hain. ${s.lowStock} kam stock mein aur ${s.outOfStock} out of stock hain.`),
      blocks: [
        figures('Inventory', [['Products', s.totalProducts], ['Units in stock', s.totalStock], ['Low stock', s.lowStock, `${LOW_STOCK_THRESHOLD} or fewer`], ['Out of stock', s.outOfStock]]),
        list('By category', [...rows].sort((a, b) => b[1].units - a[1].units).map(([name, r]) => ({
          title: name,
          detail: [plural(r.products, 'product'), r.low && `${r.low} low`, r.out && `${r.out} out of stock`].filter(Boolean).join(' · '),
          value: plural(r.units, 'unit'),
        })), { more: { to: '/admin/inventory', search: {} } }),
      ],
    };
  },
};

const slowProducts = {
  name: 'slow_products',
  about: 'Slow-moving products: in stock for the whole period without a single sale.',
  args: { days: whole(7, 180, 'how many days of sales to look at'), limit: whole(1, 20) },
  run: async ({ days, limit = 10 }, { lang }) => {
    const r = await getInventoryInsights({ view: 'slow', periodDays: days });
    const period = r.period.days;
    if (!r.enoughHistoryForSlowMoving) {
      return {
        text: pick(lang,
          `There is not enough order history to name slow-moving products reliably: ${plural(r.summary.storeOrders, 'order')} in the last ${period} days, and at least 20 are needed.`,
          `Slow-moving products batane ke liye order history kafi nahi: pichle ${period} din mein ${r.summary.storeOrders} orders hain, kam az kam 20 chahiye.`),
        blocks: [],
      };
    }
    if (!r.items.length) return { text: pick(lang, `There are no slow-moving products in the last ${period} days.`, `Pichle ${period} din mein koi slow-moving product nahi.`), blocks: [] };
    return {
      text: pick(lang,
        `${plural(r.items.length, 'product')} had no sales in the last ${period} days with more than ${LOW_STOCK_THRESHOLD} in stock. Products added during that time are not judged.`,
        `${r.items.length} products pichle ${period} din mein bilkul nahi bike aur stock mein maujood hain. Is dauran add hue products shamil nahi.`),
      blocks: [list(`No sales in ${period} days`, [...r.items].sort((a, b) => b.stock - a.stock).slice(0, limit).map((i) => productItem(i, { value: formatRs(i.price) })), { more: { to: '/admin/automation', search: { tab: 'inventory' } } })],
    };
  },
};

const categoriesOverview = {
  name: 'categories_overview',
  about: 'Categories with their number of products and whether they are active. Sort by fewest or most products.',
  args: { sort: oneOf(['fewest', 'most', 'name']), status: oneOf(['active', 'inactive']), limit: whole(1, 20) },
  run: async ({ sort = 'name', status, limit = 20 }, { lang }) => {
    const all = await listCategories();
    const flat = all.map((c) => ({ _id: c._id, parentCategory: c.parentCategory?._id || null }));
    const own = new Map(all.map((c) => [String(c._id), c.productCount]));
    // A main category counts the products of its subcategories too, otherwise it would always look empty
    const rows = all
      .map((c) => ({ ...c, total: withDescendants(c._id, flat).reduce((s, id) => s + (own.get(id) || 0), 0) }))
      .filter((c) => !status || c.isActive === (status === 'active'));
    if (!rows.length) return { text: status ? pick(lang, `There are no ${status} categories.`, `Koi ${status} category nahi hai.`) : pick(lang, 'There are no categories.', 'Koi category nahi hai.'), blocks: [] };
    if (sort !== 'name') rows.sort((a, b) => (sort === 'fewest' ? a.total - b.total : b.total - a.total) || byName(a, b));
    const inactive = all.filter((c) => !c.isActive).length;
    const edge = rows.filter((c) => c.total === rows[0].total).map((c) => c.name);
    const names = `${edge.slice(0, 4).join(', ')}${edge.length > 4 ? ` +${edge.length - 4}` : ''}`;
    return {
      text: sort === 'name'
        ? pick(lang, `${plural(all.length, 'category', 'categories')}: ${all.length - inactive} active, ${inactive} inactive.`, `${all.length} categories hain: ${all.length - inactive} active, ${inactive} inactive.`)
        : pick(lang, `${names} ${edge.length === 1 ? 'has' : 'have'} the ${sort} products: ${rows[0].total}${edge.length > 1 ? ' each' : ''}.`, `Sab se ${sort === 'fewest' ? 'kam' : 'zyada'} products ${names} mein hain: ${rows[0].total}.`),
      blocks: [list('Categories', rows.slice(0, limit).map((c) => ({
        title: c.name,
        detail: [c.parentCategory?.name, c.subcategoryCount ? `includes ${plural(c.subcategoryCount, 'subcategory', 'subcategories')}` : ''].filter(Boolean).join(' · '),
        value: plural(c.total, 'product'),
        badge: c.isActive ? 'Active' : 'Inactive',
        tone: c.isActive ? 'on' : 'off',
        ref: { type: 'category', id: String(c._id) },
      })), { more: { to: '/admin/categories', search: {} } })],
    };
  },
};

const categoryStatus = {
  name: 'category_status',
  about: 'One category: whether it is active and shown in the shop, and which subcategories, products and Pending orders would be affected if it were deactivated (or activated).',
  args: { category: words(60, 'category name, or item:N from the previous answer') },
  required: ['category'],
  run: async ({ category: wanted }, { lang, refs }) => {
    const direct = fromRefs('category', wanted, refs);
    const found = direct ? [{ _id: direct.id }] : await categoriesNamed(wanted);
    if (found.length > 1) return { text: pick(lang, `${found.length} categories match "${wanted}". Which one do you mean?`, `"${wanted}" se ${found.length} categories milti hain. Kaunsi dekhni hai?`), blocks: [list('Matching categories', found.slice(0, 20).map(categoryItem))] };
    const r = found.length ? await getCategoryStatusImpact(found[0]._id) : null;
    if (!r) return noCategory(lang, wanted);
    const { category: c, counts: n } = r;
    const subs = plural(n.affectedSubcategories, 'subcategory', 'subcategories');
    const text = [
      pick(lang, `${c.name} is ${c.isActive ? 'active' : 'inactive'}.`, `${c.name} ${c.isActive ? 'active' : 'inactive'} hai.`),
      r.hiddenBy.length ? pick(lang, `Customers cannot see it either way, because a category above it is inactive: ${r.hiddenBy.join(', ')}.`, `Customers ko har surat nazar nahi aati, kyunke upar wali category inactive hai: ${r.hiddenBy.join(', ')}.`) : '',
      c.isActive
        ? pick(lang, `If it is deactivated, customers no longer see ${plural(n.affectedProducts, 'product')} and ${subs}, and ${plural(n.pendingOrders, 'Pending order')} would be affected.`, `Deactivate karne se customers ko ${n.affectedProducts} products aur ${n.affectedSubcategories} subcategories nazar nahi aayenge, aur ${n.pendingOrders} Pending orders par asar hoga.`)
        : pick(lang, `If it is activated, customers see ${plural(n.affectedProducts, 'product')} and ${subs} again.`, `Activate karne se customers ko ${n.affectedProducts} products aur ${n.affectedSubcategories} subcategories phir nazar aayenge.`),
      pick(lang, 'Nothing has been changed.', 'Kuch change nahi hua.'),
    ];
    return {
      text: text.filter(Boolean).join(' '),
      blocks: [
        list('Category', [{ title: c.name, detail: r.parents.length ? `in ${r.parents[0]}` : 'Main category', badge: c.isActive ? 'Active' : 'Inactive', tone: c.isActive ? 'on' : 'off', ref: { type: 'category', id: String(c._id) } }]),
        figures(c.isActive ? 'If it is deactivated' : 'If it is activated', [
          ['Subcategories affected', n.affectedSubcategories, `of ${n.subcategories}, ${n.inactiveSubcategories} inactive on their own`],
          ['Products affected', n.affectedProducts, `of ${n.products}, ${n.inactiveProducts} inactive on their own`],
          ['Pending orders affected', n.pendingOrders],
        ]),
        ...(r.affected.length ? [list(r.affected.length > 20 ? 'Products affected (first 20)' : 'Products affected', r.affected.slice(0, 20).map((p) => ({ title: p.name, detail: p.category, link: { to: `/admin/products/${p._id}` }, ref: { type: 'product', id: String(p._id) } })), { more: { to: '/admin/products', search: {} } })] : []),
      ],
    };
  },
};

const reviewsOverview = {
  name: 'reviews_overview',
  about: 'Recent customer reviews and how many are approved, hidden or waiting for moderation.',
  args: { status: oneOf(['approved', 'hidden', 'pending']), rating: whole(1, 5, 'stars'), product: PRODUCT_ARG, limit: whole(1, 20) },
  run: async ({ status, rating, product, limit = 5 }, ctx) => {
    const { lang } = ctx;
    let id = '';
    if (product) {
      const found = await oneProduct(product, ctx);
      if (!found.id) return found.answer;
      id = found.id;
    }
    // A review has one switch (approved or not): one nobody has looked at yet and a hidden one are stored the same way
    const r = await listReviews({ status: status === 'pending' ? 'hidden' : status, rating, product: id, limit });
    const { approved, hidden } = r.counts;
    const moderation = REVIEWS_REQUIRE_APPROVAL
      ? pick(lang, `${hidden} waiting for approval or hidden.`, `${hidden} approval ke intezar mein ya hidden.`)
      : pick(lang, `${hidden} hidden. New reviews are published at once, so none wait for moderation.`, `${hidden} hidden. Naye reviews foran publish hote hain, is liye moderation ke liye koi pending nahi.`);
    const filtered = status || rating || product;
    return {
      text: `${pick(lang, `Reviews: ${approved} approved, `, `Reviews: ${approved} approved, `)}${moderation}${filtered ? pick(lang, ` ${plural(r.pagination.total, 'review')} for this question.`, ` Is sawal ke liye ${r.pagination.total} reviews.`) : ''}`,
      blocks: [
        figures('Reviews', [['Approved', approved], REVIEWS_REQUIRE_APPROVAL ? ['Waiting or hidden', hidden] : ['Hidden', hidden], ...(REVIEWS_REQUIRE_APPROVAL ? [] : [['Waiting for moderation', 0, 'approval first is off']])]),
        ...(r.reviews.length ? [list('Latest reviews', r.reviews.map(reviewItem), { more: { to: '/admin/reviews', search: {} } })] : []),
      ],
    };
  },
};

export default [searchProducts, productDetails, stockList, inventorySummary, slowProducts, categoriesOverview, categoryStatus, reviewsOverview];
