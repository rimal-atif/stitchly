import { ORDER_STATUSES } from '../../../models/Order.js';
import { getOrderById, listOrders, orderStats } from '../../orderAdminService.js';
import { ordersByStatus } from '../../salesAnalyticsService.js';
import { getRerunState, getVerificationReport, listVerificationQueue, verificationQueueCounts, VERIFICATION_QUEUES } from '../../orderVerificationService.js';
import { showDate, showDateTime } from '../../../utils/pakistanTime.js';
import { adminAssistantSettings } from '../../../config/adminAssistant.js';
import { cancelBlock } from '../actions/cancel.js';
import { findOrder } from '../lookup.js';
import { oneOf, PERIOD_ARGS, periodOf, whole, words } from '../args.js';
import { figures, formatRs, list, note, orderItem, periodText, periodTitle, pick, plural, sentence } from '../format.js';

const ORDERS_PAGE = '/admin/orders';
const ORDER_ARG = words(60, 'order number such as STL-261128-7K3QD (or a part of it), or item:N from the previous answer');

const notFound = (lang, value) => ({ text: pick(lang, `I could not find an order matching "${value}".`, `"${value}" se milta koi order nahi mila.`), blocks: [] });
const chooseOrder = (lang, choices) => ({
  text: pick(lang, `${plural(choices.length, 'order')} may match that. Which one do you mean?`, `${choices.length} orders milte hain. Aap ko kaunsa dekhna hai?`),
  blocks: [list('Matching orders', choices.map(orderItem))],
});

const ordersOverview = {
  name: 'orders_overview',
  about: 'How many orders there are, per status. Without a period: all orders right now. With a period: the orders placed in it.',
  args: { status: oneOf(ORDER_STATUSES), ...PERIOD_ARGS },
  run: async (args, { lang, now }) => {
    const p = periodOf(args, 'all_time', now);
    const counts = p.from ? Object.fromEntries(Object.entries(await ordersByStatus(p)).map(([s, v]) => [s, v.count])) : (await orderStats()).byStatus;
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const when = periodText(p, lang);
    const card = figures(`Orders by status${p.from ? ` · ${periodTitle(p)}` : ''}`, ORDER_STATUSES.map((s) => [s, counts[s]]));
    let text;
    if (args.status) {
      const n = counts[args.status];
      text = p.from
        ? pick(lang, `Of the ${plural(total, 'order')} placed ${when}, ${n} ${n === 1 ? 'is' : 'are'} ${args.status}.`, `${sentence(when)} ${total} orders aaye, jin mein se ${n} ${args.status} hain.`)
        : pick(lang, `${plural(n, 'order')} ${n === 1 ? 'is' : 'are'} ${args.status}, out of ${total.toLocaleString('en-PK')} altogether.`, `${n} orders ${args.status} hain, kul ${total} mein se.`);
    } else {
      text = p.from
        ? pick(lang, `${plural(total, 'order')} ${total === 1 ? 'was' : 'were'} placed ${when}.`, `${sentence(when)} ${total} orders aaye.`)
        : pick(lang, `There are ${plural(total, 'order')} altogether, ${counts.Pending} of them pending.`, `Kul ${total} orders hain, jin mein se ${counts.Pending} pending hain.`);
    }
    return { text, blocks: [card] };
  },
};

const ordersList = {
  name: 'list_orders',
  about: 'A list of orders, newest first. Filter by status, by the period they were placed in, or by customer name / order number. Use limit 1 for "the latest order".',
  args: { status: oneOf(ORDER_STATUSES), search: words(80, 'customer name, e-mail or order number'), ...PERIOD_ARGS, sort: oneOf(['newest', 'oldest']), limit: whole(1, 20) },
  run: async (args, { lang, now }) => {
    const p = periodOf(args, 'all_time', now);
    const { orders, pagination } = await listOrders({
      status: args.status || '',
      search: args.search || '',
      sort: args.sort || 'newest',
      limit: args.limit || 10,
      ...(p.from ? { from: p.from, to: new Date(p.to.getTime() - 1) } : {}),
    });
    const { total } = pagination;
    const status = args.status ? `${args.status.toLowerCase()} ` : '';
    const filters = [
      args.search && pick(lang, `matching "${args.search}"`, `"${args.search}" ke`),
      p.from && pick(lang, `placed ${periodText(p, lang)}`, periodText(p, lang)),
    ].filter(Boolean).join(' ');
    if (!total) return { text: pick(lang, `There are no ${status}orders${filters ? ` ${filters}` : ''}.`, sentence(`${filters} koi ${status}order nahi hai.`.trim())), blocks: [] };
    const shown = orders.length < total
      ? pick(lang, ` Here ${orders.length === 1 ? 'is' : 'are'} the ${args.sort === 'oldest' ? 'oldest' : 'latest'}${orders.length === 1 ? '' : ` ${orders.length}`}.`, ` ${args.sort === 'oldest' ? 'Sab se purane' : 'Sab se naye'} ${orders.length} ye hain.`)
      : '';
    return {
      text: pick(lang, `${plural(total, `${status}order`)}${filters ? ` ${filters}` : ''}.${shown}`, sentence(`${filters} ${total} ${status}orders hain.${shown}`.trim())),
      blocks: [list('Orders', orders.map(orderItem), { more: { to: ORDERS_PAGE, search: args.status ? { status: args.status } : {} } })],
    };
  },
};

