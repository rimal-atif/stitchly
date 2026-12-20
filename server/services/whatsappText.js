import { formatRs } from './supportLanguage.js';

/*
 * Turns an answer of the support assistant (text + the cards and buttons the website shows) into one WhatsApp message.
 * No message is understood or decided here: every choice maps to an action the website's buttons also send, and the
 * server checks it again (supportService.aiReply).
 *
 *   renderReply(reply) → { text, options, yes, no }
 *     options  what "1", "2", … stand for: [{ type, value, label }]
 *     yes/no   what a plain "yes" / "no" stands for. Orders and changes are only ever confirmed with the word.
 *
 * Bold is written as **text** (Chatwoot's markdown); WAHA turns it into WhatsApp's own formatting.
 */

const MAX_LENGTH = 3500; // WhatsApp allows 4096 characters
const MAX_OPTIONS = 20;
const ru = (lang) => lang === 'roman_ur';
const t = (lang, en, roman) => (ru(lang) ? roman : en);

// Data that could break the formatting or look like it
const plain = (s) => String(s ?? '').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
const bold = (s) => `**${plain(s)}**`;
const variant = (size, color) => [size && `Size ${plain(size)}`, color && plain(color)].filter(Boolean).join(', ');

// ---------- wording ----------

// The assistant's texts are written for the website's buttons
const WORDING = [
  [/(?: —|:) tap "Talk to our team"(?: and a person will reply here)?\.?/gi, '. Type **agent** and our team will help you here.'],
  [/"Talk to our team" dabayein\.?/gi, '**agent** likh dein.'],
  [/ and tap "Confirm order" \(or tell me what to change\)\./gi, '.'],
  [/ "Confirm order" dabayein \(ya batayein kya change karna hai\)\./gi, '.'],
  [/You can tap "Confirm order" to try again, use the checkout page, or ask to talk to our team\./gi, 'Reply **YES** to try again, or type **agent** to talk to our team.'],
  [/Tap "(?:Order this|Add to cart)" on your choice\./gi, 'Reply with its number.'],
  [/and tap "(?:Order this|Add to cart)" on the one you like/gi, 'and reply with the number of the one you like'],
  [/(?:Apni pasand|pasand wale) par "(?:Order this|Add to cart)" dabayein/gi, 'Pasand wale ka number bhej dein'],
  [/tap "Remove" to take it out/gi, 'say "remove item 1" to take it out'],
  [/"Remove" dabayein/gi, '"remove item 1" likh dein'],
  [/Tap one:/g, 'Reply with its number:'],
  [/Ek select kar dein:/g, 'Number bhej dein:'],
  [/Tap "Go to checkout" to place the order for your whole cart on the checkout page\./gi, 'Open the checkout page to place the order for your whole cart:'],
  [/"Go to checkout" dabayein\./gi, 'checkout page kholein:'],
  [/Please tap "Yes, cancel order" or "Keep my order"\./gi, 'Reply **YES** to cancel it or **NO** to keep it.'],
  [/"Yes, cancel order" ya "Keep my order" dabayein\./gi, '**YES** ya **NO** bhej dein.'],
  [/Tap "Reorder" on an order or a piece\./gi, 'Reply with a number to buy it again.'],
  [/Order ya piece par "Reorder" dabayein\./gi, 'Dobara lene ke liye number bhej dein.'],
  [/(?:piece par )?"Similar options" dabayein/gi, '"similar options" likh dein'],
  [/tap "Similar options"(?: on a piece)?/gi, 'ask for "similar options"'],
  [/\btap "([^"]+)"/gi, 'type "$1"'], // whatever is left
  [/"([^"]+)" dabayein/gi, '"$1" likh dein'],
  [/each card says/gi, 'each one says'],
  [/har card par likha hai/gi, 'har ek ke sath likha hai'],
  [/\(see below\)/gi, '(see the list)'],
];
export const forWhatsApp = (text) => WORDING.reduce((out, [re, to]) => out.replace(re, to), String(text || '')).trim();

