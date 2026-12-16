// Phase T API tests — the AI assistant on WhatsApp (services/whatsappService.js)
//
// Runs the real support routes in this process with a STAND-IN CHATWOOT (a small HTTP server that answers like
// Chatwoot's client API and agent-bot API). Events are signed like Chatwoot signs them. Nothing reaches the real
// Chatwoot, WAHA or a phone. No Gemini key is set; where the AI matters, a stand-in provider is used.
//
// CONTROLLED DATA: "PT …" products, "@pt.test" customers, sessions "whatsapp:99xxxx". All removed at the end; the
// real catalogue, orders and users are fingerprinted before and after.
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { idsOf, removeTestEvents } from './lib/testEvents.mjs';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
const rnd = () => crypto.randomBytes(12).toString('hex');
const SECRET = rnd(), BOT = `bot-${rnd()}`, INBOX = `pt-whatsapp-${rnd()}`;
Object.assign(process.env, {
  GEMINI_API_KEY: '', CLIENT_URL: 'https://shop.pt.test',
  CHATWOOT_ACCOUNT_ID: '1', CHATWOOT_CHAT_INBOX_ID: '3', CHATWOOT_CHAT_INBOX_IDENTIFIER: `pt-chat-${rnd()}`,
  CHATWOOT_WHATSAPP_INBOX_ID: '2', CHATWOOT_WHATSAPP_INBOX_IDENTIFIER: INBOX, CHATWOOT_BOT_TOKEN: BOT,
  CHATWOOT_WEBHOOK_SECRET: SECRET, CHATWOOT_TEAM_ID: '1', CHATWOOT_ASSIGNEE_ID: '1',
  WHATSAPP_AI_ENABLED: 'true', WHATSAPP_AI_MESSAGE_LIMIT: '1000', WHATSAPP_AI_DAILY_LIMIT: '1000', WHATSAPP_AI_HOURLY_LIMIT: '5000', WHATSAPP_AI_READ_MS: '1',
});
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const express = require('express');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && extra ? '  ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, seconds = 10) => { for (let i = 0; i < seconds * 20; i++) { if (await fn()) return true; await sleep(50); } return false; };

// ---------- stand-in Chatwoot ----------
const cw = { down: false, convs: new Map(), nextMsg: 900000, loseAnswers: 0, calls: [], beforePost: null };
const conv = (id) => {
  if (!cw.convs.has(id)) cw.convs.set(id, { source: `src-${id}`, messages: [], labels: [], assignee: null, team: null, status: 'open' });
  return cw.convs.get(id);
};
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    const url = new URL(req.url, 'http://x');
    const json = body ? JSON.parse(body) : null;
    const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    cw.calls.push(`${req.method} ${url.pathname}`);
    if (cw.down) return send(503, {});
    const pub = /^\/public\/api\/v1\/inboxes\/([^/]+)\/contacts\/([^/]+)\/conversations\/(\d+)\/messages$/.exec(url.pathname);
    if (pub) {
      const c = cw.convs.get(Number(pub[3]));
      if (pub[1] !== INBOX || !c || c.source !== pub[2]) return send(404, {});
      return send(200, c.messages.filter((m) => !m.private).slice(-20));
    }
    const acc = /^\/api\/v1\/accounts\/1\/conversations\/(\d+)\/(\w+)$/.exec(url.pathname);
    if (!acc || req.headers.api_access_token !== BOT) return send(401, {});
    const c = cw.convs.get(Number(acc[1]));
    if (!c) return send(404, {});
    if (acc[2] === 'labels') { if (req.method === 'POST') c.labels = json.labels; return send(200, { payload: c.labels }); }
    if (acc[2] === 'assignments') { if ('team_id' in json) c.team = json.team_id || null; else c.assignee = json.assignee_id || null; return send(200, {}); }
    if (acc[2] === 'messages') {
      if (!json.private && cw.beforePost) { const f = cw.beforePost; cw.beforePost = null; await f(Number(acc[1])); }
      const m = { id: (cw.nextMsg += 1), sender: { type: 'agent_bot', id: 1 }, ...json };
      c.messages.push(m);
      if (cw.loseAnswers > 0) { cw.loseAnswers -= 1; return req.socket.destroy(); }
      return send(200, m);
    }
    return send(404, {});
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
process.env.CHATWOOT_BASE_URL = `http://127.0.0.1:${stub.address().port}`;

