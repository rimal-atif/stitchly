import { getProductById } from '../../productAdminService.js';
import { MAX_STOCK, setProductStock } from '../../inventoryService.js';
import { LOW_STOCK_THRESHOLD } from '../../catalogService.js';
import { stockVersion } from '../../fieldVersions.js';
import { oneOf, whole, words } from '../args.js';
import { formatRs, pick } from '../format.js';
import { findProductTarget } from '../productTarget.js';
import { settledOperation, STOCK_OPERATIONS, stockWasSaid } from '../stockWords.js';

/*
 * Stock of one product: set, increase or decrease. It ends in inventoryService.setProductStock(), like the stock box on
 * the admin pages, which applies it only while the stock is still the number shown in the preview. A sale in between is
 * therefore never overwritten; a change of anything else (price, text, rating) does not matter.
 */
const num = (n) => n.toLocaleString('en-US');
const signed = (n) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : '0');
const stockAfter = (stock, { operation, quantity }) => ({ set: quantity, increase: stock + quantity, decrease: stock - quantity })[operation];
const operationText = ({ operation, quantity }, lang) => ({
  set: pick(lang, `Set to ${num(quantity)}`, `${num(quantity)} set karna`),
  increase: pick(lang, `Increase by ${num(quantity)}`, `${num(quantity)} barhana`),
  decrease: pick(lang, `Decrease by ${num(quantity)}`, `${num(quantity)} kam karna`),
})[operation];

const askQuantity = (p, operation, lang) => {
  const rule = pick(lang, `Please write one whole number from 0 to ${num(MAX_STOCK)}, for example 20. Minus and decimal numbers are not possible.`, `0 se ${num(MAX_STOCK)} tak ek poora number likhein, jaise 20. Minus aur decimal number nahi ho sakta.`);
  const question = {
    increase: pick(lang, `By how much should the stock of ${p.name} (now ${num(p.stock)}) increase?`, `${p.name} ka stock (abhi ${num(p.stock)}) kitna barhana hai?`),
    decrease: pick(lang, `By how much should the stock of ${p.name} (now ${num(p.stock)}) decrease?`, `${p.name} ka stock (abhi ${num(p.stock)}) kitna kam karna hai?`),
  }[operation] || pick(lang, `What should the stock of ${p.name} (now ${num(p.stock)}) be?`, `${p.name} ka stock (abhi ${num(p.stock)}) kitna karna hai?`);
  return `${question} ${rule}`;
};

