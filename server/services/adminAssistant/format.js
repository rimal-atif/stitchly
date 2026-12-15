import { formatRs } from '../supportLanguage.js';
import { LOW_STOCK_THRESHOLD } from '../catalogService.js';
import { showDate } from '../../utils/pakistanTime.js';

/*
 * Wording shared by the answers. Answers are written by the server in English or Roman Urdu from the figures it has just
 * read; the AI never writes a number, a name or a sentence the admin sees.
 */
export { formatRs };
export const pick = (lang, en, ur) => (lang === 'roman_ur' ? ur : en);
export const plural = (n, one, many = `${one}s`) => `${Number(n).toLocaleString('en-PK')} ${n === 1 ? one : many}`;

export const sentence = (text) => text.slice(0, 1).toUpperCase() + text.slice(1);

const PERIOD_WORDS = {
  today: ['today', 'aaj'],
  yesterday: ['yesterday', 'kal'],
  last_7_days: ['in the last 7 days', 'pichle 7 din mein'],
  last_30_days: ['in the last 30 days', 'pichle 30 din mein'],
  this_week: ['this week', 'is hafte'],
  last_week: ['last week', 'pichle hafte'],
  this_month: ['this month', 'is mahine'],
  last_month: ['last month', 'pichle mahine'],
  this_year: ['this year', 'is saal'],
  all_time: ['in total', 'ab tak'],
};

/** "15 Dec 2026" or "1 Dec 2026 – 31 Dec 2026" (`to` is excluded, so the last day shown is the one before it) */
export const rangeText = ({ from, to }) => {
  if (!from) return '';
  const a = showDate(from);
  const b = showDate(new Date(to.getTime() - 1));
  return a === b ? a : `${a} – ${b}`;
};
/** For use inside a sentence: "this month", "on 3 Dec 2026", "from 1 Dec 2026 to 5 Dec 2026" */
export const periodText = (p, lang) => {
  const w = PERIOD_WORDS[p.key];
  if (w) return pick(lang, ...w);
  const range = rangeText(p);
  return range.includes('–') ? pick(lang, `from ${range.replace('–', 'to')}`, `${range} mein`) : pick(lang, `on ${range}`, `${range} ko`);
};
/** Heading of a card: "This month · 1 Dec 2026 – 31 Dec 2026" */
export const periodTitle = (p) => {
  const w = PERIOD_WORDS[p.key]?.[0].replace(/^in (the )?/, '');
  return [w ? sentence(w) : '', rangeText(p)].filter(Boolean).join(' · ') || 'All time';
};
export const percentText = ({ percent, difference }) => (percent === null ? (difference ? 'new' : 'no change') : `${percent > 0 ? '+' : ''}${percent}%`);

export const figures = (title, items) => ({ type: 'figures', title, items: items.map(([label, value, note = '']) => ({ label, value: typeof value === 'number' ? value.toLocaleString('en-PK') : value, ...(note ? { note } : {}) })) });
export const list = (title, items, { more = null } = {}) => ({ type: 'list', title, items, ...(more ? { more } : {}) });
export const note = (text) => ({ type: 'note', text });

const TONES = { Pending: 'wait', Confirmed: 'on', Preparing: 'on', Shipped: 'on', Delivered: 'done', Cancelled: 'off' };
export const orderItem = (o) => ({
  title: o.orderNumber,
  detail: [o.customer?.name, o.createdAt && showDate(o.createdAt), o.itemCount ? plural(o.itemCount, 'item') : ''].filter(Boolean).join(' · '),
  value: formatRs(o.totalAmount),
  badge: o.orderStatus,
  tone: TONES[o.orderStatus],
  link: { to: `/admin/orders/${o._id}` },
  ref: { type: 'order', id: String(o._id) },
});
// The short number an admin can use to name a review
export const reviewNumber = (r) => `#${String(r._id).slice(-6)}`;
export const reviewQuote = (r) => (r.comment ? `“${r.comment.slice(0, 160)}${r.comment.length > 160 ? '…' : ''}”` : '');
/** The reviewer's name is left out. The text is shown as a quotation and is never given to the AI. */
export const reviewItem = (r) => ({
  title: r.product?.name || 'Deleted product',
  detail: [reviewNumber(r), reviewQuote(r), showDate(r.createdAt)].filter(Boolean).join(' · '),
  value: `${r.rating} / 5`,
  badge: r.isApproved ? 'Approved' : 'Hidden',
  tone: r.isApproved ? 'on' : 'off',
  ref: { type: 'review', id: String(r._id) },
});
export const stockTone = (stock) => (stock <= 0 ? 'bad' : stock <= LOW_STOCK_THRESHOLD ? 'wait' : 'on');
export const productItem = (p, extra = {}) => ({
  title: p.name,
  detail: [p.category?.name || p.category, p.isActive === false ? 'Inactive' : ''].filter(Boolean).join(' · '),
  badge: p.stock <= 0 ? 'Out of stock' : `${p.stock} in stock`,
  tone: stockTone(p.stock),
  link: { to: `/admin/products/${p._id || p.productId}` },
  ref: { type: 'product', id: String(p._id || p.productId) },
  ...extra,
});

/** The records named in an answer, in order, so "the second one" can be found again */
export const refsIn = (blocks) => blocks.flatMap((b) => b.items || []).flatMap((i) => [i.ref, i.alertRef]).filter(Boolean).slice(0, 60);