const heldBecause = (v, lang) => {
  if (!v.blockedBy) return '';
  if (v.blockedBy === 'auto_confirm_disabled') return pick(lang, 'Automatic confirmation was switched off, so an admin has to confirm it.', 'Automatic confirmation band thi, is liye admin ko khud confirm karna hai.');
  return pick(lang, 'A high-priority alert on the order has to be reviewed first.', 'Order par high-priority alert hai, pehle usay review karna hoga.');
};

/** Why an order was (not) confirmed automatically, in words, from the stored result of the check only. */
const explainVerification = (o, v, lang) => {
  const n = o.orderNumber;
  if (!v) return pick(lang, `${n} has no automatic check on record. It is ${o.orderStatus}.`, `${n} ke automatic check ka koi record nahi. Order ${o.orderStatus} hai.`);
  if (v.autoConfirmed) return pick(lang, `${n} passed every check and was confirmed automatically on ${showDateTime(v.checkedAt)}.`, `${n} ne sab checks pass kiye aur ${showDateTime(v.checkedAt)} ko khud confirm ho gaya.`);
  if (v.status === 'running') return pick(lang, `The automatic check of ${n} has not finished yet.`, `${n} ka automatic check abhi mukammal nahi hua.`);
  if (v.status === 'failed') {
    return pick(lang, `${n} was not confirmed automatically because ${plural(v.failures.length, 'check')} did not pass. It is ${o.orderStatus} now.`, `${n} khud confirm nahi hua kyun ke ${v.failures.length} check pass nahi hue. Ab order ${o.orderStatus} hai.`);
  }
  return [
    pick(lang, `${n} passed every check but was not confirmed automatically.`, `${n} ne sab checks pass kiye lekin khud confirm nahi hua.`),
    heldBecause(v, lang),
    pick(lang, `It is ${o.orderStatus} now.`, `Ab order ${o.orderStatus} hai.`),
  ].filter(Boolean).join(' ');
};

/** "Can this order be cancelled?" Only an answer; the same rules decide again when it is really requested. */
const cancelAnswer = (o, checking, lang) => {
  const no = cancelBlock({ order: o, checking }, lang).replace(/ (?:Nothing was changed|Kuch change nahi hua)\.$/, '');
  if (no) return pick(lang, `No. ${no}`, `Nahi. ${no}`);
  return adminAssistantSettings().cancelActions
    ? pick(lang, `Yes, ${o.orderNumber} can still be cancelled. To prepare it, write "cancel order ${o.orderNumber} because …" with the reason.`, `Ji, ${o.orderNumber} abhi cancel ho sakta hai. Is ke liye "order ${o.orderNumber} cancel kar do kyunke …" wajah ke sath likhein.`)
    : pick(lang, `Yes, ${o.orderNumber} can still be cancelled, on its order page.`, `Ji, ${o.orderNumber} abhi apne order page se cancel ho sakta hai.`);
};

const orderDetails = {
  name: 'order_details',
  about: 'One order: status, items, total, payment, courier and status history.',
  args: { order: ORDER_ARG, ask: oneOf(['cancel'], 'cancel, only when the question is whether this order can be cancelled') },
  required: ['order'],
  run: async ({ order, ask }, { lang, refs }) => {
    const found = await findOrder(order, refs);
    if (!found.id) return found.choices.length ? chooseOrder(lang, found.choices) : notFound(lang, order);
    const o = await getOrderById(found.id);
    const possible = ask === 'cancel' ? `${cancelAnswer(o, (await getRerunState(found.id))?.running, lang)} ` : '';
    const units = o.items.reduce((s, i) => s + i.quantity, 0);
    // The phone number, street and customer note are left out on purpose: the order page has them
    const name = o.customer?.name || o.deliveryAddress?.fullName || 'Deleted customer';
    return {
      text: possible + pick(lang,
        `Order ${o.orderNumber} is ${o.orderStatus}: ${plural(units, 'item')} for ${formatRs(o.totalAmount)}, placed on ${showDateTime(o.createdAt)} by ${name}.`,
        `Order ${o.orderNumber} ${o.orderStatus} hai: ${units} item, total ${formatRs(o.totalAmount)}, ${showDateTime(o.createdAt)} ko ${name} ne diya.`),
      blocks: [
        list('Order', [orderItem({ ...o, customer: { name }, itemCount: units })]),
        figures('Summary', [
          ['Products', formatRs(o.subtotal)],
          ['Delivery', formatRs(o.deliveryCharges)],
          ['Total', formatRs(o.totalAmount)],
          ['Payment', o.paymentStatus, o.paymentMethod],
          ['City', o.deliveryAddress?.city || '—'],
          ...(o.deliveredAt ? [['Delivered', showDate(o.deliveredAt)]] : []),
          ...(o.shipping?.courier ? [['Courier', o.shipping.courier, o.shipping.trackingNumber || '']] : []),
        ]),
        list('Items', o.items.map((i) => ({ title: i.name, detail: [i.size && `Size ${i.size}`, i.color, `${i.quantity} × ${formatRs(i.price)}`].filter(Boolean).join(' · '), value: formatRs(i.lineTotal) }))),
        ...(o.statusHistory.length ? [list('Status history', o.statusHistory.slice(-6).map((h) => ({ title: h.to, detail: showDateTime(h.changedAt) })))] : []),
        ...(o.cancelReason ? [note(`Cancellation reason: ${o.cancelReason}`)] : []),
      ],
    };
  },
};