export const TEXT = {
  intro: (lang) => t(lang,
    "👋 You are chatting with Stitchly's automatic assistant. Type **agent** at any time to talk to a person.",
    '👋 Aap Stitchly ke automatic assistant se baat kar rahe hain. Team se baat karne ke liye kabhi bhi **agent** likh dein.'),
  handover: (lang) => t(lang,
    'Of course — our team has been told and a person will reply to you here. The automatic assistant is paused until they are done.',
    'Zaroor — hamari team ko bata diya gaya hai, koi yahin aap ko reply karega. Tab tak automatic assistant khamosh rahega.'),
  unreadable: (lang) => t(lang,
    'I can only read text messages. Please type your question (for example the name of the dress), or type **agent** to send it to our team.',
    'Main sirf text messages parh sakta hoon. Apna sawal likh dein (jaise dress ka naam), ya team se baat karne ke liye **agent** likh dein.'),
  edited: (lang) => t(lang,
    'I can\'t follow edited messages, so nothing was changed. Please send the new text as a new message.',
    'Edit kiye hue messages main nahi parh sakta, is liye kuch change nahi hua. Naya text naye message mein bhej dein.'),
  slowDown: (lang) => t(lang,
    'You have sent a lot of messages in a short while, so I will pause for now. Please try again later, or type **agent** to talk to our team.',
    'Aap ne thore waqt mein bohat messages bheje hain, is liye main abhi ruk raha hoon. Baad mein try karein, ya **agent** likh kar team se baat karein.'),
  checkFirst: (lang) => t(lang,
    'Our messages crossed, so I have not done anything yet. Please read my last message and then answer it.',
    'Hamare messages ek sath aa gaye, is liye abhi kuch nahi kiya. Mera last message parh kar phir jawab dein.'),
  failed: (lang) => t(lang,
    'Sorry, something went wrong on our side. Please send your message again, or type **agent** to talk to our team.',
    'Maazrat, hamari taraf se masla hua hai. Message dobara bhej dein, ya **agent** likh kar team se baat karein.'),
  badNumber: (lang, n) => t(lang, `Please reply with a number from 1 to ${n}.`, `1 se ${n} tak koi number bhej dein.`),
  sayYes: (lang) => t(lang,
    'Nothing has been ordered yet. To place the order please reply **YES**, or **NO** to cancel it.',
    'Abhi koi order place nahi hua. Order place karne ke liye **YES**, cancel karne ke liye **NO** bhej dein.'),
  cannotCheck: (lang) => t(lang,
    'Sorry, I can\'t check our shop at the moment, so I can\'t tell you what is available. Please ask me again in a few minutes, or type **agent**.',
    'Maazrat, main abhi shop check nahi kar pa raha, is liye availability nahi bata sakta. Thori der baad dobara poochein, ya **agent** likh dein.'),
  noAnswerOpen: (lang) => t(lang, 'Okay. How can I help you?', 'Theek hai. Main aap ki kya help kar sakta hoon?'),
  connect: (lang, url) => t(lang,
    `You can order right here without an account: just tell me which piece you want to order.\n\nFor your website cart and orders placed on the website I need to know your Stitchly account. It takes a moment:\n1. Open ${url}/whatsapp and log in\n2. Send me the code you see there\n\nPlease never give that code to anyone else.`,
    `Order aap yahin bina account ke kar sakte hain: bas bata dein kaunsa piece order karna hai.\n\nWebsite cart aur website ke orders ke liye pehle aap ka Stitchly account connect karna hoga:\n1. ${url}/whatsapp kholein aur login karein\n2. Wahan jo code nazar aaye, mujhe yahan bhej dein\n\nYe code kisi aur ko na dein.`),
  connected: (lang, who, days) => t(lang,
    `✅ This chat is now connected to your Stitchly account (${who}) for ${days} days. Type **disconnect** to end it.`,
    `✅ Ye chat ab aap ke Stitchly account (${who}) se ${days} din ke liye connect hai. Khatam karne ke liye **disconnect** likh dein.`),
  badCode: (lang, url) => t(lang,
    `This code is not valid any more. Please get a new one at ${url}/whatsapp`,
    `Ye code ab valid nahi hai. Naya code yahan se lein: ${url}/whatsapp`),
  tooManyCodes: (lang) => t(lang, 'Too many wrong codes. Please try again in an hour, or type **agent**.', 'Bohat zyada ghalat codes. Ek ghante baad try karein, ya **agent** likh dein.'),
  disconnected: (lang) => t(lang, 'Done — this chat is no longer connected to a Stitchly account.', 'Ho gaya — ye chat ab kisi Stitchly account se connect nahi hai.'),
  notConnected: (lang) => t(lang, 'This chat is not connected to a Stitchly account.', 'Ye chat kisi Stitchly account se connect nahi hai.'),
};

