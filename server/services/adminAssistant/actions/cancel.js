import { adminAssistantSettings } from '../../../config/adminAssistant.js';
import { showDate, showDateTime } from '../../../utils/pakistanTime.js';
import { getCustomerById, listCustomers } from '../../customerAdminService.js';
import { getOrderById, listOrders, updateStatus } from '../../orderAdminService.js';
import { CANCELLABLE } from '../../orderFulfilmentService.js';
import { cancellationNotice } from '../../orderNotificationService.js';
import { getRerunState } from '../../orderVerificationService.js';
import { words } from '../args.js';
import { cancelRequestIn, isCancelRequest, MAX_REASON, reasonIn, reasonProblem, wantsSilence } from '../cancelWords.js';
import { formatRs, orderItem, pick, plural } from '../format.js';
import { askWhich, pointedAt } from './target.js';

/*
 * Cancelling ONE order. It exists only while ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED is on, and ends in the same service call
 * as "Cancel order" on the order page (orderAdminService.updateStatus), which changes the order only while it is exactly the
 * one of the preview, returns its stock once, writes the history and creates the one order.cancelled event for the e-mail.
 * Nothing here touches stock, payments or e-mails itself. The order is never guessed: only its full number, its id or a
 * choice from a list selects it. The reason is the administrator's own words, because the customer reads it.
 */
const CHOICES = 10;

const loadOrder = async (id) => {
  const order = await getOrderById(id).catch((err) => {
    if (err?.statusCode === 404) return null;
    throw err;
  });
  if (!order) return null;
  const [check, notice] = await Promise.all([order.orderStatus === 'Pending' ? getRerunState(id) : null, cancellationNotice(order)]);
  return { order, checking: Boolean(check?.running), notice };
};

// ---------- which order ----------
const itemText = (i) => {
  const kind = [i.size, i.color].filter(Boolean).join(', ');
  return `${i.name}${kind ? ` (${kind})` : ''} × ${i.quantity}`;
};
const row = (o) => ({
  ...orderItem(o),
  detail: [o.customer?.name || o.deliveryAddress?.fullName || 'Deleted customer', showDate(o.createdAt), o.items.slice(0, 2).map(itemText).join(', ') + (o.items.length > 2 ? ` +${o.items.length - 2}` : '')].join(' · '),
});

/** Lets the admin choose, even when there is only one: a name or a part of a number never selects an order */
const choose = async (lang, ids, empty) => {
  const orders = (await Promise.all(ids.slice(0, 50).map((id) => getOrderById(id).catch(() => null)))).filter(Boolean);
  const open = orders.filter((o) => CANCELLABLE.includes(o.orderStatus));
  if (orders.length && !open.length) {
    const shown = orders.slice(0, 5).map((o) => `${o.orderNumber} (${o.orderStatus})`).join(', ');
    return { ask: pick(lang, `No matching order can be cancelled any more: ${shown}. Nothing was changed.`, `Koi milta hua order ab cancel nahi ho sakta: ${shown}. Kuch change nahi hua.`), blocks: [] };
  }
  const out = askWhich(lang, 'order', open.slice(0, CHOICES).map(row), empty);
  if (open.length <= CHOICES) return out;
  return { ...out, ask: `${out.ask} ${pick(lang, `These are ${CHOICES} of ${open.length}; for another one, write its full order number.`, `Ye ${open.length} mein se ${CHOICES} hain; doosre ke liye poora order number likhein.`)}` };
};
const idsOf = (orders) => orders.map((o) => String(o._id));

const ordersOfCustomer = async (who, lang) => {
  if (who.id) return { ids: idsOf((await getCustomerById(who.id)).orders) };
  const [{ customers, pagination }, { orders }] = await Promise.all([listCustomers({ search: who.value, orders: 'with', limit: CHOICES }), listOrders({ search: who.value, limit: 50 })]);
  if (pagination.total > CHOICES) return { ask: pick(lang, `${pagination.total} customers match "${who.value}". Please write the order number, or the customer's full name.`, `"${who.value}" se ${pagination.total} customers milte hain. Order number ya customer ka poora naam likhein.`) };
  const own = await Promise.all(customers.map((c) => getCustomerById(String(c._id))));
  return { ids: [...new Set([...own.flatMap((c) => idsOf(c.orders)), ...idsOf(orders)])] };
};