const changeStock = {
  name: 'change_stock',
  about: `Change the stock of one product: "set" it to an exact number, "increase" it by a number, or "decrease" it by a number. "Increase to 50" or "50 tak barha do" names the result, so it is "set". "barha do / add" increase, "kam karo / ghata do" decrease, "20 kar do" set.`,
  args: {
    product: words(120, 'product name exactly as the admin wrote it, or item:N from the previous answer; leave out when not given'),
    operation: oneOf(STOCK_OPERATIONS),
    quantity: whole(0, MAX_STOCK, 'the number the admin wrote, never calculated; leave out when missing, negative, decimal or not clear'),
  },
  target: 'product',
  targetType: 'product',
  settle: (args, ctx) => ({ ...args, operation: settledOperation(args, ctx) }),
  said: stockWasSaid,
  find: ({ product }, ctx) => findProductTarget(product, ctx),
  load: (id) => getProductById(id).catch((err) => {
    if (err?.statusCode === 404) return null;
    throw err;
  }),
  values: ({ operation, quantity }, p, { lang }) => {
    if (quantity === undefined) return { ask: askQuantity(p, operation, lang), keep: operation ? { operation } : {} };
    if (!operation) return { ask: pick(lang, `The stock of ${p.name} is ${num(p.stock)}. Should it be set to ${num(quantity)}, increased by ${num(quantity)} or decreased by ${num(quantity)}? Please write "set", "increase" or "decrease".`, `${p.name} ka stock ${num(p.stock)} hai. ${num(quantity)} set karna hai, barhana hai ya kam karna hai? "set", "increase" ya "decrease" likhein.`), keep: { quantity } };
    return { values: { operation, quantity } };
  },
  blocked: (p, values, lang) => {
    if (!p.isActive) return pick(lang, `${p.name} is inactive, so its stock cannot be changed here. Nothing was changed.`, `${p.name} inactive hai, is liye yahan stock change nahi ho sakta. Kuch change nahi hua.`);
    const after = stockAfter(p.stock, values);
    if (after < 0) return pick(lang, `${p.name} has only ${num(p.stock)} in stock, so ${num(values.quantity)} cannot be taken away. Stock can never be negative. Nothing was changed.`, `${p.name} ka stock sirf ${num(p.stock)} hai, is liye ${num(values.quantity)} kam nahi ho sakta. Stock minus mein nahi ja sakta. Kuch change nahi hua.`);
    if (after > MAX_STOCK) return pick(lang, `That would make ${num(after)}; the most a product can have is ${num(MAX_STOCK)}. Nothing was changed.`, `Is se stock ${num(after)} ho jayega; zyada se zyada ${num(MAX_STOCK)} ho sakta hai. Kuch change nahi hua.`);
    return after === p.stock ? pick(lang, `The stock of ${p.name} is already ${num(p.stock)}. Nothing was changed.`, `${p.name} ka stock pehle se ${num(p.stock)} hai. Kuch change nahi hua.`) : '';
  },
  version: stockVersion,
  label: (p) => p.name,
  card: (p, values, lang) => {
    const after = stockAfter(p.stock, values);
    return {
      title: pick(lang, 'Change stock', 'Stock change'),
      target: { label: 'Product', value: p.name, link: { to: `/admin/products/${p._id}` } },
      facts: [
        { label: 'Category', value: p.category?.name || 'No category' },
        { label: 'Price', value: p.salePrice ? `${formatRs(p.salePrice)} (was ${formatRs(p.price)})` : formatRs(p.price) },
        { label: 'Product number', value: `#${String(p._id).slice(-6)}` },
        { label: 'Operation', value: operationText(values, lang) },
        { label: 'Difference', value: signed(after - p.stock) },
      ],
      changes: [{ label: 'Stock', from: num(p.stock), to: num(after) }],
      impact: [
        pick(lang, 'Only the stock of this product changes. If it is sold or changed before you confirm, this preview is refused and you get a new one.', 'Sirf is product ka stock change hoga. Confirm karne se pehle stock badal gaya to ye preview reject hoga aur naya milega.'),
        ...(after <= LOW_STOCK_THRESHOLD && p.stock > after ? [pick(lang, 'The usual low-stock alert may be sent.', 'Mamool ka low stock alert ja sakta hai.')] : []),
      ],
      warnings: after === 0 ? [pick(lang, 'Customers will not be able to buy this product.', 'Customers ye product khareed nahi sakenge.')] : [],
    };
  },
  run: (p, values, { admin, expected }) => setProductStock(String(p._id), admin, { stock: stockAfter(expected.stock, values), expectedStock: expected.stock, source: 'assistant' }),
  snapshot: (p) => ({ stock: p.stock }),
  // What the database reported for this very write: a sale a moment later does not make it look undone
  done: (_after, values, was, written) => written?.before === was.stock && written.after === stockAfter(was.stock, values),
  success: (p, _values, lang, written) => [
    pick(lang, `The stock of ${p.name} was changed from ${num(written.before)} to ${num(written.after)}.`, `${p.name} ka stock ${num(written.before)} se ${num(written.after)} ho gaya.`),
    ...(p.stock === written.after ? [] : [pick(lang, `It has changed again since and is now ${num(p.stock)}.`, `Is ke baad phir badla hai, ab ${num(p.stock)} hai.`)]),
  ].join(' '),
};

export default [changeStock];
