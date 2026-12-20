// WhatsApp conversation context and complete ordering in the chat (no website cart, no account)
//
// Runs on its OWN database (stitchly_wa_orders_test), created here and dropped at the end: no real product, order or
// customer is read or changed. Chatwoot is a small stand-in HTTP server, Gemini a stand-in function and n8n a stand-in
// webhook. Nothing is sent to WhatsApp, Brevo or Google. ZO_SHOW=1 prints the conversations.
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const DB = 'stitchly_wa_orders_test';
const uri = new URL(process.env.MONGO_URI);
uri.pathname = `/${DB}`;
const rnd = () => crypto.randomBytes(12).toString('hex');
const INBOX = `zo-${rnd()}`;
Object.assign(process.env, {
  MONGO_URI: uri.href, GEMINI_API_KEY: '', CLIENT_URL: 'https://shop.zo.test',
  CHATWOOT_ACCOUNT_ID: '1', CHATWOOT_CHAT_INBOX_ID: '3', CHATWOOT_CHAT_INBOX_IDENTIFIER: `zo-chat-${rnd()}`,
  CHATWOOT_WHATSAPP_INBOX_ID: '2', CHATWOOT_WHATSAPP_INBOX_IDENTIFIER: INBOX, CHATWOOT_BOT_TOKEN: `bot-${rnd()}`, CHATWOOT_WEBHOOK_SECRET: rnd(), CHATWOOT_TEAM_ID: '1', CHATWOOT_ASSIGNEE_ID: '1',
  WHATSAPP_AI_ENABLED: 'true', WHATSAPP_AI_MESSAGE_LIMIT: '1000', WHATSAPP_AI_DAILY_LIMIT: '1000', WHATSAPP_AI_HOURLY_LIMIT: '5000', WHATSAPP_AI_READ_MS: '1', SUPPORT_ORDER_RATE_LIMIT: '50',
  N8N_WEBHOOK_SECRET: rnd() + rnd(), N8N_INBOUND_SECRET: rnd() + rnd(), NODE_ENV: 'test',
});
const mongoose = require('mongoose');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && extra ? '  ' + String(extra).slice(0, 900) : ''}`); };
const listen = (handler) => new Promise((r) => { const s = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => handler(req, res, b)); }); s.listen(0, '127.0.0.1', () => r(s)); });
const until = async (fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

// ---------- stand-ins ----------
const convs = new Map();
let nextId = 5000, postsDown = false;
const conv = (id) => { if (!convs.has(id)) convs.set(id, { source: `src-${id}`, messages: [], labels: [] }); return convs.get(id); };
const chatwoot = await listen((req, res, body) => {
  const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  const path = req.url.split('?')[0];
  const pub = /\/contacts\/([^/]+)\/conversations\/(\d+)\/messages$/.exec(path);
  if (pub) return send(200, conv(Number(pub[2])).messages.filter((m) => !m.private).slice(-20));
  const acc = /^\/api\/v1\/accounts\/1\/conversations\/(\d+)\/(\w+)$/.exec(path);
  if (!acc) return send(404, {});
  const c = conv(Number(acc[1]));
  if (acc[2] !== 'messages') return send(200, { payload: c.labels });
  if (postsDown) return send(503, {});
  const m = { id: (nextId += 1), sender: { type: 'agent_bot', id: 1 }, ...JSON.parse(body) };
  c.messages.push(m);
  return send(200, m);
});
const events = [];
const n8n = await listen((req, res, body) => { events.push(JSON.parse(body)); res.writeHead(200); res.end('{}'); });
process.env.CHATWOOT_BASE_URL = `http://127.0.0.1:${chatwoot.address().port}`;
process.env.N8N_WEBHOOK_BASE_URL = `http://127.0.0.1:${n8n.address().port}`;