// ---------- cards ----------

const message = (lang, url) => {
  const blocks = [];
  const out = { options: [], yes: null, no: null, lang, url, blocks, numbers: true };
  out.add = (...lines) => { const text = lines.flat().filter(Boolean).join('\n'); if (text) blocks.push(text); };
  // Returns the number the customer can reply with, or 0 when there are too many choices
  out.option = (type, value, label) => (out.numbers && out.options.length < MAX_OPTIONS ? out.options.push({ type, value: String(value), label: plain(label) }) : 0);
  return out;
};
const numbered = (n, text) => (n ? `${n}. ${text}` : `• ${text}`);

// Sizes such as 38 and 40 are typed as they are; a "2" must never mean "the second size" there
const choices = (m, options, type) => {
  const list = (options || []).map(String);
  if (list.some((o) => /^\s*\d/.test(o))) {
    m.add(t(m.lang, `Please type your choice: ${list.join(', ')}`, `Apni choice likh dein: ${list.join(', ')}`));
    return;
  }
  m.add(list.map((o) => numbered(m.option(type, o, o), plain(o))));
};
const askYesNo = (m, yes, no, en, roman) => {
  m.yes = yes;
  m.no = no;
  m.add(t(m.lang, en, roman));
};

const price = (p) => `${formatRs(p.price)}${p.originalPrice > p.price ? ` (was ${formatRs(p.originalPrice)})` : ''}`;

const products = (m, reply) => {
  const adding = reply.cart?.step === 'choose'; // "which one should I add?"
  const stock = (p) => {
    if (p.orderable === false || p.stockStatus === 'out_of_stock') return ' · sold out';
    return p.stockStatus === 'low_stock' ? t(m.lang, ' · only a few left', ' · thore bache hain') : t(m.lang, ' · in stock', ' · stock mein hai');
  };
  for (const p of reply.products) {
    const n = m.option(adding ? 'cart_add_product' : 'product', p._id, p.name);
    m.add(`${n ? `${n}. ` : ''}${bold(p.name)}`, `${price(p)}${stock(p)}`, p.sizes?.length ? `Sizes: ${p.sizes.map(plain).join(', ')}` : '', p.colors?.length ? `Colours: ${p.colors.map(plain).join(', ')}` : '', p.matchNote ? plain(p.matchNote) : '', `${m.url}/products/${p._id}`);
  }
  if (m.options.length) m.add(adding
    ? t(m.lang, 'Reply with a number to add it to your cart.', 'Cart mein add karne ke liye number bhej dein.')
    : t(m.lang, 'Reply with a number to see details or order.', 'Details ya order ke liye number bhej dein.'));
};

const totals = (c) => [
  `Subtotal: ${formatRs(c.subtotal)}`,
  `Delivery: ${c.deliveryFee ? formatRs(c.deliveryFee) : 'free'}`,
  `**Total: ${formatRs(c.total)}**`,
];

