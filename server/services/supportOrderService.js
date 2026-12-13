import Order from '../models/Order.js';

/*
 * Order questions in the support chat — READ-ONLY, logged-in customers only, and never sent to Gemini.
 *
 * - Orders are always loaded with { customer: <the logged-in user's id> }. An order number typed by the customer
 *   is only looked up INSIDE that filter, so another customer's order can never be found, and a foreign or
 *   unknown number gets the same "not found on your account" answer (nothing about whether it exists).
 * - Answers are written from the database fields (status, history dates, courier / tracking number). Nothing
 *   says "shipped" or "delivered" unless orderStatus says so.
 * - Only what the customer can already see under My Orders is returned: no internal ids; the delivery address and
 *   phone only in masked form on a single-order card (Milestone 3), never in list cards. No
 *   phone or e-mail.
 */

const MY = String.raw`\bmy\s+(?:(?:last|latest|recent|previous|current|new|first|second|other|whole)\s+)?`;
const ORDER_WORDS = '(?:orders?|parcels?|packages?|deliver(?:y|ies)|shipments?|purchases?)';
const ORDER_NUMBER_RE = /\bSTL-\d{6}-[A-Z0-9]{5}\b/i;
// Something that looks like an order reference but is not in Stitchly's format ("ST-12345"): looked up the
// same way (inside the customer's own orders), so it simply is not found
export const LOOSE_NUMBER_RE = /\bSTL?-[A-Z0-9-]{3,20}\b/i;
export { ORDER_NUMBER_RE };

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

// Simple Roman Urdu wording of the same database facts (Milestone 3)
const describeRoman = (o) => {
  const n = o.orderNumber;
  switch (o.orderStatus) {
    case 'Pending':
      return `Order ${n} mil gaya hai aur confirm hone ka intezar hai.`;
    case 'Confirmed':
      return `Order ${n} confirm ho gaya hai aur dispatch ke liye tayyar kiya jayega.`;
    case 'Preparing':
      return `Order ${n} dispatch ke liye tayyar ho raha hai. Abhi ship nahi hua.`;
    case 'Shipped': {
      const s = o.shipping || {};
      const when = statusChangedAt(o, 'Shipped');
      return `Order ${n} ship ho gaya hai${s.courier ? ` (${s.courier})` : ''}${when ? `, ${fmtDate(when)} ko` : ''}.${s.trackingNumber ? ` Tracking number ${s.trackingNumber} hai.` : ' Tracking number abhi add nahi hua.'}`;
    }
    case 'Delivered': {
      const when = o.deliveredAt || statusChangedAt(o, 'Delivered');
      return `Order ${n} deliver ho chuka hai${when ? ` (${fmtDate(when)})` : ''}.`;
    }
    case 'Cancelled': {
      const when = o.cancelledAt || statusChangedAt(o, 'Cancelled');
      return `Order ${n} cancel ho chuka hai${when ? ` (${fmtDate(when)})` : ''}.`;
    }
    default:
      return `Order ${n} ka status "${o.orderStatus}" hai.`;
  }
};