const logs = [];
for (const k of ['log', 'warn', 'error']) { const o = console[k]; console[k] = (...a) => { const l = a.join(' '); if (/^\[/.test(l)) logs.push(l); else o(...a); }; }
const load = (p) => import(new URL(`../../${p}`, import.meta.url));
const wa = await load('services/whatsappService.js');
const assistant = await load('services/assistantService.js');
const { placeDirectOrder } = await load('services/orderService.js');
const { handleCheckoutTurn, parseDelivery, saveAnswer } = await load('services/supportCheckoutService.js');
const { createLinkCode, guestCustomer, GUEST_DOMAIN } = await load('services/whatsappAccountService.js');
const { listCustomers } = await load('services/customerAdminService.js');
const { listOrders } = await load('services/orderAdminService.js');
const { DELIVERY_FEE, FREE_DELIVERY_THRESHOLD } = await load('config/orders.js');
const model = async (n) => (await load(`models/${n}.js`)).default;
const models = await Promise.all(['User', 'Category', 'Product', 'Order', 'Cart', 'SupportSession', 'SupportMessage', 'AutomationEvent', 'WhatsAppLinkCode'].map(model));
const [User, Category, Product, Order, Cart, Session, Message, AutomationEvent] = models;

await mongoose.connect(process.env.MONGO_URI);
if (mongoose.connection.db.databaseName !== DB) throw new Error('not the throwaway database');
await mongoose.connection.db.dropDatabase();
await Promise.all(models.map((m) => m.init()));

// ---------- helpers ----------
let chats = 100;
const chat = () => (chats += 1);
const event = (id, content) => {
  const m = { id: (nextId += 1), content, message_type: 'incoming', private: false, content_attributes: {}, sender: { id }, attachments: [], created_at: new Date().toISOString() };
  conv(id).messages.push({ ...m, sender: { type: 'contact' } });
  return { event: 'message_created', ...m, inbox: { id: 2 }, account: { id: 1 }, conversation: { id, inbox_id: 2, contact_inbox: { source_id: conv(id).source }, meta: { sender: { id, custom_attributes: { waha_whatsapp_chat_id: `92300${id}@c.us` } } } } };
};
const session = (id) => Session.findOne({ tokenHash: `whatsapp:${id}` }).lean();
const replies = (id) => conv(id).messages.filter((m) => m.sender?.type === 'agent_bot' && !m.private).map((m) => m.content);
const deliver = (ev) => wa.applyWhatsAppWebhook(ev, `zo-${rnd()}`);
const idle = async (id) => { const s = await session(id); if (s) await wa.work(s._id); };
const say = async (id, content) => {
  const had = replies(id).length;
  await deliver(event(id, content));
  await idle(id);
  return replies(id).slice(had).join('\n---\n');
};
const ai = (answer, extra = {}) => wa.setWhatsAppTestOptions({ provider: async (req) => { ai.seen = req; ai.calls += 1; return { data: { answer, productRefs: [], ...extra } }; } });
ai.calls = 0;
const orders = () => Order.countDocuments();
const stockOf = async (p) => (await Product.findById(p._id)).stock;
const rs = (x) => `Rs ${x.toLocaleString('en-PK')}`;

try {
  // ================= catalogue =================
  const east = await Category.create({ name: 'Eastern Wear' });
  const ready = await Category.create({ name: 'Ready to Wear', parentCategory: east._id });
  const maxis = await Category.create({ name: 'Dresses & Maxis' });
  const modest = await Category.create({ name: 'Abayas & Modest Wear', parentCategory: east._id });
  const outer = await Category.create({ name: 'Jackets & Outerwear' });
  const mk = (name, f) => Product.create({ name, description: 'A piece from our shop.', productType: 'Clothing', category: ready._id, price: 4500, stock: 10, sizes: ['S', 'M', 'L'], colors: ['Maroon'], isActive: true, ...f });
  const W1 = await mk('Khaddar Maroon Suit', { fabric: 'Khaddar', seasons: ['Winter'], price: 4200, stock: 12, isFeatured: true });
  const W2 = await mk('Velvet Evening Suit', { fabric: 'Velvet', seasons: ['Winter'], price: 4800, stock: 9, colors: ['Black', 'Green'] });
  const W3 = await mk('Marina Printed Suit', { fabric: 'Viscose Marina', seasons: ['Winter'], price: 7900, stock: 8, colors: ['Teal'] });
  await mk('Slub Lawn Suit', { fabric: 'Slub Lawn', seasons: ['Summer'], price: 3000 });
  await mk('Cotton Maxi', { fabric: 'Cotton', seasons: ['Summer'], category: maxis._id, price: 3900, colors: ['White'] });
  await mk('Nida Front Open Gown', { category: modest._id, fabric: 'Nida', price: 6500, colors: ['Black'], sizes: ['M'] });
  const WINTER = /Khaddar Maroon Suit|Velvet Evening Suit|Marina Printed Suit/;

  // ================= conversation context =================
  console.log('\n--- Conversation context');
  const A = chat();
  ai("No, we don't have a Winter Collection at the moment.");
  let r = await say(A, 'Do you have a Winter Collection?');
  check('a wrong "no" from the AI never reaches the customer: winter pieces are shown', WINTER.test(r) && !/don't have/i.test(r), r);
  check('the AI is told the search result', /"availabilityCheck":"available"/.test(ai.seen.prompt) && /Khaddar Maroon Suit/.test(ai.seen.prompt));
  check('summer pieces are not called winter (also "Slub Lawn")', !/Slub Lawn|Cotton Maxi/.test(r), r);
  check('price, sizes, colours and stock are shown', /Rs 4,200 · in stock/.test(r) && /Sizes: S, M, L/.test(r) && /Colours: Black, Green/.test(r), r);
  const callsBefore = ai.calls;
  r = await say(A, 'Are you sure? Please check again.');
  check('"are you sure?" searches again and stays with yes, without asking the AI', /Yes/.test(r) && WINTER.test(r) && ai.calls === callsBefore, r);
  const last = await Message.findOne({ session: (await session(A))._id, role: 'ai' }).sort({ seq: -1 });
  await Message.updateOne({ _id: last._id }, { $set: { text: 'No, we do not have a Winter Collection.' } }); // as the old assistant answered
  r = await say(A, 'Are you sure?');
  check('an earlier wrong answer is admitted and corrected', /earlier answer was wrong/i.test(r) && WINTER.test(r), r);

  ai('Yes! Here are our warm pieces.');
  for (const q of ['Winter dresses', 'show me warm outfits', 'winter wear', 'any cold-weather clothing?', 'sardiyon ke kapray dikhao', 'garam suit hain?']) {
    r = await say(chat(), q);
    check(`"${q}" finds the winter pieces`, WINTER.test(r) && !/Slub Lawn|Cotton Maxi/.test(r), r);
  }
  r = await say(chat(), 'Show me winter dresses under Rs. 5000');
  check('budget and season together', /Khaddar Maroon Suit/.test(r) && /Velvet Evening Suit/.test(r) && !/Marina/.test(r), r);
  const twill = await mk('Basic Twill Dress', { category: maxis._id, fabric: 'Twill', seasons: ['Winter'], price: 4543 });
  const K = chat();
  r = await say(K, 'Show me winter dresses under Rs. 5000');
  check('one piece named "dress" does not hide the other winter outfits', /Basic Twill Dress/.test(r) && /Khaddar Maroon Suit/.test(r) && !/Marina/.test(r), r);
  check('an English question is answered in English', /\(written in English: reply in English\)/.test(ai.seen.prompt));
  r = await say(K, 'What about the winter collection we discussed?');
  check('"the winter collection we discussed" is the whole collection, not the last narrow search', /Marina Printed Suit/.test(r), r);
  await Product.deleteOne({ _id: twill._id });
  r = await say(chat(), 'Do you have abayas?');
  check('a category the vocabulary does not know is found in the catalogue', /Nida Front Open Gown/.test(r), r);
  ai('Yes, we have a lovely Galaxy Collection!');
  r = await say(chat(), 'Do you have a Galaxy collection?');
  check('a collection that does not exist is not confirmed, whatever the AI says', !/lovely/i.test(r) && /couldn't find/i.test(r), r);
  ai('Yes, of course we have them in stock!');
  r = await say(chat(), 'hello dear');
  check('no search, no claim about availability', !/in stock/i.test(r), r);

  const sold = await mk('Warm Wool Coat', { category: outer._id, fabric: 'Wool', seasons: ['Winter'], stock: 0 });
  const statusOf = async (q) => (await assistant.findProducts(assistant.parseQuestion(q, await Category.find().lean()))).status;
  const seen = [await statusOf('winter suits'), await statusOf('winter jackets'), await statusOf('gota suits')].join();
  check('available / sold out / not found are told apart', seen === 'available,sold_out,not_found', seen);
  await Product.updateOne({ _id: sold._id }, { $set: { isActive: false } });
  check('… and a kind the shop has, but none on sale', (await statusOf('winter jackets')) === 'none_active');

  const find = Product.find;
  Product.find = () => { throw new mongoose.mongo.MongoNetworkError('down'); };
  r = await say(chat(), 'Do you have winter suits?');
  Product.find = find;
  check('when the catalogue cannot be read the customer is told exactly that', /can't check our catalogue/i.test(r) && !/don't have|couldn't find/i.test(r), r);

  const V = chat();
  ai('Yes, here it is.');
  await say(V, 'do you have velvet suits?');
  await Product.updateOne({ _id: W2._id }, { $set: { stock: 0 } });
  r = await say(V, 'are you sure? check again');
  check('a piece that sold out meanwhile is reported as changed', /availability has changed/i.test(r) && /sold out/i.test(r), r);
  await Product.updateOne({ _id: W2._id }, { $set: { stock: 9 } });

  console.log('\n--- Follow-up questions');
  const listed = async () => {
    const id = chat();
    ai('Yes! Here are our winter pieces.', { productRefs: ['P1', 'P2', 'P3'] });
    const out = await say(id, 'show me winter suits');
    return { id, names: [...out.matchAll(/\d\. \*\*(.+?)\*\*/g)].map((m) => m[1]) };
  };
  const WORD = ['first', 'second', 'third'];
  const { id: B, names } = await listed();
  ai.calls = 0;
  check('three numbered pieces', names.length === 3, names.join());
  r = await say(B, 'show me the second one');
  check('"the second one" opens that piece', r.startsWith(`**${names[1]}**`), r);
  r = await say(B, `show me the ${WORD[names.indexOf(W2.name)]} one`);
  check('… and the list is still known after looking at one piece', r.startsWith(`**${W2.name}**`), r);
  r = await say(B, 'Do you have it in black?');
  check('"in black?" is answered for that piece', /^Yes, Velvet Evening Suit comes in Black/.test(r), r);
  r = await say(B, 'and is it in pink?');
  check('a colour it does not have', /does not come in pink\. Available: Black, Green/.test(r), r);
  r = await say(B, 'What about its price?');
  check('its price', /price of Velvet Evening Suit is Rs 4,800/.test(r), r);
  r = await say(B, 'Is this available in medium?');
  check('its size', /^Yes, Velvet Evening Suit is available in size M/.test(r), r);
  r = await say(B, 'is ka size kya hai?');
  check('the same in Roman Urdu', /Velvet Evening Suit/.test(r) && /S, M, L/.test(r), r);
  check('none of these answers needed the AI', ai.calls === 0, String(ai.calls));
  ai('Yes, our winter pieces are here.');
  r = await say(B, 'What about the winter collection we discussed?');
  check('"the winter collection we discussed"', WINTER.test(r), r);
  const D = (await listed()).id;
  r = await say(D, 'what about under 4500?');
  check('"under 4500?" refines the previous question', /Khaddar Maroon Suit/.test(r) && !/Marina|Cotton Maxi/.test(r), r);
  const lone = chat();
  ai('How can I help?');
  r = await say(lone, 'Do you have it in black?');
  check('another customer who says "it" gets nothing of this conversation', !/Velvet Evening Suit comes/.test(r), r);
  check('the remembered search belongs to one conversation', !/"warm":true/.test(JSON.stringify((await session(lone)).memory)) && /"warm":true/.test(JSON.stringify((await session(B)).memory)));
  const fresh = await load('services/whatsappProductService.js?restarted=1'); // nothing in memory, as after a restart
  const turn = await fresh.productTurn({ session: await Session.findOne({ tokenHash: `whatsapp:${B}` }), text: 'show me the third one', lang: 'en', url: 'https://x' });
  check('after a restart the conversation continues from the database', turn?.text === names[2] && (await session(D)).memory?.filters?.budget?.max === 4500, JSON.stringify(turn));

  // ================= direct order =================
  console.log('\n--- Complete order in the chat, without an account or cart');
  const { id: O, names: shown } = await listed();
  const start = await stockOf(W1);
  r = await say(O, `I want the ${WORD[shown.indexOf(W1.name)]} one`);
  check('"I want the … one" picks the right piece and asks for the size', /Khaddar Maroon Suit/.test(r) && /1\. S\n2\. M\n3\. L/.test(r), r);
  r = await say(O, 'medium, 2 pieces');
  let s = await session(O);
  check('size and quantity in one message: straight on to the delivery', /full name/i.test(r) && s.checkout.quantity === 2 && s.checkout.size === 'M', r);
  check('a customer with an account is told how to use it', /shop\.zo\.test\/whatsapp/.test(r), r);
  r = await say(O, 'is cash on delivery available?');
  check('a question is not taken as a name', !(await session(O)).checkout.address.fullName, r);
  r = await say(O, 'Sara Khan');
  check('asks for the phone number', /mobile number/i.test(r), r);
  r = await say(O, '12345');
  check('a wrong number is refused', /valid Pakistani mobile/i.test(r), r);
  await say(O, '0300 1234567');
  r = await say(O, 'House 5, Street 2, near Return Chowk, Gulberg');
  check('an address with words like "return" is an address', /city/i.test(r) && /Return Chowk/.test((await session(O)).checkout.address.street), r);
  r = await say(O, 'Lahore');
  check('asks for the e-mail address for the confirmation', /email address/i.test(r), r);
  r = await say(O, 'sara@zo.test');
  check('a guest is asked whether the address may be remembered, without a claim about a profile', /remember this delivery address/.test(r) && /connect your account first/.test(r) && /House 5/.test(r) && /YES.*save it/.test(r), r);
  r = await say(O, 'yes');
  check('agreeing to that orders nothing', (await orders()) === 0 && (await User.countDocuments()) === 0 && /as soon as you have confirmed/.test(r), r);
  const sub = 2 * 4200, fee = FREE_DELIVERY_THRESHOLD && sub >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
  check('complete summary with the website\'s prices and delivery', ['Order summary', 'Khaddar Maroon Suit — Size M, Maroon', `2 × ${rs(4200)}`, `Subtotal: ${rs(sub)}`, `Delivery: ${fee ? rs(fee) : 'free'}`, `**Total: ${rs(sub + fee)}**`, 'Cash on Delivery', 'Sara Khan', 'House 5, Street 2', 'Lahore', 'Would you like me to confirm this order?'].every((x) => r.includes(x)), r);
  ai('Glad you like it.');
  for (const vague of ['okay', 'looks good', 'thanks', 'theek hai', 'sure']) {
    r = await say(O, vague);
    check(`"${vague}" does not place the order`, (await orders()) === 0 && (await session(O)).checkout.status === 'confirming', r);
  }
  check('nothing is created before the confirmation', (await User.countDocuments()) === 0 && (await stockOf(W1)) === start);
  const yes = event(O, 'Yes, confirm my order');
  await Promise.all([deliver(yes), deliver(yes), deliver(event(O, 'yes')), deliver(event(O, 'yes'))]);
  await idle(O); await idle(O);
  const placed = await Order.findOne().lean();
  check('one real order, also with a repeated webhook and more "yes"', (await orders()) === 1, String(await orders()));
  check('stock deducted exactly once', (await stockOf(W1)) === start - 2);
  r = replies(O).find((x) => /order is placed/.test(x)) || '';
  check('the confirmation shows the real order', [`Order ID: **${placed.orderNumber}**`, 'Product: Khaddar Maroon Suit — Size M, Maroon', 'Quantity: 2', `Total: ${rs(placed.totalAmount)}`, 'Payment: Cash on Delivery', 'Thank you for shopping with Stitchly!'].every((x) => r.includes(x)) && !/my-orders/i.test(r), r);
  check('the order holds the trusted price, address and note', placed.totalAmount === sub + fee && placed.deliveryAddress.city === 'Lahore' && placed.deliveryAddress.email === 'sara@zo.test' && /AI assistant/.test(placed.statusHistory[0].note));
  check('the website cart was not used', (await Cart.countDocuments()) === 0);
  const guest = await User.findById(placed.customer).select('+password').lean();
  check('the customer record is a guest nobody can log in with', guest.guest === true && guest.role === 'customer' && guest.email.endsWith(GUEST_DOMAIN) && guest.contactEmail === 'sara@zo.test' && guest.password.startsWith('$2'));
  await until(() => AutomationEvent.exists({ type: 'order.created' }));
  const stored = await AutomationEvent.find({ type: 'order.created' }).lean();
  check('one order.created event with the customer\'s e-mail, as for the website', stored.length === 1 && stored[0].payload.customer.email === 'sara@zo.test' && stored[0].payload.order.orderNumber === placed.orderNumber && stored[0].payload.order.totalAmount === placed.totalAmount, JSON.stringify(stored[0]?.payload?.customer));
  check('n8n received an event for the order', await until(() => events.some((e) => e.data?.order?.orderNumber === placed.orderNumber && e.data.customer.email === 'sara@zo.test')));
  check('no registration e-mail, and the internal key is in no event', !(await AutomationEvent.exists({ type: 'customer.registered' })) && !JSON.stringify([events, await AutomationEvent.find().lean()]).includes(GUEST_DOMAIN));
  const row = (await listOrders({})).orders[0], person = (await listCustomers({})).customers[0];
  check('the admin sees the name and the real e-mail', row.customer.email === 'sara@zo.test' && person.email === 'sara@zo.test' && person.name === 'Sara Khan' && !JSON.stringify([row, person]).includes(GUEST_DOMAIN));
  ai('Here you go.');
  await say(O, 'Do you have velvet?');
  check('delivery details never reach the AI', !/Sara|1234567|Gulberg|sara@|House 5/.test(ai.seen.prompt), ai.seen.prompt.slice(0, 500));
  r = await say(O, 'where is my order?');
  check('the customer can follow the order in this chat', r.includes(placed.orderNumber) && !/my-orders/.test(r), r);
  r = await say(chat(), `status of order ${placed.orderNumber}`);
  check('another WhatsApp customer cannot see it', !/Preparing|Pending|Confirmed|Khaddar|Sara|Lahore/.test(r), r);

  r = await say(O, 'order the Velvet Evening Suit in size L, 1 piece, black');
  check('size, colour and quantity given at once are not asked again; saved details need permission', /Shall I deliver this order there\?/.test(r) && /Reply \*\*YES\*\* to use this address/.test(r), r);
  r = await say(O, 'no');
  check('NO asks for another address', /address/i.test(r) && !(await session(O)).checkout.address.street, r);
  await say(O, 'Flat 7, Block B, Clifton');
  r = await say(O, 'Karachi');
  check('another address is not kept without asking', /replace the address I remember \(.*Gulberg, Lahore\)/.test(r), r);
  r = await say(O, 'no');
  check('new address in the summary, name and phone kept', /Flat 7/.test(r) && /Karachi/.test(r) && /Sara Khan/.test(r) && !/Gulberg/.test(r), r);
  r = await say(O, 'change quantity to 2');
  check('a change makes a new summary', /2 × Rs 4,800/.test(r) && /Reply \*\*YES\*\*/.test(r), r);
  r = await say(O, 'place order');
  check('"place order" confirms; still one customer record', (await orders()) === 2 && (await User.countDocuments()) === 1, r);

  const parsed = parseDelivery('Name: Ali Raza\nPhone: 0321-7654321\nAddress: House 9, Street 4, G-11\nCity: Islamabad\nali@zo.test');
  check('name, phone, address and city in one message are understood', JSON.stringify(parsed) === JSON.stringify({ fullName: 'Ali Raza', phone: '0321-7654321', street: 'House 9, Street 4, G-11', city: 'Islamabad', email: 'ali@zo.test' }), JSON.stringify(parsed));
  const HINA = 'Hina Ali, 0333 1112223, House 1 Street 1, Multan, hina@zo.test';
  const ask = `order the ${W3.name} in size S, 1 piece`;
  const order = async (id) => { await say(id, ask); await say(id, HINA); return say(id, 'no'); };

  const U = chat();
  await say(U, 'sardiyon ke kapray dikhao');
  r = await say(U, `${W1.name} order karna hai, size L, 1 piece`);
  check('Roman Urdu: the details are asked', /Poora naam likh dein/.test(r), r);
  r = await say(U, HINA);
  check('… the address question', /yaad rakhun\?/.test(r) && /Stitchly profile mein save karne ke liye/.test(r), r);
  r = await say(U, 'nahi, sirf is order ke liye');
  check('… the summary', /confirm kar dun/.test(r) && /Multan/.test(r), r);
  r = await say(U, 'haan ji confirm kar do');
  check('… "haan ji confirm kar do" places it', /order place ho gaya/.test(r) && (await orders()) === 3, r);

  // ================= things that go wrong =================
  console.log('\n--- Safety');
  const count = async () => [await orders(), await stockOf(W3)].join();
  const was = await count();
  const X = chat();
  r = await order(X);
  check('summary after one message with all details', /Order summary/.test(r) && /Multan/.test(r), r);
  await Product.updateOne({ _id: W3._id }, { $set: { stock: 0 } });
  r = await say(X, 'yes');
  check('sold out before the confirmation: no order', /sold out/i.test(r) && (await orders()) === 3, r);
  await Product.updateOne({ _id: W3._id }, { $set: { stock: 8 } });

  const Y = chat();
  await order(Y);
  await Product.updateOne({ _id: W3._id }, { $set: { isActive: false } });
  r = await say(Y, 'yes');
  check('taken off the shop before the confirmation: no order', /no longer available/i.test(r) && (await count()) === was, r);
  await Product.updateOne({ _id: W3._id }, { $set: { isActive: true } });

  const P = chat();
  await order(P);
  await Product.updateOne({ _id: W3._id }, { $set: { price: 8500, sellingPrice: 8500 } });
  r = await say(P, 'yes');
  check('a changed price needs a new confirmation', /price has changed/i.test(r) && /8,500/.test(r) && (await count()) === was, r);
  await Product.updateOne({ _id: W3._id }, { $set: { price: 7900, sellingPrice: 7900 } });

  const E = chat();
  await order(E);
  await Session.updateOne({ tokenHash: `whatsapp:${E}` }, { $set: { 'checkout.quote.at': new Date(Date.now() - 31 * 60e3) } });
  r = await say(E, 'yes');
  check('an expired summary is shown again instead of ordered', /checked everything again/i.test(r) && /Reply \*\*YES\*\*/.test(r) && (await count()) === was, r);
  r = await say(E, 'no');
  check('NO cancels', /No order was placed/.test(r) && (await count()) === was, r);

  const T = chat();
  await order(T);
  const confirmNow = async () => { const x = await Session.findOne({ tokenHash: `whatsapp:${T}` }); return handleCheckoutTurn({ session: x, user: undefined, text: 'yes', action: { type: 'confirm', value: String(x.checkout.version) }, strictConfirm: true }); };
  await Promise.all([confirmNow(), confirmNow(), confirmNow()]);
  check('three confirmations at the same moment: one order, stock once', (await count()) === '4,7', await count());

  const G = chat();
  await order(G);
  postsDown = true;
  r = await say(G, 'yes');
  check('the reply fails after the order was placed', r === '' && (await orders()) === 5);
  postsDown = false;
  await wa.retryWhatsApp(); await wa.retryWhatsApp();
  check('the confirmation arrives later, once, without a second order', replies(G).filter((x) => /order is placed/.test(x)).length === 1 && (await orders()) === 5);

  const H = chat();
  await order(H);
  wa.setWhatsAppTestOptions({ placer: async (...a) => { await placeDirectOrder(...a); throw new Error('connection lost'); } });
  r = await say(H, 'yes');
  check('order saved but the answer lost: it is found, not repeated', /order is placed/.test(r) && (await orders()) === 6, r);
  wa.setWhatsAppTestOptions();

  const Z = chat();
  await order(Z);
  const sz = await Session.findOne({ tokenHash: `whatsapp:${Z}` });
  const gz = await guestCustomer(sz, sz.checkout.address);
  const at = new Date(Date.now() - 1000);
  await Session.updateOne({ _id: sz._id }, { $set: { 'checkout.status': 'placing', 'checkout.placingAt': at, 'checkout.guest': true } });
  await placeDirectOrder(gz, [{ product: W3._id, size: 'S', color: 'Teal', quantity: 1 }], { deliveryAddress: sz.checkout.toObject().address, customerNotes: '', paymentMethod: 'Cash on Delivery' }, sz.checkout.quote.total);
  const seq = (await Session.findByIdAndUpdate(sz._id, { $inc: { nextSeq: 1 } })).nextSeq;
  await mongoose.connection.db.collection('supportmessages').insertOne({ session: sz._id, seq, role: 'customer', text: 'yes', chatwootMessageId: (nextId += 1), answer: 'pending', answeringAt: at, createdAt: new Date(), expiresAt: new Date(Date.now() + 1e8) });
  await wa.retryWhatsApp();
  check('a restart in the middle: the customer is told the order number', /order is placed/.test(replies(Z).at(-1)) && (await orders()) === 7, replies(Z).at(-1));
  r = await say(Z, 'yes');
  check('… and another yes orders nothing', (await orders()) === 7, r);

  wa.setWhatsAppTestOptions({ placer: async () => { throw new Error('database is down'); } });
  const L = chat();
  await order(L);
  r = await say(L, 'yes');
  check('a failed placement says so', /No order was created/.test(r) && (await orders()) === 7, r);
  wa.setWhatsAppTestOptions();
  await say(L, 'yes');
  check('… and can be tried again', (await orders()) === 8);

  // ================= identity =================
  console.log('\n--- Who the customer is');
  const owner = await User.create({ name: 'Nadia Owner', email: 'nadia@zo.test', password: rnd(), phone: '0345 1111111', address: { street: 'Villa 3, Secret Road', city: 'Quetta' } });
  const I = chat();
  await say(I, `order the ${W1.name} in size S, 1 piece`);
  r = await say(I, 'Nadia Owner, 0345 1111111, House 2 Street 2, Multan, nadia@zo.test');
  r += await say(I, 'no');
  check('an account\'s phone and e-mail typed in the chat open nothing of that account', !/Villa 3|Quetta/.test(r) && /Multan/.test(r), r);
  await say(I, 'yes');
  const its = await Order.findOne().sort({ createdAt: -1 }).lean();
  check('… the order does not land on that account', String(its.customer) !== String(owner._id) && (await User.countDocuments({ email: 'nadia@zo.test' })) === 1);
  await say(I, ask);
  r = await say(I, (await createLinkCode(owner)).code);
  check('with the code from the website the account is connected; its address is offered, not used', /now connected/.test(r) && /Villa 3/.test(r) && /Shall I deliver/.test(r), r);
  check('earlier guest orders of this person move to the account', String((await Order.findById(its._id)).customer) === String(owner._id));
  r = await say(I, 'yes');
  check('the summary uses the saved address after the yes', /Villa 3/.test(r) && /Order summary/.test(r), r);
  await say(I, 'yes');
  const own = await Order.findOne().sort({ createdAt: -1 }).lean();
  check('the order belongs to the account', String(own.customer) === String(owner._id) && own.deliveryAddress.email === 'nadia@zo.test');
  await say(I, `add the ${W2.name} in size S green to my cart`);
  check('the website cart still works for connected customers', (await Cart.findOne({ customer: owner._id }).lean())?.items.length === 1);
  r = await say(O, 'show my cart');
  check('without an account the cart still needs the website', /shop\.zo\.test\/whatsapp/.test(r) && /order right here without an account/.test(r) && (await Cart.countDocuments()) === 1, r);
  r = await say(O, 'disconnect');
  check('a guest has nothing to disconnect', /not connected/.test(r), r);
  // ================= saving the delivery address =================
  console.log('\n--- Saving the delivery address');
  let asks = 0;
  const suit = { toString: () => `order the ${W1.name} in size S, 1 piece${'!'.repeat((asks += 1) % 5)}` }; // (the same sentence again and again is taken for a loop)
  await Product.updateOne({ _id: W1._id }, { $set: { stock: 100 } });
  const { me, putMe } = await (async () => {
    const auth = await load('controllers/authController.js');
    const res = () => { const o = { status: () => o, json: (d) => { o.data = JSON.parse(JSON.stringify(d)); return o; } }; return o; };
    const get = async (id) => { const o = res(); auth.getMe({ user: await User.findById(id) }, o); return o.data.user; }; // what the website's account and checkout pages read
    return { me: get, putMe: async (id, body) => { const o = res(); await auth.updateMe({ user: { _id: id }, body }, o); return o.data.user; } };
  })();
  const account = (name, extra = {}) => User.create({ name, email: `${name.split(' ')[0].toLowerCase()}@zo.test`, password: rnd(), ...extra });
  const linked = async (user) => { const id = chat(); await say(id, (await createLinkCode(user)).code); return id; };
  const lastOrder = () => Order.findOne().sort({ createdAt: -1 }).lean();

  const ana = await account('Ana Malik');
  const J1 = await linked(ana);
  r = await say(J1, `${suit}`);
  check('nothing saved yet: the details are asked', /full name|mobile number/i.test(r), r);
  r = await say(J1, 'Ana Malik');
  r = /mobile number/i.test(r) ? await say(J1, '0301 2345678') : r;
  await say(J1, 'House 8, Street 9, Model Town');
  let n = await orders();
  r = await say(J1, 'Faisalabad');
  check('first order: asks whether to save the address to the profile', /save this delivery address to your Stitchly profile for future orders\?/.test(r) && /House 8/.test(r) && /Reply \*\*YES\*\* to save it/.test(r), r);
  check('nothing is saved before the answer', !(await me(ana._id)).address?.street && !(await me(ana._id)).phone);
  const waiting = await (await load('services/supportCheckoutService.js?restarted=2')).handleCheckoutTurn({ session: await Session.findOne({ tokenHash: `whatsapp:${J1}` }), user: ana, text: 'what did you ask?', strictConfirm: true });
  check('the open question is stored: a restart changes nothing', waiting === null && (await session(J1)).checkout.awaiting === 'save_address');
  const agree = event(J1, 'yes please save it');
  await Promise.all([deliver(agree), deliver(agree), deliver(agree)]);
  await idle(J1);
  let p = await me(ana._id);
  check('saved to the verified customer\'s profile: name, phone, street, city', p.name === 'Ana Malik' && p.phone === '03012345678' && p.address.street === 'House 8, Street 9, Model Town' && p.address.city === 'Faisalabad', JSON.stringify(p.address));
  check('a repeated webhook is answered once and leaves one address', replies(J1).filter((x) => /saved this delivery address/.test(x)).length === 1 && !Array.isArray(p.address) && (await User.countDocuments({ email: 'ana@zo.test' })) === 1);
  check('saving places no order; the summary still asks', (await orders()) === n && /House 8/.test(replies(J1).at(-1)) && /confirm this order\?/.test(replies(J1).at(-1)), replies(J1).at(-1));
  await say(J1, 'yes');
  const firstOrder = await lastOrder();
  check('the order has its own copy of the address', (await orders()) === n + 1 && firstOrder.deliveryAddress.street === 'House 8, Street 9, Model Town');

  r = await say(J1, `${suit}`);
  check('the next order offers the saved address', /saved delivery details: .*House 8/.test(r) && /Shall I deliver this order there\?/.test(r), r);
  r = await say(J1, 'yes');
  check('accepted: straight to the summary, nothing is asked again', /Order summary/.test(r) && /House 8/.test(r) && !/save/i.test(r), r);
  await say(J1, 'no');
  await say(J1, `${suit}`);
  await say(J1, 'no');
  await say(J1, 'Office 4, Mall Road');
  r = await say(J1, 'Lahore');
  check('a different address: asks before replacing, shows old and new', /already has this delivery address: House 8.*replace it/.test(r) && /Office 4/.test(r), r);
  r = await say(J1, 'no, keep the old one');
  check('declined: used for this order only', /for this order only/.test(r) && /Office 4/.test(r) && /Order summary/.test(r) && (await me(ana._id)).address.street === 'House 8, Street 9, Model Town', r);
  await say(J1, 'yes');
  check('… the order goes to the new address, the profile keeps the old one', (await lastOrder()).deliveryAddress.street === 'Office 4, Mall Road' && (await me(ana._id)).address.city === 'Faisalabad');
  await say(J1, `${suit}`);
  await say(J1, 'no');
  await say(J1, 'Office 4, Mall Road');
  await say(J1, 'Lahore');
  n = await orders();
  r = await say(J1, 'yes');
  p = await me(ana._id);
  check('approved: the profile has the new address', p.address.street === 'Office 4, Mall Road' && p.address.city === 'Lahore' && /saved this delivery address/.test(r) && (await orders()) === n, r);
  check('earlier orders keep their address', (await Order.findById(firstOrder._id).lean()).deliveryAddress.street === 'House 8, Street 9, Model Town');
  r = await say(J1, 'change quantity to 2');
  check('another change does not ask about the same address again', /Order summary/.test(r) && !/profile/i.test(r), r);
  r = await say(J1, 'change the address');
  check('the address can still be changed from the summary', /address/i.test(r) && (await session(J1)).checkout.awaiting === 'street', r);
  await say(J1, 'Shop 1, Liberty Market');
  await say(J1, 'Lahore');
  // changed on the website while the question was open
  await putMe(ana._id, { name: 'Ana Malik', phone: '0301 2345678', address: { street: 'Website House 77', city: 'Sialkot' } });
  r = await say(J1, 'yes');
  check('an address changed on the website meanwhile is not overwritten unseen', (await me(ana._id)).address.street === 'Website House 77' && /Website House 77/.test(r) && /replace/.test(r), r);
  r = await say(J1, 'Yes, confirm my order');
  check('"confirm my order" is no consent to save, and the save question never places an order', (await me(ana._id)).address.street === 'Website House 77' && (await orders()) === n && /Order summary/.test(r), r);
  await say(J1, 'no');
  r = await say(J1, `${suit}`);
  check('an address saved on the website is offered on WhatsApp', /Website House 77, Sialkot/.test(r), r);
  await say(J1, 'no'); await say(J1, 'House 3, Cantt Road'); await say(J1, 'Multan');
  const update = User.findByIdAndUpdate;
  User.findByIdAndUpdate = () => { throw new Error('down'); };
  r = await say(J1, 'yes');
  User.findByIdAndUpdate = update;
  check('when saving fails the customer is told and the order goes on', /couldn't save the address/.test(r) && /Order summary/.test(r) && /House 3/.test(r) && (await me(ana._id)).address.street === 'Website House 77', r);

  // somebody else
  const Q1 = chat();
  await say(Q1, `${suit}`);
  r = await say(Q1, 'Ana Malik, 0301 2345678, Street 99 House 1, Multan, ana@zo.test');
  check('typing a customer\'s phone and e-mail shows nothing of that account', !/Website House|Office 4|House 8/.test(r) && /remember/.test(r), r);
  r = await say(Q1, 'yes save it to my profile');
  check('… and writes nothing to it', (await me(ana._id)).address.street === 'Website House 77' && !/saved this delivery address to your Stitchly profile/.test(r), r);
  await say(Q1, 'yes');
  const g = await User.findById((await lastOrder()).customer).lean();
  check('a guest\'s address stays on the guest record of this WhatsApp contact', g.guest === true && g.address.street === 'Street 99 House 1' && g.savedContact.fullName === 'Ana Malik' && (await User.countDocuments({ email: 'ana@zo.test' })) === 1);
  r = await say(Q1, `${suit}`);
  check('… and is offered for the next WhatsApp order', /Street 99 House 1, Multan/.test(r) && /Shall I deliver/.test(r), r);
  const Q2 = chat();
  r = await say(Q2, `${suit}`);
  check('… but not to another WhatsApp contact', !/Street 99|Multan/.test(r) && /full name/.test(r), r);
  await say(Q2, HINA); await say(Q2, 'no, only for this order'); await say(Q2, 'yes');
  r = await say(Q2, `${suit}`);
  check('a guest who declined is not offered the address of the last order', !/House 1 Street 1/.test(r) && /full name/.test(r), r);
  await User.updateOne({ _id: g._id }, { $set: { 'savedContact.savedAt': new Date(Date.now() - 31 * 864e5) } });
  await say(Q1, 'cancel');
  r = await say(Q1, `${suit}`);
  check('a guest\'s address is forgotten after 30 days (the number may have a new owner)', !/Street 99/.test(r), r);

  // connecting at the question: the typed address is kept for the order and can go to the profile
  const bano = await account('Bano Shah', { phone: '0302 1111111' });
  const N1 = chat();
  await say(N1, `${suit}`);
  await say(N1, 'Bano Shah, 0302 1111111, House 6 Street 6, Quetta, bano@zo.test');
  r = await say(N1, (await createLinkCode(bano)).code);
  check('connecting the account at this point asks to save the typed address to the profile', /now connected/.test(r) && /to your Stitchly profile/.test(r) && /House 6/.test(r), r);
  r = await say(N1, 'haan save kar do');
  check('… "haan save kar do" saves it', (await me(bano._id)).address.city === 'Quetta', r);
  check('natural answers are understood', [['yes', 'yes'], ['save it', 'yes'], ['please remember it', 'yes'], ["no thanks", 'no'], ["don't save it", 'no'], ['just for this order', 'no'], ['never mind', 'no'], ['place my order', 'no'], ['cancel the order', ''], ['no, change the address', ''], ['what is the delivery time?', ''], ['change size to L', '']].every(([a, b]) => saveAnswer(a) === b), '');

  check('logs hold no personal details', !/Sara|Nadia|Hina|Ana |Bano|Model Town|zo\.test|1234567|Gulberg|Villa/.test(logs.join('\n')), logs.join('\n').slice(0, 400));
} catch (err) {
  fail += 1;
  console.log('FAIL  unexpected error', err);
} finally {
  await new Promise((r) => setTimeout(r, 800)); // background order checks
  if (mongoose.connection.db.databaseName === DB) await mongoose.connection.db.dropDatabase();
  await mongoose.disconnect();
  chatwoot.close(); n8n.close();
}
if (process.env.ZO_SHOW) for (const [id, c] of convs) console.log(`\n===== ${id}\n` + c.messages.map((m) => `${m.sender?.type === 'agent_bot' ? 'AI' : 'IN'}> ${m.content}`).join('\n'));
console.log(`\nWhatsApp context and orders: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