const address = (d) => [plain(d?.fullName), plain(d?.phone), [d?.street, d?.city, d?.province, d?.postalCode].filter(Boolean).map(plain).join(', ')].filter(Boolean);

const checkout = (m, c, reminder) => {
  const { lang } = m;
  switch (c.step) {
    case 'size': return choices(m, c.options, 'size');
    case 'color': return choices(m, c.options, 'color');
    case 'use_saved':
      return askYesNo(m, { type: 'use_saved', value: 'yes' }, { type: 'use_saved', value: 'no' },
        'Reply **YES** to use this address or **NO** to enter a different one.', 'Isi address ke liye **YES**, doosre address ke liye **NO** bhej dein.');
    case 'save_address':
      m.add(address(c.delivery));
      return askYesNo(m, { type: 'save_address', value: 'yes' }, { type: 'save_address', value: 'no' },
        'Reply **YES** to save it or **NO** to use it for this order only. (Nothing is ordered yet.)', 'Save karne ke liye **YES**, sirf is order ke liye **NO** bhej dein. (Abhi kuch order nahi hua.)');
    case 'summary':
      m.add(
        reminder ? '' : '🧾 **Order summary**',
        `${plain(c.product?.name)}${variant(c.size, c.color) ? ` — ${variant(c.size, c.color)}` : ''}`,
        `${c.quantity} × ${formatRs(c.unitPrice)}`,
        totals(c),
        `Payment: ${plain(c.paymentMethod)}`,
      );
      m.add(t(lang, 'Deliver to:', 'Delivery address:'), address(c.delivery));
      return askYesNo(m, { type: 'confirm', value: String(c.version) }, { type: 'cancel', value: '' },
        'Would you like me to confirm this order? Reply **YES** to place this order, or **NO** to cancel it. You can also tell me what to change (size, colour, quantity or address).',
        'Kya main ye order confirm kar dun? Order place karne ke liye **YES**, cancel karne ke liye **NO** bhej dein. Size, colour, quantity ya address change karna ho to likh dein.');
    case 'placed':
      if (!c.already) {
        m.add(
          `Order ID: ${bold(c.orderNumber)}`,
          `Product: ${plain(c.name)}${variant(c.size, c.color) ? ` — ${variant(c.size, c.color)}` : ''}`,
          `Quantity: ${c.quantity}`,
          `Total: ${formatRs(c.total)}`,
          `Payment: ${plain(c.paymentMethod)}`,
        );
        m.add(t(lang, 'Thank you for shopping with Stitchly!', 'Stitchly se shopping karne ka shukriya!'));
      }
      return c.link ? m.add(`${m.url}${c.link}`) : undefined;
    default: return undefined;
  }
};