// ---------- the API under test ----------
const logs = [];
for (const k of ['log', 'warn', 'error']) { const o = console[k]; console[k] = (...a) => { const line = a.join(' '); if (/^\[(whatsapp|support)\]/.test(line)) logs.push(line); else o(...a); }; }
const load = (p) => import(new URL(`../../${p}`, import.meta.url));
const wa = await load('services/whatsappService.js');
const text = await load('services/whatsappText.js');
const { default: routes } = await load('routes/supportRoutes.js');
const { errorHandler } = await load('middleware/errorMiddleware.js');
const { default: User } = await load('models/User.js');
const { default: Category } = await load('models/Category.js');
const { default: Product } = await load('models/Product.js');
const { default: Order } = await load('models/Order.js');
const { default: Cart } = await load('models/Cart.js');
const { default: SupportSession } = await load('models/SupportSession.js');
const { default: SupportMessage } = await load('models/SupportMessage.js');
const { default: LinkCode } = await load('models/WhatsAppLinkCode.js');
const app = express();
app.use(express.json({ verify: (req, _r, buf) => { req.rawBody = buf.toString('utf8'); } }));
app.use('/api/support', routes);
app.use(errorHandler);
const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
const B = `http://127.0.0.1:${server.address().port}/api/support`;

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
await Promise.all([SupportSession.init(), SupportMessage.init(), LinkCode.init()]);