const orderVerification = {
  name: 'order_verification',
  about: 'Why one order was or was not confirmed automatically: the stored result of its checks and its alerts.',
  args: { order: ORDER_ARG },
  required: ['order'],
  run: async ({ order }, { lang, refs }) => {
    const found = await findOrder(order, refs);
    if (!found.id) return found.choices.length ? chooseOrder(lang, found.choices) : notFound(lang, order);
    const r = await getVerificationReport(found.id);
    const v = r.verification;
    const open = r.alerts.filter((a) => a.status === 'open');
    return {
      text: explainVerification(r, v, lang),
      blocks: [
        list('Order', [{ title: r.orderNumber, badge: r.orderStatus, detail: v?.checkedAt ? `Checked ${showDateTime(v.checkedAt)}` : '', link: { to: `/admin/orders/${found.id}` }, ref: { type: 'order', id: found.id } }]),
        ...(v?.failures?.length ? [list('Checks that did not pass', v.failures.map((f) => ({ title: String(f.message || f.key), detail: String(f.action || ''), tone: 'bad' })))] : []),
        ...(v?.checks?.length ? [list('All checks', v.checks.map((c) => ({ title: String(c.label || c.key), detail: String(c.detail || ''), badge: c.ok ? 'Passed' : 'Not passed', tone: c.ok ? 'on' : 'bad' })))] : []),
        ...(open.length ? [list('Open alerts', open.map((a) => ({ title: a.title, detail: a.reason, badge: a.priority, tone: a.priority === 'high' ? 'bad' : 'wait', alertRef: { type: 'alert', id: a.id } })))] : []),
      ],
    };
  },
};

const QUEUE_TITLES = { needs_review: 'Needs review', verified_waiting: 'Checked, waiting for you', not_checked: 'Not checked yet' };
const queueOf = (v) => (v?.status === 'failed' ? 'needs_review' : v?.status === 'passed' ? 'verified_waiting' : 'not_checked');

const verificationQueue = {
  name: 'verification_queue',
  about: 'Pending orders waiting for verification or for an admin to confirm them, oldest first, and why each one is waiting.',
  args: { queue: oneOf(Object.keys(VERIFICATION_QUEUES), 'needs_review (failed a check) | verified_waiting (passed, an admin must confirm) | not_checked'), limit: whole(1, 20) },
  run: async ({ queue = '', limit = 10 }, { lang }) => {
    const [counts, rows] = await Promise.all([verificationQueueCounts(), listVerificationQueue({ queue, limit })]);
    const total = counts.needs_review + counts.verified_waiting + counts.not_checked;
    const card = figures('Pending orders', Object.keys(QUEUE_TITLES).map((k) => [QUEUE_TITLES[k], counts[k]]));
    const split = pick(lang, `${counts.needs_review} need a review, ${counts.verified_waiting} passed the checks and wait for you, ${counts.not_checked} not checked yet.`, `${counts.needs_review} ko review chahiye, ${counts.verified_waiting} check ho chuke hain aur aap ke confirm ka intezar hai, ${counts.not_checked} abhi check nahi hue.`);
    if (!total) return { text: pick(lang, 'No orders are waiting: nothing is pending.', 'Koi order intezar mein nahi hai.'), blocks: [card] };
    const why = (o) => {
      const v = o.verification;
      if (v?.status === 'failed') return v.failures.map((f) => f.message || f.key).join(' ');
      return v?.status === 'passed' ? heldBecause(v, lang) : '';
    };
    const intro = queue
      ? pick(lang, `"${QUEUE_TITLES[queue]}": ${plural(counts[queue], 'order')}. All ${total} pending: `, `"${QUEUE_TITLES[queue]}": ${counts[queue]} orders. Kul ${total} pending: `)
      : pick(lang, `${plural(total, 'pending order')}: `, `${total} pending orders: `);
    return {
      text: intro + split,
      blocks: [card, ...(rows.length ? [list('Oldest first', rows.map((o) => ({
        ...orderItem(o), detail: [showDateTime(o.createdAt), why(o)].filter(Boolean).join(' · '), badge: QUEUE_TITLES[queueOf(o.verification)], tone: o.verification?.status === 'failed' ? 'bad' : 'wait',
      })), { more: { to: ORDERS_PAGE, search: { status: 'Pending' } } })] : [])],
    };
  },
};

export default [ordersOverview, ordersList, orderDetails, orderVerification, verificationQueue];
