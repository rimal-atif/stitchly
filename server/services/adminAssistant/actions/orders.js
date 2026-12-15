import { NEXT_STATUS } from '../../orderFulfilmentService.js';
import { getOrderById, listOrders, updateShipping, updateStatus } from '../../orderAdminService.js';
import { getRerunState, listVerificationQueue, rerunOrderVerification } from '../../orderVerificationService.js';
import { validateShippingInput } from '../../../utils/validators.js';
import { oneOf, words } from '../args.js';
import { orderItem, pick, plural } from '../format.js';
import { maskPersonal } from '../privacy.js';
import { statusSaid } from '../actionWords.js';
import { askWhich, pointedAt, wasSaid } from './target.js';

/*
 * Order actions: next status, courier details, checking again. Each one ends in the same service call as the button on
 * the admin page, so stock, payment, history, customer e-mails and the order's own audit record follow the existing rules.
 */
const ORDER = words(60, 'order number exactly as the admin wrote it, or item:N from the previous answer; leave out when not given');
const iso = (d) => (d ? new Date(d).toISOString() : '');
const target = (o) => ({ label: 'Order', value: o.orderNumber, link: { to: `/admin/orders/${o._id}` } });
const orderNumber = (o) => o.orderNumber;

const loadOrder = (id) => getOrderById(id).catch((err) => {
  if (err?.statusCode === 404) return null;
  throw err;
});
const row = (o) => orderItem({ ...o, itemCount: Array.isArray(o.items) ? o.items.reduce((n, i) => n + i.quantity, 0) : o.itemCount });