const cleanup = async () => {
  const userIds = await idsOf(db, 'users', { email: /@pt\.test$/ });
  const oids = userIds.map((id) => new mongoose.Types.ObjectId(id));
  await removeTestEvents(db, { users: userIds, products: await idsOf(db, 'products', { name: /^PT / }) });
  const sessions = (await db.collection('supportsessions').find({ $or: [{ tokenHash: /^whatsapp:99\d{4}$/ }, { user: { $in: oids } }] }).project({ _id: 1 }).toArray()).map((s) => s._id);
  await db.collection('supportmessages').deleteMany({ session: { $in: sessions } });
  await db.collection('supportsessions').deleteMany({ _id: { $in: sessions } });
  await db.collection('supportwebhookdeliveries').deleteMany({ deliveryId: /^pt-/ });
  await db.collection('whatsapplinkcodes').deleteMany({ user: { $in: oids } });
  await db.collection('carts').deleteMany({ customer: { $in: oids } });
  await db.collection('orders').deleteMany({ customer: { $in: oids } });
  await db.collection('products').deleteMany({ name: /^PT / });
  await db.collection('categories').deleteMany({ name: /^PT / });
  await db.collection('users').deleteMany({ email: /@pt\.test$/ });
};
await cleanup();
const fingerprint = async () => crypto.createHash('sha256').update(JSON.stringify(await Promise.all([
  db.collection('products').find({ name: { $not: /^PT / } }, { projection: { name: 1, price: 1, stock: 1, isActive: 1 } }).sort({ _id: 1 }).toArray(),
  db.collection('orders').find({}, { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
  db.collection('users').find({ email: { $not: /@pt\.test$/ } }, { projection: { email: 1, updatedAt: 1 } }).sort({ _id: 1 }).toArray(),
]))).digest('hex');
const before = await fingerprint();

// ---------- events ----------
let n = 0;
const post = async (payload, { secret = SECRET, delivery = `pt-${rnd()}` } = {}) => {
  const raw = JSON.stringify(payload), ts = Math.floor(Date.now() / 1000);
  const sig = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`;
  const r = await fetch(`${B}/chatwoot/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chatwoot-Signature': sig, 'X-Chatwoot-Timestamp': String(ts), 'X-Chatwoot-Delivery': delivery }, body: raw });
  return { http: r.status, status: (await r.json()).status };
};
const about = (id, contact = {}) => ({ id, inbox_id: 2, status: 'open', contact_inbox: { source_id: conv(id).source }, meta: { sender: { id, name: 'PT Phone', identifier: null, phone_number: '+923000000000', custom_attributes: { waha_whatsapp_chat_id: `92300${id}@c.us` }, ...contact } } });
const messageEvent = (id, content, extra = {}, contact) => {
  const m = { id: (cw.nextMsg += 1), content, message_type: 'incoming', private: false, content_attributes: {}, sender: { id, name: 'PT Phone' }, attachments: [], created_at: new Date().toISOString(), ...extra };
  conv(id).messages.push({ ...m, ...(m.message_type === 'incoming' ? { sender: { type: 'contact' } } : {}) });
  return { event: 'message_created', ...m, inbox: { id: 2 }, account: { id: 1 }, conversation: about(id, contact) };
};
const statusEvent = (id, status) => ({ event: 'conversation_status_changed', ...about(id), status, account: { id: 1 } });
const agent = (id, content = 'Hello, this is Amna') => messageEvent(id, content, { message_type: 'outgoing', sender: { type: 'user', id: 7, name: 'Amna' } });
const phoneReply = (id, marker = '*📱 Sent from WhatsApp*') => messageEvent(id, `${marker}\n\nhello from the phone`, { message_type: 'outgoing', private: true, content_attributes: { external_echo: true }, sender: { type: 'user', id: 1, name: 'Admin' } });

const replies = (id) => conv(id).messages.filter((m) => m.sender?.type === 'agent_bot' && !m.private).map((m) => m.content);
const notes = (id) => conv(id).messages.filter((m) => m.private && m.sender?.type === 'agent_bot').map((m) => m.content);
const session = (id) => SupportSession.findOne({ tokenHash: `whatsapp:${id}` }).lean();
const idle = async (id) => {
  const s = await session(id);
  if (s) await wa.work(s._id);
};
/** A customer message; returns the new replies once the chat is quiet. */
const say = async (id, content, extra, contact) => {
  const had = replies(id).length;
  const r = await post(messageEvent(id, content, extra, contact));
  await idle(id);
  return { ...r, out: replies(id).slice(had).join('\n---\n'), count: replies(id).length - had };
};
const chat = () => 990000 + (n += 1);

try {
  // ================= set-up =================
  const floor = (await db.collection('products').find({ name: { $not: /^PT / }, isActive: true, stock: { $gt: 0 }, sellingPrice: { $gt: 0 } }).sort({ sellingPrice: 1 }).limit(1).next())?.sellingPrice || 1000000;
  const BUDGET = floor - 1;
  const cat = await Category.create({ name: 'PT Visible', isActive: true });
  const mk = (f) => Product.create({ description: 'PT test item.', productType: 'Clothing', category: cat._id, isActive: true, ...f });
  const P1 = await mk({ name: 'PT Lawn Black Kurta', fabric: 'Lawn', colors: ['Black'], sizes: ['S', 'M'], price: Math.round(BUDGET * 0.7), stock: 20 });
  const P2 = await mk({ name: 'PT Lawn Ivory Shirt', fabric: 'Lawn', colors: ['Ivory'], sizes: ['M'], price: Math.round(BUDGET * 0.6), stock: 20 });
  const pw = `Tst-${rnd()}`;
  const mkUser = (name, extra) => User.create({ name: `PT ${name}`, email: `${name.toLowerCase()}@pt.test`, password: pw, phone: '0300 7654321', address: { street: 'House 12, PT Secret Street', city: 'Lahore' }, createdAt: new Date(Date.now() - 4 * 86400000), ...extra });
  const ua = await mkUser('Ayesha'), ub = await mkUser('Bilal'), admin = await mkUser('Boss', { role: 'admin' });
  const orderOf = (u, num) => Order.create({ orderNumber: num, customer: u._id, items: [{ product: P1._id, name: P1.name, price: 100, quantity: 1, lineTotal: 100, size: 'M', color: 'Black' }], subtotal: 100, totalAmount: 100, deliveryAddress: { fullName: u.name, phone: '0300 7654321', street: 'x', city: 'Lahore' }, orderStatus: 'Preparing', createdAt: new Date(Date.now() - 86400000) });
  await orderOf(ua, 'STL-991231-PTAA1');
  await orderOf(ub, 'STL-991231-PTBB1');
  const tokenFor = (u) => jwt.sign({ id: u._id.toString(), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const getCode = async (u) => {
    const r = await fetch(`${B}/whatsapp-code`, { method: 'POST', headers: u ? { Authorization: `Bearer ${tokenFor(u)}` } : {} });
    return { status: r.status, ...(await r.json()) };
  };

  // ================= answers =================
  console.log('\n--- AI answers');
  const A = chat();
  let r = await say(A, `lawn outfits under Rs ${BUDGET}`);
  check('an English question is accepted at once and answered in the same conversation', r.status === 'accepted' && r.count === 1, JSON.stringify(r));
  check('real products with price and shop link', r.out.includes('PT Lawn Black Kurta') && r.out.includes(`https://shop.pt.test/products/${P1._id}`) && /Rs [\d,]+/.test(r.out), r.out);
  check('the first answer says it is automatic and how to reach a person', /^👋 .*automatic assistant.*\*\*agent\*\*/.test(r.out));
  check('no website wording (tap, button, below)', !/\btap\b|button|dabayein/i.test(r.out), r.out);
  check('the reply is posted by the bot as a public message with a reference', conv(A).messages.at(-1).message_type === 'outgoing' && !conv(A).messages.at(-1).private && /-\d+$/.test(conv(A).messages.at(-1).content_attributes.stitchly_ref));
  check('label ai-chat, nobody assigned', conv(A).labels.includes('ai-chat') && !conv(A).assignee);
  r = await say(A, 'ye wala kitne ka hai? size M mein chahiye');
  check('Roman Urdu is answered without the introduction', r.count === 1 && !/automatic assistant/.test(r.out), r.out);
  const R = chat();
  r = await say(R, `mujhe ${BUDGET} se kam lawn suit dikhao`);
  check('Roman Urdu question: Roman Urdu introduction and products', /Aap Stitchly ke automatic assistant/.test(r.out) && /PT Lawn/.test(r.out) && /number bhej dein/.test(r.out), r.out);
  r = await say(R, 'delivery charges kitne hain?');
  check('delivery charges come from the shop settings in Roman Urdu', r.count === 1 && /Rs|free/i.test(r.out), r.out);

  const L = chat();
  r = await say(L, `lawn outfits under Rs ${BUDGET}`);
  const names = [...r.out.matchAll(/(\d)\. \*\*(.+?)\*\*/g)].map((m) => m[2]);
  r = await say(L, '1');
  check('a number opens that product with its choices', r.out.startsWith(`**${names[0]}**`) && /1\. Order it now/.test(r.out) && /2\. Add it to my cart/.test(r.out), r.out);
  r = await say(L, '9');
  check('a number outside the list is asked again', /number from 1 to 2/.test(r.out), r.out);

  let asked = null;
  wa.setWhatsAppTestOptions({ provider: async (p) => { asked = p; throw new Error('FAKE AI is busy'); } });
  r = await say(chat(), 'What goes well with a black kurta for an evening party?');
  check('when Gemini fails the customer still gets an answer', r.count === 1 && asked !== null && !/FAKE|error/i.test(r.out), r.out);
  wa.setWhatsAppTestOptions();

  // ================= duplicates and loops =================
  console.log('\n--- Duplicates, loops and messages that need no answer');
  const D = chat();
  const ev = messageEvent(D, 'Do you have lawn kurtas?');
  await Promise.all([post(ev), post(ev), post(ev)]);
  await idle(D);
  check('the same message delivered three times is answered once', replies(D).length === 1 && (await SupportMessage.countDocuments({ session: (await session(D))._id, role: 'customer' })) === 1);
  const same = messageEvent(D, 'Any ivory shirts?');
  await post(same, { delivery: 'pt-same' });
  r = await post(same, { delivery: 'pt-same' });
  await idle(D);
  check('a repeated delivery id is recognised', r.status === 'duplicate delivery' && replies(D).length === 2);
  r = await post({ ...messageEvent(D, replies(D)[0], { message_type: 'outgoing', sender: { type: 'agent_bot', id: 1 } }) });
  await idle(D);
  check('the assistant\'s own message never triggers an answer', r.status.startsWith('ignored') && replies(D).length === 3 /* the copy itself */);
  const quiet = async (name, id, content, extra, contact) => {
    const x = await say(id, content, extra, contact);
    check(name, x.count === 0 && x.status.startsWith('ignored'), JSON.stringify(x));
  };
  const Q = chat();
  await quiet('WAHA control conversation is never touched', Q, 'help', {}, { identifier: 'whatsapp.integration', custom_attributes: {} });
  await quiet('groups are ignored', Q, 'hi all', {}, { custom_attributes: { waha_whatsapp_chat_id: '12036302@g.us' } });
  await quiet('channels are ignored', Q, 'news', {}, { custom_attributes: { waha_whatsapp_chat_id: '12036302@newsletter' } });
  await quiet('a blocked contact is ignored', Q, 'hi', {}, { blocked: true });
  await quiet('calls are ignored', Q, '📞🔔 **Incoming Voice Call**\n📱 Please open **WhatsApp** to answer.');
  await quiet('reactions are ignored', Q, '**Reacted** ❤️');
  await quiet('deleted messages are ignored', Q, '❌ **This message was deleted in WhatsApp**');
  await quiet('private notes are ignored', Q, 'yes', { private: true });
  await quiet('late messages (WAHA adds the time) are left to the team', Q, 'hello\n`🗓️ Mon, 14 Dec 2026, 10:00 AM`');
  await quiet('old events are left to the team', Q, 'hello', { created_at: new Date(Date.now() - 11 * 60000).toISOString() });
  check('none of them created a chat', !(await session(Q)));
  check('events of other inboxes do not reach this code', !wa.isWhatsAppEvent({ event: 'message_created', inbox: { id: 3 } }) && wa.isWhatsAppEvent({ event: 'message_created', inbox: { id: 2 } }));
  r = await post(messageEvent(Q, 'hi'), { secret: 'wrong' });
  check('an unsigned event is refused', r.http === 401 && !(await session(Q)));

  const U = chat();
  r = await say(U, '', { attachments: [{ file_type: 'audio', data_url: 'https://x/y.ogg' }] });
  check('a voice message gets one hint to type', r.count === 1 && /only read text/.test(r.out));
  r = await say(U, '', { attachments: [{ file_type: 'image', data_url: 'https://x/y.jpg' }] });
  check('more pictures do not repeat the hint', r.count === 0);
  const E = chat();
  r = await say(E, 'size L\n\n✏️ **Edited in WhatsApp**');
  check('an edited message changes nothing and is explained', /nothing was changed/.test(r.out));

  const W = chat();
  for (let i = 0; i < 6; i++) await say(W, 'Automatic reply: we are closed today.');
  check('an answering machine on the other side is stopped', replies(W).length === 3, String(replies(W).length));
  process.env.WHATSAPP_AI_MESSAGE_LIMIT = '3';
  const F = chat();
  for (let i = 0; i < 7; i++) await say(F, `question number ${i} about lawn`);
  check('rate limit: three answers, one notice, then silence', replies(F).length === 4 && /pause for now/.test(replies(F).at(-1)), replies(F).at(-1));
  r = await say(F, 'agent');
  check('a person can be reached beyond the limit', (await session(F)).state === 'handover_requested');
  process.env.WHATSAPP_AI_MESSAGE_LIMIT = '1000';

  // ================= handover =================
  console.log('\n--- Handover');
  const H = chat();
  await say(H, 'hi');
  r = await say(H, 'I want to talk to a person please');
  let s = await session(H);
  check('the customer asks for a person: told once, AI paused', s.state === 'handover_requested' && r.count === 1 && /person will reply to you here/.test(r.out), r.out);
  check('team and agent assigned, label changed, a private note explains it', conv(H).assignee === 1 && conv(H).team === 1 && conv(H).labels.includes('ai-handover') && !conv(H).labels.includes('ai-chat') && notes(H).length === 1 && /on WhatsApp/.test(notes(H)[0]) && !/website/.test(notes(H)[0]), JSON.stringify(notes(H)));
  r = await say(H, 'my parcel is late');
  check('while waiting for the team the AI is silent', r.status === 'left to the team' && r.count === 0);
  r = await post(agent(H));
  await idle(H);
  s = await session(H);
  check('the agent\'s reply: the person is in charge', r.status === 'a person is answering' && s.state === 'human_active' && s.agentName === 'Amna');
  r = await say(H, 'thanks, and lawn suits?');
  check('AI stays silent while the agent talks', r.count === 0);
  await post(statusEvent(H, 'open'));
  check('"open" events change nothing', (await session(H)).state === 'human_active');
  r = await post(statusEvent(H, 'resolved'));
  check('resolving hands the chat back', r.status === 'resolved' && (await session(H)).state === 'resolved');
  await post(statusEvent(H, 'open')); // Chatwoot reopens the conversation when the customer writes
  r = await say(H, `lawn outfits under Rs ${BUDGET}`);
  check('the next message is answered by the AI again, with the introduction', r.count === 1 && /automatic assistant/.test(r.out) && (await session(H)).state === 'ai_active', r.out);
  check('off the agent\'s list again', !conv(H).assignee && conv(H).labels.includes('ai-chat') && !conv(H).labels.includes('ai-handover'));
  for (const [name, msg] of [['Roman Urdu', 'mujhe kisi insaan se baat karni hai'], ['one word', 'Agent']]) {
    const x = chat();
    await say(x, msg);
    check(`handover request (${name})`, (await session(x)).state === 'handover_requested', replies(x).join());
  }

  const J = chat();
  await say(J, 'hello');
  await post(agent(J));
  await idle(J);
  check('an agent who simply replies takes over and is assigned', (await session(J)).state === 'human_active' && conv(J).assignee === 7 && conv(J).labels.includes('ai-handover'));
  const K = chat();
  await say(K, 'hello');
  await post(phoneReply(K, '*📱 Sent via API*'));
  check('a message sent through the API does not pause the AI', (await session(K)).state === 'ai_active');
  await post(phoneReply(K));
  await idle(K);
  r = await say(K, 'and the price?');
  check('a reply typed on the phone itself pauses the AI', (await session(K)).state === 'human_active' && r.count === 0);
  const N = chat();
  await post(agent(N, 'Hi, your dress is ready'));
  r = await say(N, 'great, thank you');
  check('a conversation an agent started stays with the agent', r.count === 0 && (await session(N)).state === 'human_active');
  const O = chat();
  conv(O).messages.push({ id: 1, content: 'earlier reply', message_type: 1, sender: { type: 'user', id: 7 } });
  r = await say(O, 'hello again');
  check('an agent talked here before the assistant existed: it stays silent and says why to the team', r.count === 0 && (await session(O)).state === 'human_active' && notes(O).some((x) => /Resolve the conversation/.test(x)));
  await post(statusEvent(O, 'resolved'));
  r = await say(O, 'do you have lawn kurtas?');
  check('… until it is resolved', r.count === 1);

  console.log('\n--- AI and agent at the same time');
  const X = chat();
  await say(X, 'hello');
  wa.setWhatsAppTestOptions({ provider: async () => { await post(agent(X, 'I am here')); throw new Error('busy'); } });
  r = await say(X, 'what should I wear to a winter wedding in Lahore?');
  check('an agent replies while the AI is thinking: the AI answer is not sent', r.count === 0 && (await session(X)).state === 'human_active', r.out);
  wa.setWhatsAppTestOptions();
  const Y = chat();
  await say(Y, 'hello');
  const lateAgent = agent(Y, 'Agent was faster'); // the event has not arrived yet, but Chatwoot already has the reply
  conv(Y).messages.pop();
  wa.setWhatsAppTestOptions({ provider: async () => { conv(Y).messages.push({ id: lateAgent.id + 100, content: 'x', message_type: 1, sender: { type: 'user', id: 7 } }); throw new Error('busy'); } });
  r = await say(Y, 'what should I wear to a summer wedding in Multan?');
  check('a reply Stitchly has not been told about yet is seen before sending', r.count === 0 && (await session(Y)).state === 'human_active', r.out);
  wa.setWhatsAppTestOptions();

  // ================= failures =================
  console.log('\n--- Failures');
  const G = chat();
  await say(G, 'hello');
  cw.down = true;
  r = await say(G, 'Do you have lawn kurtas?');
  check('Chatwoot unreachable: the event is accepted, nothing is lost', r.status === 'accepted' && r.count === 0);
  cw.down = false;
  await wa.retryWhatsApp();
  check('the answer arrives afterwards, once', replies(G).length === 2);
  cw.loseAnswers = 1;
  await say(G, 'And ivory shirts?');
  await wa.retryWhatsApp();
  await wa.retryWhatsApp();
  check('a lost confirmation does not send the answer twice', replies(G).length === 3, String(replies(G).length));
  const sg = await session(G);
  const interrupted = async (fields) => {
    const seq = (await SupportSession.findByIdAndUpdate(sg._id, { $inc: { nextSeq: 1 } })).nextSeq;
    return db.collection('supportmessages').insertOne({ session: sg._id, seq, role: 'customer', text: 'add it to my cart', chatwootMessageId: (cw.nextMsg += 1), answer: 'pending', createdAt: new Date(), expiresAt: new Date(Date.now() + 1e8), ...fields });
  };
  await interrupted({ answeringAt: new Date() });
  await wa.retryWhatsApp();
  check('interrupted by a restart: asked to send it again, not run twice', replies(G).length === 4 && /send your message again/.test(replies(G).at(-1)));
  await interrupted({ createdAt: new Date(Date.now() - 20 * 60000) });
  await wa.retryWhatsApp();
  check('a question that waited too long is not answered by the AI', replies(G).length === 4);
  process.env.WHATSAPP_AI_ENABLED = 'false';
  r = await say(G, 'hello?');
  check('switched off: nothing is answered', r.status === 'ignored (WhatsApp assistant is off)' && r.count === 0);
  await post(agent(G));
  check('… but an agent taking over is still noted', (await session(G)).state === 'human_active');
  check('… and no codes are given out', (await getCode(ua)).status === 503);
  process.env.WHATSAPP_AI_ENABLED = 'true';

  // ================= identity =================
  console.log('\n--- Customer identity');
  const I = chat(), I2 = chat();
  r = await say(I, 'Where is my order?');
  check('without an account no order is shown, also when the phone number is known', !/STL-/.test(r.out) && /shop\.pt\.test\/whatsapp/.test(r.out), r.out);
  check('a code needs a login', (await getCode(null)).status === 401);
  check('administrators get no code', (await getCode(admin)).status === 403);
  const c1 = await getCode(ua);
  check('a logged-in customer gets a short-lived code', c1.status === 201 && /^LINK-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(c1.code) && new Date(c1.expiresAt) - Date.now() <= 600000);
  check('only its hash is stored', !JSON.stringify(await LinkCode.find({ user: ua._id }).lean()).includes(c1.code.replace(/LINK-|-/g, '')));
  r = await say(I, 'LINK-AAAA-AAAA');
  check('a wrong code connects nothing', /not valid/.test(r.out) && !(await session(I)).user);
  r = await say(I, `my code is ${c1.code.toLowerCase()}`);
  check('the right code connects this chat and shows only a masked address', /now connected/.test(r.out) && r.out.includes('a•••@pt.test') && !r.out.includes('ayesha@pt.test') && String((await session(I)).user) === String(ua._id), r.out);
  r = await say(I2, c1.code);
  check('a code works once', /not valid/.test(r.out) && !(await session(I2)).user);
  r = await say(I, 'Where is my order?');
  check('now their own order is shown', /STL-991231-PTAA1/.test(r.out) && !/PTBB1/.test(r.out), r.out);
  r = await say(I, 'status of order STL-991231-PTBB1');
  check('another customer\'s order stays hidden', /couldn't find/.test(r.out) && !/Preparing.*PTBB1/.test(r.out), r.out);
  r = await say(I2, 'Where is my order?');
  check('another phone sees nothing of it', !/STL-/.test(r.out));
  const c2 = await getCode(ub);
  await say(I2, c2.code);
  r = await say(I2, 'Where is my order?');
  check('two phones, two accounts, never mixed', /PTBB1/.test(r.out) && !/PTAA1/.test(r.out), r.out);
  await SupportSession.updateOne({ tokenHash: `whatsapp:${I2}` }, { $set: { 'whatsapp.linkedUntil': new Date(Date.now() - 1000) } });
  r = await say(I2, 'Where is my order?');
  check('the connection ends by itself', !/STL-/.test(r.out) && !(await session(I2)).user);
  for (let i = 0; i < 6; i++) r = await say(I2, `LINK-BBB${'CDEFGH'[i]}-BBBB`);
  check('codes cannot be guessed', /Too many wrong codes/.test(r.out), r.out);
  const moved = messageEvent(I, 'Where is my order?');
  moved.conversation.contact_inbox.source_id = 'src-someone-else';
  conv(I).source = 'src-someone-else';
  await post(moved); await idle(I);
  check('a conversation that moves to another contact loses the account', !(await session(I)).user && !/STL-/.test(replies(I).at(-1)));
  const browser = await fetch(`${B}/session`, { headers: { 'X-Support-Session': `whatsapp:${I}` } });
  check('a WhatsApp chat cannot be opened from the website', browser.status === 403);

  // ================= cart and orders =================
  console.log('\n--- Cart and orders need an explicit yes');
  const M = chat();
  await say(M, `lawn outfits under Rs ${BUDGET}`);
  r = await say(M, `I want to buy the ${P1.name}`);
  check('ordering asks for the size with numbers', /1\. S\n2\. M/.test(r.out), r.out);
  r = await say(M, '2');
  check('"2" is the second size, then the quantity is asked', /How many/.test(r.out) && (await session(M)).checkout.size === 'M', r.out);
  r = await say(M, '2');
  check('"2" is now the quantity; the account is needed', (await session(M)).checkout.quantity === 2 && /\/whatsapp/.test(r.out), r.out);
  r = await say(M, (await getCode(ua)).code);
  check('after connecting the order continues by itself', /now connected/.test(r.out) && /House 12/.test(r.out) && /\*\*YES\*\*/.test(r.out), r.out);
  r = await say(M, 'yes');
  check('the summary shows item, total and address and asks for YES', /Order summary/.test(r.out) && /PT Lawn Black Kurta — Size M/.test(r.out) && /\*\*Total: Rs/.test(r.out) && /House 12/.test(r.out) && /Reply \*\*YES\*\* to place this order/.test(r.out) && !/\btap\b/i.test(r.out), r.out);
  const orders = () => Order.countDocuments({ customer: ua._id, orderNumber: { $ne: 'STL-991231-PTAA1' } });
  r = await say(M, 'ok but is the delivery free?');
  check('a sentence with "ok" in it does not place the order', (await orders()) === 0 && r.count === 1, r.out);
  check('… and the open order is shown again', /still waiting/.test(r.out) && /\*\*YES\*\*/.test(r.out), r.out);
  process.env.WHATSAPP_AI_READ_MS = '60000';
  r = await say(M, 'yes');
  check('a "yes" that crossed with the question places nothing', (await orders()) === 0 && /crossed/.test(r.out), r.out);
  process.env.WHATSAPP_AI_READ_MS = '1';
  const yes = messageEvent(M, 'Yes');
  await Promise.all([post(yes), post(yes)]);
  await idle(M);
  check('"Yes" places exactly one order', (await orders()) === 1 && /order is placed/i.test(replies(M).at(-1)), replies(M).at(-1));
  await say(M, 'yes');
  await say(M, 'confirm');
  check('more yes do not order again', (await orders()) === 1, replies(M).at(-1));
  check('the address never goes to the AI history', !(await SupportMessage.find({ session: (await session(M))._id, role: 'ai' }).lean()).some((m) => 'out' in m));

  await say(M, `lawn outfits under Rs ${BUDGET}`);
  r = await say(M, 'add 2 to cart');
  check('"add 2 to cart" takes the second product of the list', (await Cart.findOne({ customer: ua._id }).lean())?.items.length >= 1 || /size/i.test(r.out), r.out);
  if (/1\. S/.test(r.out)) r = await say(M, 'M');
  check('the cart is the customer\'s real cart', (await Cart.findOne({ customer: ua._id }).lean())?.items.length === 1 && /shop\.pt\.test\/checkout/.test(r.out), r.out);
  r = await say(M, 'remove item 1');
  check('"remove item 1" works as the hint says', (await Cart.findOne({ customer: ua._id }).lean())?.items.length === 0, r.out);

  const placed = await Order.findOne({ customer: ua._id, orderNumber: { $ne: 'STL-991231-PTAA1' } });
  r = await say(M, `cancel order ${placed.orderNumber}`);
  check('cancelling an order asks first', /Reply \*\*YES\*\* to cancel/.test(r.out) && (await Order.findById(placed._id)).orderStatus !== 'Cancelled', r.out);
  r = await say(M, 'no');
  check('NO keeps it', (await Order.findById(placed._id)).orderStatus !== 'Cancelled', r.out);
  await say(M, `cancel order ${placed.orderNumber}`);
  r = await say(M, 'haan ji');
  check('"haan ji" cancels it', (await Order.findById(placed._id)).orderStatus === 'Cancelled', r.out);
  r = await say(M, 'show my previous purchases');
  check('purchase history with numbers', /1\. PT Lawn/.test(r.out) && /PTAA1/.test(r.out), r.out);
  r = await say(M, '1');
  check('a number starts the reorder, nothing is added yet', !(await Cart.findOne({ customer: ua._id }).lean())?.items.length && /\*\*YES\*\*/.test(r.out), r.out);
  r = await say(M, 'yes');
  check('YES adds it', (await Cart.findOne({ customer: ua._id }).lean())?.items.length === 1, r.out);
  await say(M, `order the ${P2.name}`);
  await say(M, 'agent');
  const after = await session(M);
  check('handover drops an unfinished order', after.state === 'handover_requested' && after.checkout.status === 'cancelled');
  await post(agent(M)); await post(statusEvent(M, 'resolved'));
  r = await say(M, 'disconnect');
  check('"disconnect" removes the account from the chat', /no longer connected/.test(r.out) && !(await session(M)).user, r.out);
  r = await say(M, 'show my cart');
  check('… and the cart is no longer reachable', !/PT Lawn/.test(r.out) && /\/whatsapp/.test(r.out), r.out);

  // ================= safety of what is sent =================
  console.log('\n--- Outgoing text');
  check('text can never become a WAHA command', [' wa/logout', 'WA/ stop', '​wa/x', '\n wa /y'].every((x) => !/^\s*wa\s*\//i.test(text.safeToSend(x)) && text.safeToSend(x).startsWith('Stitchly: ')) && text.safeToSend('wallet') === 'wallet');
  check('long answers are cut', text.safeToSend('x'.repeat(9000)).length === 3500);
  const { readFileSync } = await import('node:fs');
  const sources = ['supportLanguage', 'supportCheckoutService', 'supportCartService', 'supportReorderService', 'supportOrderActionService', 'supportService']
    .flatMap((f) => readFileSync(`${SERVER}services/${f}.js`, 'utf8').match(/(?<=`|')[^`\n]*(?:\b[Tt]ap (?:"|one)|dabayein)[^`\n]*/g) || []);
  const bad = sources.map((x) => text.forWhatsApp(x.replace(/\\'/g, "'"))).filter((x) => /\btap\b|dabayein/i.test(x));
  check(`every button text of the website has WhatsApp wording (${sources.length} texts)`, sources.length > 20 && !bad.length, bad.join(' | '));
  const sent = [...cw.convs.values()].flatMap((c) => c.messages.filter((m) => m.sender?.type === 'agent_bot').map((m) => m.content)).join('\n');
  check('no secrets or internal instructions in anything sent', ![SECRET, BOT, INBOX].some((x) => sent.includes(x)) && !/system prompt|GEMINI|tokenHash/i.test(sent));
  check('logs hold no messages, numbers, addresses or secrets', !/PT |92300|@pt\.test|House 12|lawn|LINK-/i.test(logs.join('\n')) && ![SECRET, BOT, INBOX].some((x) => logs.join().includes(x)), logs.join('\n').slice(0, 500));
  check('the real catalogue, orders and customers are unchanged', (await (async () => { await cleanup(); return fingerprint(); })()) === before);
} catch (err) {
  fail += 1;
  console.log('FAIL  unexpected error', err);
} finally {
  await sleep(500); // background order verification of the test order
  await cleanup();
  await mongoose.disconnect();
  server.close(); stub.close();
}
if (process.env.PT_SHOW) for (const [id, c] of cw.convs) console.log(`\n===== ${id}\n` + c.messages.map((m) => `${m.sender?.type === 'agent_bot' ? (m.private ? 'NOTE' : 'AI') : 'IN'}> ${m.content}`).join('\n'));
console.log(`\nPhase T: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