const cart = (m, c) => {
  const { lang } = m;
  switch (c.step) {
    case 'cart':
      if (!c.items?.length) return undefined;
      m.add(c.items.map((i) => `${i.index + 1}. ${plain(i.product.name)}${variant(i.size, i.color) ? ` — ${variant(i.size, i.color)}` : ''}\n   ${i.quantity} × ${formatRs(i.unitPrice)} = ${formatRs(i.lineTotal)}${i.message ? `\n   ⚠️ ${plain(i.message)}` : ''}`));
      m.add(totals(c));
      return m.add(
        t(lang, 'To change it, write for example "remove item 1" or "item 1 quantity 2".', 'Change karne ke liye likhein, jaise "remove item 1" ya "item 1 quantity 2".'),
        `Checkout: ${m.url}/checkout`,
      );
    case 'checkout_link': return m.add(`${m.url}/checkout`);
    case 'size': return choices(m, c.options, 'cart_size');
    case 'color': return choices(m, c.options, 'cart_color');
    case 'pick': return m.add(c.options.map((o) => numbered(m.option('cart_pick', o.index, o.label), plain(o.label))));
    case 'confirm_clear':
      return askYesNo(m, { type: 'cart_confirm', value: String(c.version) }, { type: 'cart_cancel', value: String(c.version) },
        'Reply **YES** to empty your cart or **NO** to keep it.', 'Cart khali karne ke liye **YES**, rakhne ke liye **NO** bhej dein.');
    case 'interest':
      return askYesNo(m, { type: 'cart_confirm', value: String(c.version) }, { type: 'cart_cancel', value: String(c.version) },
        'Reply **YES** to add it or **NO** to leave it.', 'Add karne ke liye **YES**, warna **NO** bhej dein.');
    case 'outfit':
    case 'outfit_final':
      m.add(c.items.map((i) => `• ${bold(i.product.name)}\n   ${[formatRs(i.price), variant(i.size, i.color)].filter(Boolean).join(' · ')}\n   ${m.url}/products/${i.product._id}`));
      m.add(`**Total: ${formatRs(c.total)}**`);
      return askYesNo(m, { type: 'cart_confirm', value: String(c.version) }, { type: 'cart_cancel', value: String(c.version) },
        'Reply **YES** to add the outfit to your cart or **NO** to leave it.', 'Outfit cart mein add karne ke liye **YES**, warna **NO** bhej dein.');
    default: return undefined;
  }
};

const orders = (m, reply) => {
  const { lang } = m;
  const one = reply.orders.length === 1 && reply.orders[0].lines;
  if (one) {
    const o = reply.orders[0];
    return m.add(
      `📦 ${bold(o.orderNumber)} — ${plain(o.status)}`,
      o.lines.map((l) => `${l.quantity} × ${plain(l.name)}${variant(l.size, l.color) ? ` (${variant(l.size, l.color)})` : ''}`),
      `Total: ${o.totalText}`,
      o.courier ? `Courier: ${plain(o.courier)}${o.trackingNumber ? ` · Tracking: ${plain(o.trackingNumber)}` : ''}` : '',
      `${m.url}/my-orders`,
    );
  }
  m.add(reply.orders.map((o, i) => {
    const n = reply.orderList ? m.option('order_view', `${reply.orderList}:${i}`, o.orderNumber) : 0;
    return `${numbered(n, `${bold(o.orderNumber)} — ${plain(o.status)} — ${o.totalText}`)}`;
  }));
  return m.options.length
    ? m.add(t(lang, 'Reply with a number to see an order.', 'Order dekhne ke liye number bhej dein.'))
    : m.add(`${m.url}/my-orders`);
};

const FIELD = { address: 'Delivery address', phone: 'Contact number', size: 'Size', color: 'Colour', quantity: 'Quantity', remove_item: 'Remove an item' };
const orderAction = (m, c) => {
  const { lang } = m;
  const version = String(c.version ?? '');
  switch (c.step) {
    case 'pick': return m.add(c.options.map((o) => numbered(m.option('order_pick', o.index, o.orderNumber), `${bold(o.orderNumber)} — ${plain(o.status)} — ${formatRs(o.total)}`)));
    case 'cancel_confirm':
      m.add(`📦 ${bold(c.order?.orderNumber)} — ${plain(c.order?.status)}`, (c.order?.lines || []).map((l) => `${l.quantity} × ${plain(l.name)}`), `Total: ${c.order?.totalText}`);
      return askYesNo(m, { type: 'order_confirm', value: version }, { type: 'order_cancel_action', value: version },
        'Reply **YES** to cancel this order or **NO** to keep it.', 'Order cancel karne ke liye **YES**, rakhne ke liye **NO** bhej dein.');
    case 'modify_confirm': {
      const p = c.preview || {};
      const show = (v = {}) => {
        if (p.type === 'address') return [v.street, v.city].filter(Boolean).map(plain).join(', ');
        if (p.type === 'phone') return plain(v.phone);
        return [variant(v.size, v.color), v.quantity && `Qty ${v.quantity}`].filter(Boolean).join(', ');
      };
      m.add(
        `✏️ ${bold(c.orderNumber)} — ${FIELD[p.type] || ''}`,
        p.itemName ? plain(p.itemName) : '',
        `${t(lang, 'Now', 'Abhi')}: ${show(p.before)}`,
        `${t(lang, 'New', 'Naya')}: ${p.type === 'remove_item' ? t(lang, 'removed from the order', 'order se hata diya jayega') : show(p.after)}`,
        p.totalAfter !== undefined ? `Total: ${p.difference ? `${formatRs(p.totalBefore)} → ${formatRs(p.totalAfter)}` : formatRs(p.totalAfter)}` : '',
      );
      return askYesNo(m, { type: 'order_confirm', value: version }, { type: 'order_cancel_action', value: version },
        'Reply **YES** to make this change or **NO** to leave the order as it is.', 'Change karne ke liye **YES**, warna **NO** bhej dein.');
    }
    case 'choose_change':
      m.no = { type: 'order_cancel_action', value: version };
      return m.add(c.options.map((o) => numbered(m.option('order_change', o, FIELD[o] || o), FIELD[o] || o)));
    case 'pick_item': return m.add(c.options.map((o) => numbered(m.option('order_pick_item', o.index, o.label), plain(o.label))));
    case 'value': return c.field === 'quantity' ? undefined : choices(m, c.options, 'order_value');
    default: return undefined;
  }
};

