import { adminAssistantSettings } from '../../../config/adminAssistant.js';
import { isOnSale, sellingPrice } from '../../../utils/pricing.js';
import { MAX_PRICE, validatePriceInput } from '../../../utils/validators.js';
import { priceVersion, sameVersion } from '../../fieldVersions.js';
import { getProductById, setProductPrice } from '../../productAdminService.js';
import { countPendingOrdersWith } from '../../statusImpactService.js';
import { oneOf, whole, words } from '../args.js';
import { formatRs, pick, plural } from '../format.js';
import { PRICE_FIELDS, PRICE_OPERATIONS, PRICE_UNITS, priceRequestIn } from '../priceWords.js';
import { findProductTarget } from '../productTarget.js';

/*
 * The regular or the sale price of one product: set, increase, decrease (by rupees or percent), or end the sale. It exists only
 * while ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED is on. The amount is read from the admin's own words (priceWords.js), the new
 * price is calculated here from the price in the database, and productAdminService.setProductPrice() writes it only while
 * both prices are still those of the preview. Nothing is rounded: a percentage that does not give whole rupees is not used.
 */
const num = (n) => n.toLocaleString('en-US');
const rs = (n) => `Rs ${num(n)}`;
const orNone = (n, lang) => (n ? rs(n) : pick(lang, 'None', 'Koi nahi'));
const fieldName = (field) => (field === 'sale' ? 'sale price' : 'regular price');
const currentOf = (prices, field) => (field === 'sale' ? prices.salePrice : prices.price);

/** Both prices as they would be; null where a relative change of a missing sale price makes no sense */
const pricesAfter = (now, { field, operation, amount, unit }) => {
  if (operation === 'remove') return { ...now, salePrice: null };
  const from = currentOf(now, field);
  if (operation !== 'set' && !from) return null;
  const difference = unit === 'percent' ? (from * amount) / 100 : amount;
  const value = { set: amount, increase: from + difference, decrease: from - difference }[operation];
  return field === 'sale' ? { ...now, salePrice: value } : { ...now, price: value };
};
const wholeRupees = (prices, field) => Number.isSafeInteger(currentOf(prices, field));

