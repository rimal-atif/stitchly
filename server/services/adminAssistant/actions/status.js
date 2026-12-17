import ApiError from '../../../utils/ApiError.js';
import { setCategoryStatus } from '../../categoryAdminService.js';
import { setProductStatus } from '../../productAdminService.js';
import { getCategoryStatusImpact, getProductStatusImpact } from '../../statusImpactService.js';
import { productStatusVersion, sameVersion } from '../../fieldVersions.js';
import { words } from '../args.js';
import { categoriesNamed, findCategoryTarget } from '../categoryTarget.js';
import { formatRs, pick, plural } from '../format.js';
import { findProductTarget } from '../productTarget.js';
import { directionIn } from '../statusWords.js';

/*
 * Switching one product or one category on or off. It ends in setProductStatus() / setCategoryStatus(), which write the
 * status of that one record and nothing else. The figures in the preview come from statusImpactService.js and are part of
 * what must stay the same until it is confirmed; they are read once more right before the write.
 */
const URDU = /[؀-ۿ]/;
const state = (isActive) => (isActive ? 'Active' : 'Inactive');
const shown = (visible, lang) => (visible ? pick(lang, 'Yes', 'Haan') : pick(lang, 'No', 'Nahi'));
const names = (list) => list.join(', ');

// When the effect cannot be read, nothing is offered: a preview without it would be misleading
const read = async (run) => {
  try {
    return await run();
  } catch (err) {
    console.error(`[admin-assistant] status impact could not be read: ${err?.name || 'Error'}`);
    throw new ApiError(409, 'The effect on products and Pending orders could not be checked, so this is not possible right now. Nothing was changed.', { code: 'IMPACT_UNKNOWN' });
  }
};

/** The admin must have written the direction, now or in the request this message completes */
const meant = (name, key, on) => (args, { lang, message, draft }) => {
  const said = directionIn(message, /^item:/i.test(args[key] || '') ? '' : args[key]);
  if (said === (on ? 'on' : 'off') || (!said && (draft?.tool === name || URDU.test(message)))) return '';
  return pick(lang, `Should this ${key} be activated or deactivated? Please write it with its name, for example "deactivate ${key} Rose".`, `Is ${key} ko activate karna hai ya deactivate? Naam ke sath likhein, jaise "${key} Rose ko deactivate kar do".`);
};

const broken = (lang) => pick(lang, 'The categories above it are not set up correctly (one is missing or they form a loop), so the effect cannot be worked out. Please correct the parent category first. Nothing was changed.', 'Is ke upar ki categories theek set nahi (koi ghayab hai ya loop hai), is liye asar maloom nahi ho sakta. Pehle parent category theek karein. Kuch change nahi hua.');
const same = (what, on, lang) => pick(lang, `${what} is already ${state(on).toLowerCase()}. Nothing was changed.`, `${what} pehle se ${state(on).toLowerCase()} hai. Kuch change nahi hua.`);
const now = (what, on, lang) => pick(lang, `${what} is now ${state(on).toLowerCase()}.`, `${what} ab ${state(on).toLowerCase()} hai.`);
const ordersFact = (n) => ({ label: 'Pending orders affected', value: String(n) });
const ordersWarning = (n, lang) => pick(lang,
  `${plural(n, 'Pending order')} ${n === 1 ? 'contains' : 'contain'} what this hides. ${n === 1 ? 'It is' : 'They are'} not changed or cancelled, but the automatic order check does not confirm an order with a hidden product, so ${n === 1 ? 'it' : 'they'} may need your manual review.`,
  `${n} Pending order${n === 1 ? '' : 's'} mein ye cheezein hain. Order change ya cancel nahi hoga, lekin automatic check hidden product wale order ko confirm nahi karta, is liye aap ko khud review karna par sakta hai.`);
const noMessages = (lang) => pick(lang, 'No order is changed and no message is sent to customers.', 'Koi order change nahi hota aur customers ko koi message nahi jata.');