// One sentence, built only from database fields
export const describeOrderStatus = (o, lang = 'en') => {
  if (lang === 'roman_ur') return describeRoman(o);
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

// Masked delivery details for the chat (the full address is on the My Orders page behind the login)
const maskPhone = (p = '') => (p.length >= 7 ? `${p.slice(0, 4)} ***${p.slice(-3)}` : '');
const maskStreet = (s = '') => {
  const words = String(s).split(/\s+/).filter(Boolean);
  return words.length <= 2 ? `${words[0] || ''}…` : `${words.slice(0, 2).join(' ')} …`;
};

// What the chat shows for an order: the same information as the customer's My Orders page
export const toOrderCard = (o, { detail = false, lang = 'en' } = {}) => ({
  orderNumber: o.orderNumber,
  placedAt: o.createdAt,
  status: o.orderStatus,
  statusText: describeOrderStatus(o, lang),
  ...(detail ? {
    lines: (o.items || []).map((i) => ({ name: i.name, image: i.image || '', size: i.size || '', color: i.color || '', quantity: i.quantity, price: i.price, lineTotal: i.lineTotal })),
    subtotal: o.subtotal,
    deliveryCharges: o.deliveryCharges,
    delivery: o.deliveryAddress ? { name: o.deliveryAddress.fullName, city: o.deliveryAddress.city, street: maskStreet(o.deliveryAddress.street), phone: maskPhone(o.deliveryAddress.phone) } : undefined,
    ...(o.cancelReason && o.orderStatus === 'Cancelled' ? { cancelReason: o.cancelReason } : {}),
  } : {}),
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

const ORDER_FIELDS = 'orderNumber orderStatus paymentStatus statusHistory shipping deliveredAt cancelledAt cancelReason items subtotal deliveryCharges totalAmount paymentMethod deliveryAddress createdAt updatedAt';

/**
 * Answers an order question for `user` (the authenticated account, or undefined for a guest).
 * Returns { text, orders?, loginRequired?, handoverOffered? }.
 */
export const answerOrderQuestion = async (text, user, { lang = 'en' } = {}) => {
  const ru = lang === 'roman_ur';
  const card = (o, detail = false) => toOrderCard(o, { detail, lang });
  if (!user?._id) {
    return {
      text: ru ? 'Orders dekhne ke liye pehle login kar lein — order details sirf usi account ko dikhayi jati hain jis ne order kiya. Login kar ke dobara poochein.' : 'I can check your orders once you are logged in — order details are only shown to the account that placed them. Please log in, then ask me again.',
      loginRequired: true,
    };
  }
  const customer = user._id;
  const typed = (text.match(ORDER_NUMBER_RE) || text.match(LOOSE_NUMBER_RE))?.[0]?.toUpperCase();

  if (typed) {
    const order = await Order.findOne({ customer, orderNumber: typed }).select(ORDER_FIELDS).lean();
    if (!order) {
      const recent = await Order.find({ customer }).sort({ createdAt: -1 }).limit(3).select(ORDER_FIELDS).lean();
      return {
        text: ru
          ? `Aap ke account par order ${typed} nahi mila. Number check kar lein${recent.length ? ' — ye aap ke recent orders hain' : ''}.`
          : `I couldn't find order ${typed} on your account. Please check the number${recent.length ? ' — here are your most recent orders' : ''}.`,
        ...(recent.length ? { orders: recent.map((o) => card(o)) } : {}),
      };
    }
    return { text: describeOrderStatus(order, lang), orders: [card(order, true)], focus: order.orderNumber };
  }

  const orders = await Order.find({ customer }).sort({ createdAt: -1 }).limit(5).select(ORDER_FIELDS).lean();
  if (!orders.length) {
    return { text: ru ? 'Is account par abhi koi order nahi hai. Order karne ke baad main yahan us ka status bata sakti hoon.' : "You don't have any orders on this account yet. When you place one, I can tell you its status here." };
  }
  // "my previous orders" / history → list; "my previous order" (singular) / "latest" → the newest order
  const wantsList = (/\b(past|all|history|orders)\b/i.test(text) || /\bprevious\s+orders\b/i.test(text)) && orders.length > 1;
  if (wantsList) {
    return {
      text: ru
        ? `Ye aap ke ${orders.length === 5 ? 'paanch sab se recent' : orders.length} orders hain. ${describeOrderStatus(orders[0], lang)}`
        : `Here are your ${orders.length === 5 ? 'five most recent' : orders.length} orders. ${describeOrderStatus(orders[0], lang)}`,
      orders: orders.map((o) => card(o)),
      list: orders.map((o) => o.orderNumber),
    };
  }
  if (/\b(latest|last|newest|recent|previous)\b/i.test(text) && !/\b(orders)\b/i.test(text)) {
    return { text: describeOrderStatus(orders[0], lang), orders: [card(orders[0], true)], focus: orders[0].orderNumber };
  }
  const open = orders.filter((o) => !['Delivered', 'Cancelled'].includes(o.orderStatus));
  const focus = open[0] || orders[0];
  const others = open.length > 1 ? (ru ? ` Aap ke ${open.length} orders process mein hain — sab neeche hain.` : ` You have ${open.length} orders in progress — they are all listed below.`) : '';
  const shown = (open.length > 1 ? open : [focus]).slice(0, 5);
  return {
    text: `${describeOrderStatus(focus, lang)}${others}`,
    orders: shown.length === 1 ? [card(focus, true)] : shown.map((o) => card(o)),
    ...(shown.length === 1 ? { focus: focus.orderNumber } : { list: shown.map((o) => o.orderNumber) }),
  };
};

/** Short, factual order context for the support agent's private note (the customer's own recent orders). */
export const orderContextForAgent = async (user) => {
  if (!user?._id) return '';
  const orders = await Order.find({ customer: user._id }).sort({ createdAt: -1 }).limit(3).select(ORDER_FIELDS).lean();
  if (!orders.length) return 'No orders on this account.';
  return orders.map((o) => `${o.orderNumber} — ${o.orderStatus}, ${fmtMoney(o.totalAmount)}, placed ${fmtDate(o.createdAt)}`).join('\n');
};