const findTarget = async ({ order, customer }, ctx) => {
  const { lang } = ctx;
  const none = pick(lang, 'Which order should be cancelled? Please write its full order number.', 'Kaunsa order cancel karna hai? Poora order number likh dein.');
  const notFound = (value) => pick(lang, `I could not find an order matching "${value}". Please check the order number.`, `"${value}" se milta koi order nahi mila. Order number check karein.`);
  const fromCustomer = async (who, name) => {
    const found = await ordersOfCustomer(who, lang);
    return found.ask ? { ask: found.ask, blocks: [] } : choose(lang, found.ids, notFound(name));
  };
  if (order) {
    const at = pointedAt('order', order, ctx);
    if (at.id) return { id: at.id };
    if (at.choose) return choose(lang, at.choose, none);
    if (at.value) {
      const term = at.value.replace(/^(?:order\s*)?(?:number|no\.?|#)?\s*/i, '').trim();
      if (term.length < 3) return { ask: none, blocks: [] };
      const { orders } = await listOrders({ search: term, limit: 50 });
      const exact = orders.filter((o) => o.orderNumber.toLowerCase() === term.toLowerCase());
      if (exact.length === 1) return { id: String(exact[0]._id) };
      // (nothing found: a customer's phone number, for example)
      return orders.length ? choose(lang, idsOf(orders), none) : fromCustomer({ value: term }, at.value);
    }
  }
  const who = customer ? pointedAt('customer', customer, ctx) : {};
  if (who.id || who.value?.length >= 3) return fromCustomer(who, who.value || 'this customer');
  const shown = (ctx.refs || []).filter((r) => r.type === 'order').map((r) => r.id);
  if (shown.length) return choose(lang, shown, none);
  return choose(lang, idsOf((await listOrders({ status: 'Pending', sort: 'newest', limit: CHOICES })).orders), none);
};

// ---------- the reason ----------
const askReason = (o, lang) => pick(lang,
  `Why should ${o.orderNumber} be cancelled? Please write the reason in a few words, for example "Customer requested cancellation", "Duplicate order" or "Product unavailable". The customer sees it.`,
  `${o.orderNumber} kyun cancel karna hai? Wajah chand alfaaz mein likhein, jaise "Customer requested cancellation", "Duplicate order" ya "Product unavailable". Ye customer ko bhi nazar aayegi.`);
const PROBLEMS = {
  missing: ['', ''],
  long: [`The reason is too long (at most ${MAX_REASON} characters).`, `Wajah bohat lambi hai (zyada se zyada ${MAX_REASON} characters).`],
  unsafe: ['The reason must be plain text, without links or code.', 'Wajah sada text honi chahiye, link ya code ke baghair.'],
  personal: ['The reason seems to contain a phone number, an e-mail address or a password, and the customer sees it.', 'Wajah mein phone number, e-mail ya password lagta hai, aur ye customer ko nazar aati hai.'],
};

/** Shown word for word on every card, whatever the language */
const CANNOT_UNDO = 'This action will cancel this order. It cannot be undone by restoring the previous code. The order must be recreated or handled through the existing recovery process if cancellation was incorrect.';

// ---------- rules ----------
/** Why this order cannot be cancelled here, or '' */
export const cancelBlock = ({ order: o, checking }, lang) => {
  const n = o.orderNumber;
  const no = (en, ur) => `${pick(lang, en, ur)} ${pick(lang, 'Nothing was changed.', 'Kuch change nahi hua.')}`;
  if (o.orderStatus === 'Cancelled') return no(`${n} is already cancelled.`, `${n} pehle se cancelled hai.`);
  if (o.orderStatus === 'Delivered') return no(`${n} has been delivered, and delivered orders cannot be cancelled.`, `${n} deliver ho chuka hai, delivered order cancel nahi ho sakta.`);
  if (!CANCELLABLE.includes(o.orderStatus)) return no(`${n} is ${o.orderStatus}: it is already with the courier and can no longer be cancelled.`, `${n} ${o.orderStatus} hai: courier ke paas ja chuka hai, ab cancel nahi ho sakta.`);
  if (o.paymentStatus !== 'Pending') return no(`The payment of ${n} is marked ${o.paymentStatus}. Cancelling refunds nothing, and the cancellation e-mail says that no payment was taken, so please look at it on its order page first.`, `${n} ki payment ${o.paymentStatus} hai. Cancel karne se refund nahi hota, aur e-mail mein likha hota hai ke koi payment nahi li gayi, is liye pehle order page par dekhein.`);
  if (checking) return no(`${n} is being checked automatically right now. Please try again in a moment.`, `${n} abhi automatic check mein hai. Thori der baad koshish karein.`);
  return '';
};

const units = (o) => o.items.reduce((n, i) => n + i.quantity, 0);
const returned = (o) => (o.restock?.items || []).filter((l) => l.state === 'restored').reduce((n, l) => n + l.quantity, 0);
const stockState = (o) => o.restock?.status || 'none';

const NOTICE = {
  none: ['This customer no longer has an account, so no cancellation e-mail is sent.', 'Is customer ka account ab mojood nahi, is liye cancellation ki e-mail nahi jati.'],
  queued: ['The cancellation e-mail for the customer is queued. Its delivery has not been confirmed yet.', 'Customer ki cancellation e-mail queue mein hai. Pohanchne ki tasdeeq abhi nahi hui.'],
  sent: ['The e-mail automation reports that the cancellation e-mail was sent.', 'E-mail automation ke mutabiq cancellation ki e-mail bhej di gayi hai.'],
  failed: ['The cancellation e-mail could not be sent. Please contact the customer yourself.', 'Cancellation ki e-mail nahi bheji ja saki. Customer se khud rabta karein.'],
  missing: ['The cancellation e-mail is not queued yet. The e-mail automation normally creates it again by itself; please check Admin → Automation.', 'Cancellation ki e-mail abhi queue mein nahi hai. E-mail automation aam tor par isay khud dobara banata hai; Admin → Automation dekh lein.'],
};
const stockText = (o, lang) => (stockState(o) === 'done'
  ? pick(lang, `${plural(returned(o), 'item')} returned to stock.`, `${returned(o)} item stock mein wapas aa gaye hain.`)
  : pick(lang, 'Some of its stock has not been returned yet: please press "Retry restock" on the order page.', 'Kuch stock abhi wapas nahi aaya: order page par "Retry restock" dabayein.'));
const outcome = ({ order: o, notice }, lang, first) => [first, stockText(o, lang), pick(lang, ...NOTICE[notice])].join(' ');

const cancelOrder = {
  name: 'cancel_order',
  enabled: () => adminAssistantSettings().cancelActions,
  about: 'Cancel one order. The server reads the reason from the question itself, so give only the order, or the customer when no order number was given. Asking whether an order can be cancelled is not this action.',
  args: {
    order: words(60, 'order number exactly as the admin wrote it, or item:N from the previous answer; leave out when not given'),
    customer: words(80, 'customer name, e-mail or phone number, or item:N from the previous answer; only when no order number was given'),
    reason: { ...words(MAX_REASON, ''), internal: true },
  },
  target: 'order',
  targetType: 'order',
  records: true,
  settle: cancelRequestIn,
  meant: (_args, { message, draft, lang }) => (isCancelRequest(message, draft) ? '' : pick(lang, 'Do you want to cancel an order? Please write "cancel order" with the order number and the reason.', 'Kya order cancel karna hai? "cancel order", order number aur wajah likhein.')),
  find: findTarget,
  load: loadOrder,
  values: ({ reason }, record, { lang, message, draft }) => {
    if (cancelBlock(record, lang)) return { values: {} }; // answered by blocked(); no reason is needed for that
    if (wantsSilence(message)) return { ask: `${pick(lang, 'The existing cancellation e-mail belongs to every cancellation and cannot be left out here.', 'Cancellation ki e-mail har cancellation ka hissa hai, yahan isay roka nahi ja sakta.')} ${askReason(record.order, lang)}` };
    if (reason) return { values: { reason } };
    return { ask: [pick(lang, ...PROBLEMS[reasonIn(message, draft).problem || 'missing']), askReason(record.order, lang)].filter(Boolean).join(' ') };
  },
  // (the reason is checked again when the button is pressed, like everything else)
  blocked: (record, { reason }, lang) => cancelBlock(record, lang) || (reasonProblem(reason) ? pick(lang, 'A cancellation needs a reason. Nothing was changed.', 'Cancel karne ke liye wajah zaroori hai. Kuch change nahi hua.') : ''),
  version: ({ order: o }) => ({ orderStatus: o.orderStatus, paymentStatus: o.paymentStatus, totalAmount: o.totalAmount, modifications: o.modifications?.length || 0, updatedAt: new Date(o.updatedAt).toISOString() }),
  stale: (lang) => pick(lang, 'This order was changed after the preview, so this confirmation did not cancel it.', 'Preview ke baad ye order change ho gaya, is liye is confirmation se cancel nahi kiya gaya.'),
  label: ({ order: o }) => o.orderNumber,
  card: ({ order: o }, { reason }, lang) => ({
    title: pick(lang, 'Cancel order', 'Order cancel'),
    target: { label: 'Order', value: o.orderNumber, link: { to: `/admin/orders/${o._id}` } },
    // "Cancel" would be unclear on this card
    dismiss: { button: pick(lang, 'Keep order', 'Order rehne dein'), heading: 'Order kept' },
    facts: [
      { label: 'Customer', value: o.customer?.name || o.deliveryAddress?.fullName || 'Deleted customer' },
      { label: 'Placed on', value: showDateTime(o.createdAt) },
      { label: 'Products', value: o.items.map(itemText).join('; ') },
      { label: 'Order total', value: `${formatRs(o.totalAmount)}, delivery ${formatRs(o.deliveryCharges)} included` },
      { label: 'Payment', value: `${o.paymentMethod} · ${o.paymentStatus}` },
      { label: 'Delivery to', value: o.deliveryAddress?.city || '—' },
      ...(o.shipping?.courier || o.shipping?.trackingNumber ? [{ label: 'Courier', value: [o.shipping.courier, o.shipping.trackingNumber].filter(Boolean).join(' · ') }] : []),
      { label: 'Reason', value: reason },
    ],
    changes: [{ label: 'Order status', from: o.orderStatus, to: 'Cancelled' }],
    impact: [
      pick(lang, `${plural(units(o), 'item')} ${units(o) === 1 ? 'goes' : 'go'} back to stock. The order total and the payment record stay as they are, and nothing is refunded.`, `${units(o)} item stock mein wapas aayenge. Order ka total aur payment record wahi rahenge, koi refund nahi hota.`),
      o.customer?._id
        ? pick(lang, 'When you confirm, the existing cancellation e-mail for the customer is queued, with this reason in it. The e-mail automation sends it, so its delivery is not guaranteed here. The customer also sees the reason on their order page.', 'Confirm karne par customer ki mamool ki cancellation e-mail is wajah ke sath queue hogi. E-mail automation isay bhejta hai, is liye pohanchne ki guarantee yahan nahi. Wajah customer ke order page par bhi nazar aati hai.')
        : pick(lang, ...NOTICE.none),
    ],
    warnings: [CANNOT_UNDO, ...(lang === 'roman_ur' ? ['Is se ye order cancel ho jayega. Purana code wapas lagane se ye wapas nahi hota. Ghalti se cancel hua to order dobara banana hoga ya mojooda recovery process se hal karna hoga.'] : [])],
  }),
  run: ({ order: o }, { reason }, { admin, unchangedSince }) => updateStatus(String(o._id), admin, { status: 'Cancelled', cancelReason: reason }, { unchangedSince }),
  snapshot: ({ order: o, notice }) => ({ orderStatus: o.orderStatus, paymentStatus: o.paymentStatus, stock: stockState(o), itemsReturned: returned(o), notification: notice }),
  affected: ({ order: o }) => ({ orderNumber: o.orderNumber, items: units(o), totalAmount: o.totalAmount }),
  request: (_record, { reason }) => ({ reason }),
  // "Cancelled" alone is not enough: the stock has to be back and the e-mail queued, otherwise the result says what is open
  done: ({ order: o, notice }) => o.orderStatus === 'Cancelled' && stockState(o) === 'done' && notice !== 'missing',
  unfinished: (after, lang) => (after.order.orderStatus === 'Cancelled' ? outcome(after, lang, pick(lang, `Order ${after.order.orderNumber} is now Cancelled, but not every step is complete.`, `Order ${after.order.orderNumber} ab Cancelled hai, lekin har step mukammal nahi hua.`)) : ''),
  success: (after, _values, lang) => outcome(after, lang, pick(lang, `Order ${after.order.orderNumber} is now Cancelled.`, `Order ${after.order.orderNumber} ab Cancelled hai.`)),
};

export default [cancelOrder];