// ---------- products ----------
const productAction = (on) => {
  const name = on ? 'activate_product' : 'deactivate_product';
  return {
    name,
    about: on ? 'Switch one inactive product on, so customers can see and buy it again ("activate, enable, unhide, active kar do").' : 'Switch one product off, so customers no longer see it ("deactivate, disable, hide, band kar do, inactive kar do"). Nothing is deleted.',
    args: { product: words(120, 'product name exactly as the admin wrote it, or item:N from the previous answer; leave out when not given') },
    target: 'product',
    targetType: 'product',
    meant: meant(name, 'product', on),
    find: async ({ product }, ctx) => {
      const found = await findProductTarget(product, ctx, { inactive: true });
      if (found.id || found.blocks.length || !product || /^item:/i.test(product)) return found;
      // "disable Eastern Wear": the name of a category, not of a product
      const category = (await categoriesNamed(product)).find((c) => c.name.toLowerCase() === product.toLowerCase());
      if (!category) return found;
      const verb = on ? 'activate' : 'deactivate';
      return { ask: pick(ctx.lang, `There is no product called "${product}", but there is a category. For the category please write "${verb} category ${category.name}".`, `"${product}" naam ka product nahi, category hai. Category ke liye likhein: "category ${category.name} ko ${verb} kar do".`), blocks: [] };
    },
    load: (id) => read(() => getProductStatusImpact(id)),
    values: () => ({ values: {} }),
    blocked: (r, _values, lang) => (r.product.isActive === on ? same(r.product.name, on, lang) : r.broken ? broken(lang) : ''),
    version: (r) => r.version,
    stale: (lang) => pick(lang, 'The status of this product, its category or its Pending orders changed after the preview, so nothing was done.', 'Preview ke baad is product ka status, category ya Pending orders change ho gaye, is liye kuch nahi kiya gaya.'),
    label: (r) => r.product.name,
    card: ({ product: p, ...r }, _values, lang) => ({
      title: on ? pick(lang, 'Activate product', 'Product activate') : pick(lang, 'Deactivate product', 'Product deactivate'),
      target: { label: 'Product', value: p.name, link: { to: `/admin/products/${p._id}` } },
      facts: [
        { label: 'Category', value: r.category ? `${r.category.name}${r.category.isActive ? '' : ' (inactive)'}` : 'No category' },
        { label: 'Price', value: p.salePrice ? `${formatRs(p.salePrice)} (was ${formatRs(p.price)})` : formatRs(p.price) },
        { label: 'Stock', value: p.stock.toLocaleString('en-US') },
        { label: 'Product number', value: `#${String(p._id).slice(-6)}` },
        ordersFact(r.pendingOrders),
      ],
      changes: [{ label: 'Status', from: state(p.isActive), to: state(on) }, { label: 'Shown in the shop', from: shown(r.visible, lang), to: shown(r.visibleAfter, lang) }],
      impact: [
        on
          ? pick(lang, 'Price, stock, pictures, sizes and reviews stay exactly as they are.', 'Price, stock, tasveerein, sizes aur reviews waise hi rahenge.')
          : pick(lang, 'Customers can no longer see or buy it. Nothing is deleted: price, stock, pictures, sizes, reviews and past orders stay, and it can be activated again.', 'Customers ise dekh ya khareed nahi sakenge. Kuch delete nahi hota: price, stock, tasveerein, sizes, reviews aur purane orders rahenge, aur ise phir activate kar sakte hain.'),
        noMessages(lang),
      ],
      warnings: [
        ...(on && !r.visibleAfter ? [r.category
          ? pick(lang, `Customers still will not see it, because this category is inactive: ${names(r.hiddenBy)}.`, `Customers ko phir bhi nazar nahi aayega, kyunke ye category inactive hai: ${names(r.hiddenBy)}.`)
          : pick(lang, 'Customers still will not see it, because it has no category.', 'Customers ko phir bhi nazar nahi aayega, kyunke is ki koi category nahi.')] : []),
        ...(!on && r.pendingOrders ? [ordersWarning(r.pendingOrders, lang)] : []),
      ],
    }),
    run: async (r, _values, { admin, expected }) => {
      const id = String(r.product._id);
      const latest = await read(() => getProductStatusImpact(id));
      if (!latest || !sameVersion(latest.version, expected)) throw new ApiError(409, 'This product was changed meanwhile', { code: 'PRODUCT_STATUS_CHANGED' });
      await setProductStatus(id, admin, on, { expected: productStatusVersion(expected) });
    },
    snapshot: (r) => ({ isActive: r.product.isActive }),
    affected: (r) => ({ pendingOrders: r.pendingOrders }),
    done: (after) => after.product.isActive === on,
    success: (after, _values, lang) => [
      now(after.product.name, on, lang),
      after.visible ? pick(lang, 'Customers can see it.', 'Customers ise dekh sakte hain.') : pick(lang, 'Customers cannot see it.', 'Customers ise nahi dekh sakte.'),
      ...(!on && after.pendingOrders ? [pick(lang, `Please check ${plural(after.pendingOrders, 'Pending order')} with this product.`, `Is product wale ${after.pendingOrders} Pending order check kar lein.`)] : []),
    ].join(' '),
  };
};