const differenceOf = (from, to) => ({ amount: to - from, percent: ((to - from) / from) * 100 });
const percent = (n) => `${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
const signed = ({ amount, percent: p }) => (amount ? `${amount > 0 ? '+' : '−'}${rs(Math.abs(amount))} (${amount > 0 ? '+' : '−'}${percent(p)})` : 'Rs 0 (0%)');
// What the size of a change is measured on: the regular price itself, or what customers pay when it is about the sale price
const comparedOf = (now, next, field) => (field === 'sale' ? [sellingPrice(now), sellingPrice(next)] : [now.price, next.price]);

const operationText = ({ field, operation, amount, unit }, lang) => {
  const by = unit === 'percent' ? `${num(amount ?? 0)}%` : rs(amount ?? 0);
  return {
    set: pick(lang, `Set the ${fieldName(field)} to ${by}`, `${fieldName(field)} ${by} karna`),
    increase: pick(lang, `Increase the ${fieldName(field)} by ${by}`, `${fieldName(field)} ${by} barhana`),
    decrease: pick(lang, `Decrease the ${fieldName(field)} by ${by}`, `${fieldName(field)} ${by} kam karna`),
    remove: pick(lang, 'Remove the sale price', 'Sale price hatana'),
  }[operation];
};

const nothing = (lang) => pick(lang, 'Nothing was changed.', 'Kuch change nahi hua.');
const noSale = (p, lang) => pick(lang, `${p.name} has no sale price.`, `${p.name} ki koi sale price nahi.`);
const notWhole = (p, values, next, lang) => {
  const exact = currentOf(next, values.field).toLocaleString('en-US', { maximumFractionDigits: 4 });
  return pick(lang, `That would make the ${fieldName(values.field)} of ${p.name} Rs ${exact}, which is not a whole number of rupees, and prices are never rounded for you.`, `Is se ${p.name} ki ${fieldName(values.field)} Rs ${exact} banti hai, jo poore rupay nahi, aur price khud round nahi ki jati.`);
};

const EXAMPLE = { en: 'Please write one whole amount in rupees, for example 5000.', ur: 'Ek poori raqam rupay mein likhein, jaise 5000.' };
const askAmount = (p, { field, operation }, lang) => {
  const now = orNone(currentOf(priceVersion(p), field), lang);
  const what = fieldName(field);
  if (operation === 'increase' || operation === 'decrease') {
    return pick(lang, `By how much should the ${what} of ${p.name} (now ${now}) ${operation}? Please write a whole amount in rupees or a whole percentage, for example 500 or 10%.`, `${p.name} ki ${what} (abhi ${now}) kitni ${operation === 'increase' ? 'barhani' : 'kam karni'} hai? Poori raqam ya poora percent likhein, jaise 500 ya 10%.`);
  }
  return pick(lang, `What exactly should the ${what} of ${p.name} (now ${now}) be? ${EXAMPLE.en}`, `${p.name} ki ${what} (abhi ${now}) exactly kitni karni hai? ${EXAMPLE.ur}`);
};

/** Why these prices are not possible, or '' */
const problemWith = (p, values, lang) => {
  const now = priceVersion(p);
  const { field, operation } = values;
  if (operation === 'remove' && !now.salePrice) return `${noSale(p, lang)} ${nothing(lang)}`;
  const next = pricesAfter(now, values);
  if (!next) return `${noSale(p, lang)} ${nothing(lang)}`;
  const value = currentOf(next, field);
  const no = (en, ur) => `${pick(lang, en, ur)} ${nothing(lang)}`;
  if (operation !== 'remove') {
    if (!(value > 0)) return no(`The ${fieldName(field)} of ${p.name} would be ${value < 0 ? `−${rs(-value)}` : rs(0)}; a price must be greater than 0.`, `${p.name} ki ${fieldName(field)} ${value < 0 ? `−${rs(-value)}` : rs(0)} ho jayegi; price 0 se zyada honi chahiye.`);
    if (value > MAX_PRICE) return no(`The highest possible price is ${rs(MAX_PRICE)}.`, `Zyada se zyada price ${rs(MAX_PRICE)} ho sakti hai.`);
    if (!wholeRupees(next, field)) return `${notWhole(p, values, next, lang)} ${nothing(lang)}`;
    if (next.salePrice && next.salePrice >= next.price) {
      return field === 'sale'
        ? no(`A sale price must be lower than the regular price (${rs(next.price)}).`, `Sale price regular price (${rs(next.price)}) se kam honi chahiye.`)
        : no(`The regular price must stay above the sale price, which is ${rs(next.salePrice)}. Please change or remove the sale price first.`, `Regular price sale price (${rs(next.salePrice)}) se zyada honi chahiye. Pehle sale price change karein ya hatayein.`);
    }
  }
  // The shop's own rules have the last word. They also round, so a price that is not whole already is not touched from here.
  const { errors, data } = validatePriceInput({ price: next.price, salePrice: next.salePrice ?? '' });
  const error = Object.values(errors)[0];
  if (error) return no(`${error}.`, `${error}.`);
  if (!sameVersion(priceVersion(data), next)) return no(`The prices of ${p.name} are not whole rupees. Please correct them on the product page first.`, `${p.name} ki prices poore rupay mein nahi. Pehle product page par theek karein.`);
  return sameVersion(next, now) ? no(`The ${fieldName(field)} of ${p.name} is already ${rs(value)}.`, `${p.name} ki ${fieldName(field)} pehle se ${rs(value)} hai.`) : '';
};

const warningsFor = (p, now, next, values, pendingOrders, lang) => {
  const [from, to] = comparedOf(now, next, values.field);
  const d = differenceOf(from, to);
  const big = Math.abs(d.percent) >= adminAssistantSettings().largePriceChangePercent;
  const [was, pays] = [sellingPrice(now), sellingPrice(next)];
  return [
    ...(big ? [pick(lang,
      `This is a large ${d.amount > 0 ? 'increase' : 'decrease'}: from ${rs(from)} to ${rs(to)}, a difference of ${rs(Math.abs(d.amount))} (${percent(d.percent)}). Please check the amount before you confirm.`,
      `Ye bara ${d.amount > 0 ? 'izafa' : 'kami'} hai: ${rs(from)} se ${rs(to)}, farq ${rs(Math.abs(d.amount))} (${percent(d.percent)}). Confirm karne se pehle raqam check kar lein.`)] : []),
    ...(values.field === 'regular' && isOnSale(next) ? [pick(lang, `This product is on sale, so customers keep paying the sale price of ${rs(next.salePrice)}.`, `Ye product sale par hai, is liye customers sale price ${rs(next.salePrice)} hi denge.`)] : []),
    ...(pendingOrders && was !== pays ? [pick(lang,
      `${plural(pendingOrders, 'Pending order')} ${pendingOrders === 1 ? 'contains' : 'contain'} this product. ${pendingOrders === 1 ? 'It keeps its' : 'They keep their'} price, but the automatic order check does not confirm an order whose price differs from the current one, so ${pendingOrders === 1 ? 'it' : 'they'} may need your manual review.`,
      `${pendingOrders} Pending order mein ye product hai. Us ki price wahi rahegi, lekin automatic check mukhtalif price wale order ko confirm nahi karta, is liye aap ko khud review karna par sakta hai.`)] : []),
  ];
};

const loadProduct = async (id) => {
  const product = await getProductById(id).catch((err) => {
    if (err?.statusCode === 404) return null;
    throw err;
  });
  // Only for a notice, so a failed count does not stop anything
  return product && { product, pendingOrders: await countPendingOrdersWith(id).catch(() => 0) };
};

const changePrice = {
  name: 'change_price',
  enabled: () => adminAssistantSettings().priceActions,
  about: 'Change the regular price or the sale price of one product: set, increase or decrease it (by rupees or percent), or remove the sale price. The server reads the amount from the question itself, so give only the product, the field and the operation.',
  args: {
    product: words(120, 'product name exactly as the admin wrote it, or item:N from the previous answer; leave out when not given'),
    field: oneOf(PRICE_FIELDS),
    operation: oneOf(PRICE_OPERATIONS),
    amount: { ...whole(0, MAX_PRICE), internal: true },
    unit: { ...oneOf(PRICE_UNITS), internal: true },
  },
  target: 'product',
  targetType: 'product',
  settle: priceRequestIn,
  find: ({ product }, ctx) => findProductTarget(product, ctx, { inactive: true }),
  load: loadProduct,
  values: ({ field, operation, amount, unit }, { product: p }, { lang }) => {
    const given = { ...(operation ? { operation } : {}), ...(amount === undefined ? {} : { amount, unit }) };
    if (!field) return { ask: pick(lang, `Do you mean the regular price or the sale price of ${p.name}? Please write one of them.`, `${p.name} ki regular price ya sale price? Ek likhein.`), keep: given };
    if (operation === 'remove') return { values: { field: 'sale', operation } };
    if (!operation && amount !== undefined) {
      const by = unit === 'percent' ? `${num(amount)}%` : rs(amount);
      return { ask: pick(lang, `Should the ${fieldName(field)} of ${p.name} be set to ${by}, increased by ${by} or decreased by ${by}? Please write "set", "increase" or "decrease".`, `${p.name} ki ${fieldName(field)} ${by} set karni hai, barhani hai ya kam karni hai? "set", "increase" ya "decrease" likhein.`), keep: { field, ...given } };
    }
    if (amount === undefined || (operation === 'set' && unit === 'percent')) return { ask: askAmount(p, { field, operation }, lang), keep: { field, ...(operation ? { operation } : {}) } };
    const values = { field, operation, amount, unit };
    const exact = (reason) => ({ ask: `${reason} ${askAmount(p, { field, operation: 'set' }, lang)}`, keep: { field, operation: 'set' } });
    const next = pricesAfter(priceVersion(p), values);
    if (!next) return exact(noSale(p, lang));
    return currentOf(next, field) > 0 && currentOf(next, field) <= MAX_PRICE && !wholeRupees(next, field) ? exact(notWhole(p, values, next, lang)) : { values };
  },
  blocked: ({ product }, values, lang) => problemWith(product, values, lang),
  version: ({ product }) => priceVersion(product),
  stale: (lang) => pick(lang, 'The price or sale price of this product was changed after the preview, so nothing was done.', 'Preview ke baad is product ki price ya sale price change ho gayi, is liye kuch nahi kiya gaya.'),
  label: ({ product }) => product.name,
  card: ({ product: p, pendingOrders }, values, lang) => {
    const now = priceVersion(p);
    const next = pricesAfter(now, values);
    const [from, to] = comparedOf(now, next, values.field);
    return {
      title: { remove: pick(lang, 'Remove sale price', 'Sale price hatana') }[values.operation] || (values.field === 'sale' ? pick(lang, 'Change sale price', 'Sale price change') : pick(lang, 'Change regular price', 'Regular price change')),
      target: { label: 'Product', value: p.name, link: { to: `/admin/products/${p._id}` } },
      facts: [
        { label: 'Category', value: p.category?.name || 'No category' },
        { label: 'Product number', value: `#${String(p._id).slice(-6)}` },
        { label: 'Status', value: p.isActive ? 'Active' : 'Inactive' },
        { label: 'Operation', value: operationText(values, lang) },
        { label: 'Difference', value: signed(differenceOf(from, to)) },
      ],
      changes: [
        { label: 'Regular price', from: rs(now.price), to: rs(next.price) },
        { label: 'Sale price', from: orNone(now.salePrice, lang), to: orNone(next.salePrice, lang) },
        { label: 'Customers pay', from: rs(sellingPrice(now)), to: rs(sellingPrice(next)) },
      ],
      impact: [
        pick(lang, 'Existing orders keep their original item prices and totals. New orders use the price customers pay at that time.', 'Purane orders ki prices aur totals wahi rahenge. Naye orders us waqt ki price par honge.'),
        pick(lang, 'Only this price changes. If the price or sale price is changed before you confirm, this preview is refused and you get a new one; sales do not matter.', 'Sirf ye price change hogi. Confirm karne se pehle price ya sale price badal gayi to ye preview reject hoga aur naya milega; sales se farq nahi parta.'),
      ],
      warnings: warningsFor(p, now, next, values, pendingOrders, lang),
    };
  },
  run: ({ product }, values, { admin, expected }) => {
    const next = pricesAfter(expected, values);
    return setProductPrice(String(product._id), admin, values.field === 'sale' ? { salePrice: next.salePrice } : { price: next.price }, { expected });
  },
  snapshot: ({ product: p }) => ({ ...priceVersion(p), sellingPrice: p.sellingPrice }),
  request: (_record, values) => values,
  // What the database reported for this very write: another change a moment later does not make it look undone
  done: (_after, values, was, written) => sameVersion(written?.before, priceVersion(was.product)) && sameVersion(written.after, pricesAfter(written.before, values)),
  success: ({ product: p }, { field, operation }, lang, { before, after }) => [
    operation === 'remove'
      ? pick(lang, `The sale price of ${p.name} (${rs(before.salePrice)}) was removed.`, `${p.name} ki sale price (${rs(before.salePrice)}) hata di gayi.`)
      : pick(lang, `The ${fieldName(field)} of ${p.name} was changed from ${orNone(currentOf(before, field), lang).replace('None', 'none')} to ${rs(currentOf(after, field))}.`, `${p.name} ki ${fieldName(field)} ${orNone(currentOf(before, field), lang)} se ${rs(currentOf(after, field))} ho gayi.`),
    pick(lang, `Customers now pay ${rs(sellingPrice(after))}.`, `Customers ab ${rs(sellingPrice(after))} denge.`),
    ...(sameVersion(priceVersion(p), after) ? [] : [pick(lang, `It has been changed again since: the regular price is now ${rs(p.price)} and the sale price ${orNone(p.salePrice, lang)}.`, `Is ke baad phir badli hai: regular price ab ${rs(p.price)} aur sale price ${orNone(p.salePrice, lang)} hai.`)]),
  ].join(' '),
};

export default [changePrice];
