import Order from '../models/Order.js';

/*
 * Order questions in the support chat — READ-ONLY, logged-in customers only, and never sent to Gemini.
 *
 * - Orders are always loaded with { customer: <the logged-in user's id> }. An order number typed by the customer
 *   is only looked up INSIDE that filter, so another customer's order can never be found, and a foreign or
 *   unknown number gets the same "not found on your account" answer (nothing about whether it exists).
 * - Answers are written from the database fields (status, history dates, courier / tracking number). Nothing
 *   says "shipped" or "delivered" unless orderStatus says so.
 * - Only what the customer can already see under My Orders is returned: no internal ids, no delivery address,
 *   phone or e-mail.
 */

const MY = String.raw`\bmy\s+(?:(?:last|latest|recent|previous|current|new|first|second|other|whole)\s+)?`;
const ORDER_WORDS = '(?:orders?|parcels?|packages?|deliver(?:y|ies)|shipments?|purchases?)';
const ORDER_NUMBER_RE = /\bSTL-\d{6}-[A-Z0-9]{5}\b/i;

const ORDER_INTENT_RES = [
  new RegExp(`${MY}${ORDER_WORDS}\\b`, 'i'),
  /\border\s*(?:status|history|number|no\.?|#|tracking|update)\b/i,
  /\btrack(?:ing)?\b.{0,30}\b(?:order|parcel|package|shipment)\b/i,
  /\b(?:where|when)(?:'s| is| will)?\s+(?:my|our)\b.{0,20}\b(?:order|parcel|package|stuff|items?)\b/i,
  /\b(?:has|have|is|was|did)\s+(?:my|the)\s+(?:order|parcel|package)\b/i,
  /\b(?:previous|past|recent|all)\s+orders\b/i,
  ORDER_NUMBER_RE,
];

// Things the assistant must not decide or invent: it offers a person instead
const POLICY_RE = /\b(returns?|returning|refunds?|exchanges?|exchanging|cancel(?:l?ed|l?ing|lation)?|complain(?:t|ts)?|damaged|defective|faulty|torn|wrong\s+(?:item|size|colou?r|product|order)|missing\s+(?:item|piece|parcel)|delivery\s+(?:charges?|fees?|costs?|times?)|shipping\s+(?:charges?|fees?|costs?|times?)|how\s+long\s+(?:does|will|is)\b.{0,20}\bdeliver|change\s+(?:my\s+)?(?:delivery\s+)?address|payment\s+(?:problem|issue|failed|error)|paid\s+twice|discount\s+code|coupon|voucher)\b/i;
const HUMAN_RE = /\b(human|real\s+person|live\s+(?:agent|chat|person)|customer\s+(?:service|care|support)|support\s+team|representative|(?:talk|speak|chat)\s+(?:to|with)\s+(?:a\s+|an\s+|the\s+|your\s+|some\s*)?(?:person|agent|human|team|staff|someone|somebody|one|manager|owner|you\s+guys))\b/i;

export const isOrderQuestion = (text) => ORDER_INTENT_RES.some((re) => re.test(text));
export const isPolicyQuestion = (text) => POLICY_RE.test(text);
export const wantsHuman = (text) => HUMAN_RE.test(text);

const fmtMoney = (n) => `Rs ${Math.round(n).toLocaleString('en-PK')}`;
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' }) : '');

const statusChangedAt = (o, status) => [...(o.statusHistory || [])].reverse().find((h) => h.to === status)?.changedAt;

// One sentence, built only from database fields
export const describeOrderStatus = (o) => {
  const n = o.orderNumber;
  switch (o.orderStatus) {
    case 'Pending':
      return `Order ${n} has been received and is waiting to be confirmed.`;
    case 'Confirmed':
      return `Order ${n} has been confirmed and will be prepared for dispatch.`;
    case 'Preparing':
      return `Order ${n} is being prepared for dispatch. It has not been shipped yet.`;
    case 'Shipped': {
      const s = o.shipping || {};
      const via = s.courier ? ` with ${s.courier}` : '';
      const track = s.trackingNumber ? ` The tracking number is ${s.trackingNumber}.` : ' A tracking number has not been added yet.';
      const when = statusChangedAt(o, 'Shipped');
      return `Order ${n} has been shipped${via}${when ? ` (on ${fmtDate(when)})` : ''}.${track}`;
    }
    case 'Delivered': {
      const when = o.deliveredAt || statusChangedAt(o, 'Delivered');
      return `Order ${n} was delivered${when ? ` on ${fmtDate(when)}` : ''}.`;
    }
    case 'Cancelled': {
      const when = o.cancelledAt || statusChangedAt(o, 'Cancelled');
      return `Order ${n} was cancelled${when ? ` on ${fmtDate(when)}` : ''}.`;
    }
    default:
      return `Order ${n} has the status "${o.orderStatus}".`;
  }
};

// What the chat shows for an order: the same information as the customer's My Orders page
export const toOrderCard = (o) => ({
  orderNumber: o.orderNumber,
  placedAt: o.createdAt,
  status: o.orderStatus,
  statusText: describeOrderStatus(o),
  itemCount: (o.items || []).reduce((sum, i) => sum + (i.quantity || 0), 0),
  items: (o.items || []).slice(0, 3).map((i) => i.name),
  total: o.totalAmount,
  totalText: fmtMoney(o.totalAmount),
  paymentMethod: o.paymentMethod,
  ...(o.shipping?.courier ? { courier: o.shipping.courier } : {}),
  ...(o.shipping?.trackingNumber && ['Shipped', 'Delivered'].includes(o.orderStatus) ? { trackingNumber: o.shipping.trackingNumber } : {}),
  ...(o.deliveredAt ? { deliveredAt: o.deliveredAt } : {}),
  link: '/my-orders',
});

const ORDER_FIELDS = 'orderNumber orderStatus statusHistory shipping deliveredAt cancelledAt items.name items.quantity totalAmount paymentMethod createdAt';

/**
 * Answers an order question for `user` (the authenticated account, or undefined for a guest).
 * Returns { text, orders?, loginRequired?, handoverOffered? }.
 */
export const answerOrderQuestion = async (text, user) => {
  if (!user?._id) {
    return {
      text: 'I can check your orders once you are logged in — order details are only shown to the account that placed them. Please log in, then ask me again.',
      loginRequired: true,
    };
  }
  const customer = user._id;
  const typed = text.match(ORDER_NUMBER_RE)?.[0]?.toUpperCase();

  if (typed) {
    const order = await Order.findOne({ customer, orderNumber: typed }).select(ORDER_FIELDS).lean();
    if (!order) {
      const recent = await Order.find({ customer }).sort({ createdAt: -1 }).limit(3).select(ORDER_FIELDS).lean();
      return {
        text: `I couldn't find order ${typed} on your account. Please check the number${recent.length ? ' — here are your most recent orders' : ''}.`,
        ...(recent.length ? { orders: recent.map(toOrderCard) } : {}),
      };
    }
    return { text: describeOrderStatus(order), orders: [toOrderCard(order)] };
  }

  const orders = await Order.find({ customer }).sort({ createdAt: -1 }).limit(5).select(ORDER_FIELDS).lean();
  if (!orders.length) {
    return { text: "You don't have any orders on this account yet. When you place one, I can tell you its status here." };
  }
  const wantsList = /\b(previous|past|all|history|orders)\b/i.test(text) && orders.length > 1;
  if (wantsList) {
    return {
      text: `Here are your ${orders.length === 5 ? 'five most recent' : orders.length} orders. ${describeOrderStatus(orders[0])}`,
      orders: orders.map(toOrderCard),
    };
  }
  const open = orders.filter((o) => !['Delivered', 'Cancelled'].includes(o.orderStatus));
  const focus = open[0] || orders[0];
  const others = open.length > 1 ? ` You have ${open.length} orders in progress — they are all listed below.` : '';
  return { text: `${describeOrderStatus(focus)}${others}`, orders: (open.length > 1 ? open : [focus]).slice(0, 5).map(toOrderCard) };
};

/** Short, factual order context for the support agent's private note (the customer's own recent orders). */
export const orderContextForAgent = async (user) => {
  if (!user?._id) return '';
  const orders = await Order.find({ customer: user._id }).sort({ createdAt: -1 }).limit(3).select(ORDER_FIELDS).lean();
  if (!orders.length) return 'No orders on this account.';
  return orders.map((o) => `${o.orderNumber} — ${o.orderStatus}, ${fmtMoney(o.totalAmount)}, placed ${fmtDate(o.createdAt)}`).join('\n');
};