// ---------- categories ----------
const categoryAction = (on) => {
  const name = on ? 'activate_category' : 'deactivate_category';
  return {
    name,
    about: on ? 'Switch one inactive category on, so customers can see it and its products again ("activate, enable, unhide, active kar do").' : 'Switch one category off, so customers no longer see it, its subcategories and their products ("deactivate, disable, temporarily hide, band kar do"). Nothing is deleted.',
    args: { category: words(60, 'category name exactly as the admin wrote it, or item:N from the previous answer; leave out when not given') },
    target: 'category',
    targetType: 'category',
    meant: meant(name, 'category', on),
    find: ({ category }, ctx) => findCategoryTarget(category, ctx),
    load: (id) => read(() => getCategoryStatusImpact(id)),
    values: () => ({ values: {} }),
    blocked: (r, _values, lang) => (r.category.isActive === on ? same(r.category.name, on, lang) : r.broken ? broken(lang) : ''),
    version: (r) => r.version,
    stale: (lang) => pick(lang, 'This category, its subcategories, its products or their Pending orders changed after the preview, so nothing was done.', 'Preview ke baad ye category, is ki subcategories, products ya Pending orders change ho gaye, is liye kuch nahi kiya gaya.'),
    label: (r) => r.category.name,
    card: ({ category, counts: n, ...r }, _values, lang) => ({
      title: on ? pick(lang, 'Activate category', 'Category activate') : pick(lang, 'Deactivate category', 'Category deactivate'),
      target: { label: 'Category', value: category.name, link: { to: '/admin/categories' } },
      facts: [
        { label: 'Parent category', value: r.parents.length ? [...r.parents].reverse().join(' › ') : 'None (main category)' },
        { label: 'Subcategories affected', value: `${n.affectedSubcategories} of ${n.subcategories}` },
        { label: 'Products affected', value: `${n.affectedProducts} of ${n.products}` },
        ordersFact(n.pendingOrders),
      ],
      changes: [{ label: 'Status', from: state(category.isActive), to: state(on) }, { label: 'Shown in the shop', from: shown(r.visible, lang), to: shown(r.visibleAfter, lang) }],
      impact: [
        on
          ? pick(lang, 'Only the status of this category changes. Subcategories and products that are active themselves become visible with it.', 'Sirf is category ka status change hota hai. Jo subcategories aur products khud active hain wo is ke sath nazar aane lagenge.')
          : pick(lang, 'Only the status of this category changes. Its subcategories and products keep their own status, but customers cannot see or buy them while it is inactive. Nothing is deleted.', 'Sirf is category ka status change hota hai. Subcategories aur products ka apna status wahi rehta hai, lekin jab tak ye inactive hai customers unhein dekh ya khareed nahi sakte. Kuch delete nahi hota.'),
        ...(n.inactiveSubcategories || n.inactiveProducts ? [pick(lang, `Already inactive on their own, and they stay so: ${plural(n.inactiveSubcategories, 'subcategory', 'subcategories')} and ${plural(n.inactiveProducts, 'product')}.`, `Ye pehle se khud inactive hain aur waise hi rahenge: ${n.inactiveSubcategories} subcategories aur ${n.inactiveProducts} products.`)] : []),
        noMessages(lang),
      ],
      warnings: [
        ...(r.hiddenBy.length ? [on
          ? pick(lang, `Customers still will not see it, because a category above it is inactive: ${names(r.hiddenBy)}.`, `Customers ko phir bhi nazar nahi aayegi, kyunke upar wali category inactive hai: ${names(r.hiddenBy)}.`)
          : pick(lang, `Customers already cannot see it, because a category above it is inactive: ${names(r.hiddenBy)}.`, `Customers ko pehle hi nazar nahi aa rahi, kyunke upar wali category inactive hai: ${names(r.hiddenBy)}.`)] : []),
        ...(!on && n.pendingOrders ? [ordersWarning(n.pendingOrders, lang)] : []),
      ],
    }),
    run: async (r, _values, { admin, expected }) => {
      const id = String(r.category._id);
      const latest = await read(() => getCategoryStatusImpact(id));
      if (!latest || !sameVersion(latest.version, expected)) throw new ApiError(409, 'This category was changed meanwhile', { code: 'CATEGORY_CHANGED' });
      await setCategoryStatus(id, admin, on, { expected: expected.tree });
      return latest;
    },
    snapshot: (r) => ({ isActive: r.category.isActive }),
    affected: (r) => r.counts,
    done: (after) => after.category.isActive === on,
    success: (after, _values, lang, was) => {
      const { affectedSubcategories: subs, affectedProducts: products, pendingOrders } = after.counts;
      const head = now(after.category.name, on, lang);
      // Switching it back must affect exactly the same records, unless something else changed at the same moment
      if (after.version.records !== was.version.records || subs !== was.counts.affectedSubcategories) return `${head} ${pick(lang, 'Its subcategories, products or orders changed at the same moment, so the figures of the preview are no longer exact. Please look at the category.', 'Isi waqt is ki subcategories, products ya orders bhi change hue, is liye preview ke figures ab bilkul sahi nahi. Category dekh lein.')}`;
      return [
        head,
        on && !after.visible
          ? pick(lang, 'Customers still cannot see it, because a category above it is inactive.', 'Customers ko abhi bhi nazar nahi aati, kyunke upar wali category inactive hai.')
          : pick(lang, `${on ? 'Visible again with it' : 'Hidden with it'}: ${plural(subs, 'subcategory', 'subcategories')} and ${plural(products, 'product')}.`, `Is ke sath ${on ? 'nazar aane lage' : 'chup gaye'}: ${subs} subcategories aur ${products} products.`),
        ...(!on && pendingOrders ? [pick(lang, `Please check ${plural(pendingOrders, 'Pending order')} with these products.`, `In products wale ${pendingOrders} Pending orders check kar lein.`)] : []),
      ].join(' ');
    },
  };
};

export default [productAction(true), productAction(false), categoryAction(true), categoryAction(false)];