const LINE_STATUS = { short: 'limited stock', out_of_stock: 'sold out', variant: 'this option is gone', unavailable: 'no longer available' };
const boughtLine = (l) => `${plain(l.name)}${variant(l.size, l.color) ? ` — ${variant(l.size, l.color)}` : ''} × ${l.quantity}, ${formatRs(l.currentPrice ?? l.originalPrice)}${LINE_STATUS[l.status] ? ` (${LINE_STATUS[l.status]})` : ''}`;

const reorder = (m, c) => {
  const { lang } = m;
  const version = String(c.version ?? '');
  const no = { type: 'reorder_cancel', value: version };
  switch (c.step) {
    case 'history':
      return c.orders.forEach((o, i) => m.add(
        `📦 ${bold(o.orderNumber)}`,
        o.lines.map((l) => numbered(m.option('reorder_item', `${c.list}:${i}:${l.index}`, `Reorder ${l.name}`), boughtLine(l))),
        o.lines.length > 1 ? numbered(m.option('reorder_order', `${c.list}:${i}`, `Reorder ${o.orderNumber}`), t(lang, 'The whole order', 'Poora order')) : '',
      ));
    case 'bulk':
      m.add(c.lines.map((l) => `• ${boughtLine(l)}`));
      if (!c.addableCount) return undefined;
      m.add(`${t(lang, 'Estimated total', 'Andazan total')}: ${formatRs(c.estimate)}`);
      if (c.hasShort) m.add(numbered(m.option('reorder_use_available', version, 'Use the available quantity'), t(lang, 'Use the available quantity', 'Jitne available hain utne')));
      return askYesNo(m, { type: 'reorder_confirm', value: version }, no, 'Reply **YES** to add the available pieces to your cart or **NO** to leave it.', 'Available pieces cart mein add karne ke liye **YES**, warna **NO** bhej dein.');
    case 'item':
      if (c.sizes?.length > 1) m.add(`Sizes: ${c.sizes.map(plain).join(', ')}`);
      if (c.colors?.length > 1) m.add(`Colours: ${c.colors.map(plain).join(', ')}`);
      m.add(numbered(m.option('reorder_alternatives', version, 'Show similar options'), t(lang, 'Show similar options', 'Similar options dikhayein')));
      if (c.status === 'available') return askYesNo(m, { type: 'reorder_confirm', value: version }, no, 'Reply **YES** to add it to your cart or **NO** to leave it.', 'Cart mein add karne ke liye **YES**, warna **NO** bhej dein.');
      if (c.status === 'short') return askYesNo(m, { type: 'reorder_use_available', value: version }, no, `Reply **YES** to take ${c.canAdd} instead or **NO** to leave it.`, `${c.canAdd} lene ke liye **YES**, warna **NO** bhej dein.`);
      m.no = no;
      return undefined;
    case 'pick': return m.add(c.options.map((o) => numbered(m.option('reorder_pick', o.index, o.label), `${plain(o.label)} (${plain(o.orderNumber)})`)));
    default: return undefined;
  }
};