/** `eligible` lists orders the action makes sense for; offered when the admin did not name one. */
const findTarget = async (value, ctx, eligible) => {
  const { lang } = ctx;
  const at = pointedAt('order', value, ctx);
  if (at.id) return { id: at.id };
  const none = pick(lang, 'Which order do you mean? Please write the order number.', 'Kaunsa order? Order number likh dein.');
  if (at.choose) return askWhich(lang, 'order', (await Promise.all(at.choose.slice(0, 20).map(loadOrder))).filter(Boolean).map(row), none);
  if (!at.value) return askWhich(lang, 'order', (await eligible()).map(row), none);

  const term = at.value.replace(/^(?:order\s*)?(?:number|no\.?|#)?\s*/i, '').trim();
  const { orders, pagination } = term.length >= 3 ? await listOrders({ search: term, limit: 50 }) : { orders: [], pagination: { total: 0 } };
  const exact = orders.filter((o) => o.orderNumber.toLowerCase() === term.toLowerCase());
  const byNumber = exact.length ? exact : orders.filter((o) => o.orderNumber.toLowerCase().includes(term.toLowerCase()));
  // One match counts only when every match was looked at. A customer's name never selects an order by itself.
  if (byNumber.length === 1 && (exact.length || pagination.total <= orders.length)) return { id: String(byNumber[0]._id) };
  return askWhich(lang, 'order', (byNumber.length ? byNumber : orders).slice(0, 10).map(row), pick(lang, `I could not find an order matching "${at.value}". Please check the order number.`, `"${at.value}" se milta koi order nahi mila. Order number check karein.`));
};

const withStatus = (...statuses) => async () => (await Promise.all(statuses.map((status) => listOrders({ status, sort: 'oldest', limit: 10 })))).flatMap((r) => r.orders).slice(0, 10);

// ---------- status ----------
// Cancelling is not in this list on purpose: it returns stock and needs its own controlled workflow
const STATUSES = Object.values(NEXT_STATUS);
const before = (status) => Object.keys(NEXT_STATUS).find((s) => NEXT_STATUS[s] === status);
const problems = (v) => v.failures.map((f) => f.message || f.key).join(' ');

const updateOrderStatus = {
  name: 'update_order_status',
  about: 'Move one order to its next status (Pending → Confirmed → Preparing → Shipped → Delivered). It cannot cancel an order.',
  args: { order: ORDER, status: oneOf(STATUSES) },
  target: 'order',
  targetType: 'order',
  find: ({ order, status }, ctx) => findTarget(order, ctx, status ? withStatus(before(status)) : withStatus(...Object.keys(NEXT_STATUS))),
  load: loadOrder,
  // (a message in Urdu script cannot be compared)
  said: ({ status }, { message, draft }) => ({ status: status === draft?.args.status || statusSaid(message).includes(status) || /[\u0600-\u06ff]/.test(message) }),
  values: ({ status }, o, { lang }) => {
    if (status) return { values: { status } };
    const next = NEXT_STATUS[o.orderStatus];
    return {
      ask: next
        ? pick(lang, `${o.orderNumber} is ${o.orderStatus}; the next status is ${next}. Which status should it get?`, `${o.orderNumber} abhi ${o.orderStatus} hai, agla status ${next} hai. Kaunsa status karna hai?`)
        : pick(lang, `${o.orderNumber} is ${o.orderStatus}. That is final, so its status cannot be changed.`, `${o.orderNumber} ${o.orderStatus} hai. Ye final hai, status change nahi ho sakta.`),
    };
  },
  blocked: (o, { status }, lang) => {
    if (o.orderStatus === status) return pick(lang, `${o.orderNumber} is already ${status}. Nothing was changed.`, `${o.orderNumber} pehle se ${status} hai. Kuch change nahi hua.`);
    const next = NEXT_STATUS[o.orderStatus];
    if (next === status) return '';
    return next
      ? pick(lang, `${o.orderNumber} is ${o.orderStatus}, so it can only move to ${next} next, not to ${status}. Nothing was changed.`, `${o.orderNumber} ${o.orderStatus} hai, is liye agla status sirf ${next} ho sakta hai, ${status} nahi. Kuch change nahi hua.`)
      : pick(lang, `${o.orderNumber} is ${o.orderStatus}. That is final, so its status cannot be changed.`, `${o.orderNumber} ${o.orderStatus} hai. Ye final hai, status change nahi ho sakta.`);
  },
  version: (o) => ({ orderStatus: o.orderStatus, paymentStatus: o.paymentStatus, updatedAt: iso(o.updatedAt) }),
  label: orderNumber,
  card: (o, { status }, lang) => {
    const v = o.verification;
    const warnings = [];
    if (status === 'Confirmed' && v?.status === 'failed') warnings.push(pick(lang, `The automatic check found ${plural(v.failures.length, 'problem')}: ${problems(v)}`, `Automatic check mein ${v.failures.length} maslay mile: ${problems(v)}`));
    if (status === 'Shipped' && !o.shipping?.trackingNumber) warnings.push(pick(lang, 'No tracking number is saved for this order yet.', 'Is order ka tracking number abhi save nahi hai.'));
    return {
      title: pick(lang, 'Update order status', 'Order ka status update'),
      target: target(o),
      facts: [],
      changes: [{ label: 'Order status', from: o.orderStatus, to: status }, ...(status === 'Delivered' && o.paymentStatus !== 'Paid' ? [{ label: 'Payment', from: o.paymentStatus, to: 'Paid' }] : [])],
      impact: [
        pick(lang, 'The status changes the same way as on the order page. It cannot be moved back.', 'Status usi tarah change hoga jaise order page par hota hai. Wapas nahi ho sakta.'),
        ...(status === 'Delivered' ? [pick(lang, 'Cash on Delivery counts as collected, so the payment becomes Paid.', 'Cash on Delivery wasool shuda samjhi jayegi, payment Paid ho jayegi.')] : []),
        pick(lang, 'If the existing automation sends the customer an e-mail for this step, it is sent as usual.', 'Is step ki e-mail existing automation ke mutabiq customer ko mamool ki tarah jayegi.'),
      ],
      warnings,
    };
  },
  run: (o, { status }, { admin, unchangedSince }) => updateStatus(String(o._id), admin, { status }, { unchangedSince }),
  snapshot: (o) => ({ orderStatus: o.orderStatus, paymentStatus: o.paymentStatus }),
  done: (o, { status }) => o.orderStatus === status,
  success: (o, _values, lang) => pick(lang, `Order ${o.orderNumber} is now ${o.orderStatus}.`, `Order ${o.orderNumber} ab ${o.orderStatus} hai.`),
};

// ---------- courier details ----------
const SHIPPABLE = ['Preparing', 'Shipped', 'Delivered'];
// A courier is a company name: no phone number, address or message
const COURIER = /^(?!.*\d{5})[A-Za-z0-9][A-Za-z0-9 &.,'()/-]*$/;
// Saving replaces the whole shipping block, so what was not mentioned (the notes too) is taken over from the order
const merged = (o, { courier, tracking_number: trackingNumber }) => ({ courier: courier || o.shipping?.courier || '', trackingNumber: trackingNumber || o.shipping?.trackingNumber || '', notes: o.shipping?.notes || '' });

const updateOrderShipping = {
  name: 'update_shipping',
  about: 'Add or change the courier and/or the tracking number of one order that is Preparing, Shipped or Delivered.',
  args: { order: ORDER, courier: words(80, 'courier name exactly as written'), tracking_number: words(80, 'tracking number exactly as written') },
  target: 'order',
  targetType: 'order',
  find: ({ order }, ctx) => findTarget(order, ctx, withStatus('Preparing', 'Shipped')),
  load: loadOrder,
  said: ({ courier, tracking_number: trackingNumber }, ctx) => ({ courier: wasSaid(courier || '', ctx), tracking_number: wasSaid(trackingNumber || '', ctx) }),
  values: ({ courier, tracking_number: trackingNumber }, o, { lang }) => {
    const given = { ...(courier ? { courier } : {}), ...(trackingNumber ? { tracking_number: trackingNumber } : {}) };
    if (!Object.keys(given).length) {
      return { ask: pick(lang, `What should be saved for ${o.orderNumber}? Please write the courier and the tracking number, for example "courier TCS, tracking 123456789".`, `${o.orderNumber} ke liye kya save karna hai? Courier aur tracking number likhein, jaise "courier TCS, tracking 123456789".`) };
    }
    const { errors } = validateShippingInput({ courier: given.courier, trackingNumber: given.tracking_number });
    if (given.courier && !COURIER.test(given.courier)) errors.courier = 'The courier must be a company name';
    if (Object.values(given).some((v) => maskPersonal(v) !== v)) errors.personal = 'That looks like a phone number or an e-mail address, not courier details';
    return Object.keys(errors).length ? { ask: `${Object.values(errors).join('. ')}.` } : { values: given };
  },
  blocked: (o, values, lang) => {
    if (!SHIPPABLE.includes(o.orderStatus)) return pick(lang, `${o.orderNumber} is ${o.orderStatus}. Courier details can be added once it is Preparing, Shipped or Delivered.`, `${o.orderNumber} ${o.orderStatus} hai. Courier ki maloomat Preparing, Shipped ya Delivered order mein hi add hoti hai.`);
    const after = merged(o, values);
    return after.courier === (o.shipping?.courier || '') && after.trackingNumber === (o.shipping?.trackingNumber || '') ? pick(lang, `${o.orderNumber} already has these courier details. Nothing was changed.`, `${o.orderNumber} mein yehi maloomat pehle se hai. Kuch change nahi hua.`) : '';
  },
  version: (o) => ({ orderStatus: o.orderStatus, updatedAt: iso(o.updatedAt) }),
  label: orderNumber,
  card: (o, values, lang) => {
    const after = merged(o, values);
    const none = pick(lang, 'None', 'Koi nahi');
    return {
      title: pick(lang, 'Update courier details', 'Courier ki maloomat update'),
      target: target(o),
      facts: [{ label: 'Order status', value: o.orderStatus }],
      changes: [['Courier', 'courier'], ['Tracking number', 'trackingNumber']].map(([label, key]) => ({ label, from: o.shipping?.[key] || none, to: after[key] || none })),
      impact: [
        pick(lang, 'Only the courier and tracking number shown here are saved. Shipping notes stay as they are.', 'Sirf yahan dikhaya gaya courier aur tracking number save hoga. Shipping notes waise hi rahenge.'),
        pick(lang, 'If the existing automation sends the customer a shipping e-mail, it is sent as usual.', 'Shipping ki e-mail existing automation ke mutabiq customer ko mamool ki tarah jayegi.'),
      ],
      warnings: [],
    };
  },
  run: (o, values, { admin, unchangedSince }) => updateShipping(String(o._id), admin, merged(o, values), { unchangedSince }),
  snapshot: (o) => ({ courier: o.shipping?.courier || '', trackingNumber: o.shipping?.trackingNumber || '' }),
  done: (o, values) => (!values.courier || o.shipping?.courier === values.courier) && (!values.tracking_number || o.shipping?.trackingNumber === values.tracking_number),
  success: (o, _values, lang) => pick(lang, `Courier details of ${o.orderNumber} saved: ${o.shipping.courier || 'no courier'}, tracking ${o.shipping.trackingNumber || 'none'}.`, `${o.orderNumber} ki courier maloomat save ho gayi: ${o.shipping.courier || 'courier nahi'}, tracking ${o.shipping.trackingNumber || 'nahi'}.`),
};

// ---------- checking again ----------
const CHECK = { passed: 'Passed', failed: 'Not passed', confirmed: 'Passed and confirmed', running: 'Not finished' };

const retryVerification = {
  name: 'retry_order_verification',
  about: 'Run the automatic checks (verification) of one Pending order again.',
  args: { order: ORDER },
  target: 'order',
  targetType: 'order',
  find: ({ order }, ctx) => findTarget(order, ctx, async () => (await listVerificationQueue({ limit: 10 })).map((o) => ({ ...o, orderStatus: 'Pending' }))),
  load: getRerunState,
  values: () => ({ values: {} }),
  blocked: (o, _values, lang) => {
    if (o.orderStatus !== 'Pending') return pick(lang, `${o.orderNumber} is ${o.orderStatus}. Only Pending orders can be checked again.`, `${o.orderNumber} ${o.orderStatus} hai. Sirf Pending orders dobara check ho sakte hain.`);
    return o.running ? pick(lang, `${o.orderNumber} is being checked right now. Try again in a moment.`, `${o.orderNumber} abhi check ho raha hai. Thori der baad koshish karein.`) : '';
  },
  // Whether passing confirms the order depends on this setting, so changing it needs a new preview as well
  version: (o) => ({ orderStatus: o.orderStatus, updatedAt: iso(o.updatedAt), autoConfirm: o.autoConfirm }),
  label: orderNumber,
  card: (o, _values, lang) => ({
    title: pick(lang, 'Check the order again', 'Order dobara check'),
    target: target(o),
    facts: [{ label: 'Order status', value: o.orderStatus }],
    changes: [{ label: 'Automatic check', from: CHECK[o.verification?.status] || 'Not checked yet', to: pick(lang, 'Checked again', 'Dobara check') }],
    impact: [
      pick(lang, 'Products, stock, prices, totals, delivery details and duplicates are checked again.', 'Products, stock, prices, totals, delivery details aur duplicates dobara check honge.'),
      o.autoConfirm
        ? pick(lang, 'Automatic confirmation is on: if everything passes, the order becomes Confirmed and the customer gets the usual e-mail.', 'Automatic confirmation on hai: sab pass hua to order Confirmed ho jayega aur customer ko mamool ki e-mail jayegi.')
        : pick(lang, 'Automatic confirmation is off: the order stays Pending whatever the result.', 'Automatic confirmation off hai: nateeja jo bhi ho, order Pending rahega.'),
    ],
    warnings: [],
  }),
  run: (o, _values, { admin, unchangedSince }) => rerunOrderVerification(String(o._id), admin, { unchangedSince }),
  snapshot: (o) => ({ orderStatus: o.orderStatus, check: o.verification?.status || 'none', attempts: o.verification?.attempts || 0 }),
  done: (o, _values, was) => (o.verification?.attempts || 0) > (was.verification?.attempts || 0) && o.verification.status !== 'running',
  success: (o, _values, lang) => {
    const v = o.verification;
    const n = o.orderNumber;
    if (v.status === 'failed') return pick(lang, `${n} was checked again: ${plural(v.failures.length, 'check')} did not pass, and it is still ${o.orderStatus}. ${problems(v)}`, `${n} dobara check hua: ${v.failures.length} check pass nahi hue, order ${o.orderStatus} hi hai. ${problems(v)}`);
    if (v.status === 'confirmed') return pick(lang, `${n} was checked again, passed every check and is now ${o.orderStatus}.`, `${n} dobara check hua, sab checks pass hue aur ab ${o.orderStatus} hai.`);
    return pick(lang, `${n} was checked again and passed every check. It is ${o.orderStatus} and waits for you to confirm it.`, `${n} dobara check hua aur sab checks pass hue. Order ${o.orderStatus} hai, aap ke confirm ka intezar hai.`);
  },
};

export default [updateOrderStatus, updateOrderShipping, retryVerification];