// The card repeats these sentences line by line
const withoutSummary = (text) => text.replace(/\s*(?:Here is your order summary: |Aap ka order summary: )[\s\S]*$/, '');

/** The last safety check for anything the assistant sends: WAHA runs a message starting with "wa/" as a command. */
export const safeToSend = (text) => {
  let out = String(text || '').replace(/^[\s​-‏⁠﻿]+/, '').trim();
  if (/^wa\s*\//i.test(out)) out = `Stitchly: ${out}`;
  return out.length > MAX_LENGTH ? `${out.slice(0, MAX_LENGTH - 1)}…` : out;
};

export const renderReply = (reply, { lang = 'en', url, guest = false }) => {
  const m = message(lang, url);
  if (reply.loginRequired) {
    m.add(TEXT.connect(lang, url));
  } else {
    const isReminder = Boolean(reply.notice && reply.checkout && !['placed', 'ended'].includes(reply.checkout.step));
    m.numbers = !isReminder; // "1" must answer the open question, not pick a product above it
    const text = forWhatsApp(reply.text);
    m.add(reply.checkout?.step === 'summary' ? withoutSummary(text) : text);
    if (reply.products?.length) products(m, reply);
    if (reply.orders?.length && reply.orderAction?.step !== 'pick') orders(m, reply);
    if (reply.cart) cart(m, reply.cart);
    if (reply.orderAction) orderAction(m, reply.orderAction);
    if (reply.reorder) reorder(m, reply.reorder);
    if (reply.checkout) {
      if (isReminder) {
        m.numbers = true;
        m.add(`⏳ ${plain(reply.notice)}`);
      }
      checkout(m, reply.checkout, isReminder);
    }
    if (reply.handoverOffered && !/\*\*agent\*\*/.test(text)) m.add(t(lang, 'Type **agent** to talk to our team.', 'Team se baat karne ke liye **agent** likh dein.'));
  }
  // A guest cannot log in, so "My Orders" would not open for them
  const text = m.blocks.join('\n\n');
  return { text: guest ? text.replaceAll(`\n${url}/my-orders`, '').trim() : text, options: m.options, yes: m.yes, no: m.no };
};

/** One product after the customer picked its number. */
export const renderProduct = (p, { lang, url, intro = '' }) => {
  const m = message(lang, url);
  m.add(intro);
  m.add(
    bold(p.name),
    `${price(p)}${p.stock > 0 ? (p.stock <= 5 ? ` · ${t(lang, `only ${p.stock} left`, `sirf ${p.stock} bache hain`)}` : t(lang, ' · in stock', ' · stock mein hai')) : ' · sold out'}`,
    p.fabric ? `Fabric: ${plain(p.fabric)}` : '',
    p.sizes?.length ? `Sizes: ${p.sizes.map(plain).join(', ')}` : '',
    p.colors?.length ? `Colours: ${p.colors.map(plain).join(', ')}` : '',
    `${url}/products/${p._id}`,
  );
  if (p.stock > 0) {
    m.add(
      numbered(m.option('order_product', p._id, 'Order it now'), t(lang, 'Order it now', 'Abhi order karein')),
      numbered(m.option('cart_add_product', p._id, 'Add it to my cart'), t(lang, 'Add it to my cart', 'Cart mein add karein')),
    );
  }
  return { text: m.blocks.join('\n\n'), options: m.options, yes: null, no: null };
};
