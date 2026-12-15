// Phase N — human support moved into Contact Us: the contact form API (POST /api/support/contact) and the
// storefront's single floating chat. A second API (port 5078) talks to a STAND-IN CHATWOOT in this process:
// no real conversation, contact or e-mail is created. The database gets one test customer and one test chat session,
// both removed by exact id at the end.
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const PORT = 5078, STUB_PORT = 5079;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 400) : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The visitor tokens look like Chatwoot's (three parts); HISTORY belongs to a visitor who already has a conversation
const NEW = 'new.visitor.token', HISTORY = 'old.visitor.token', STALE = 'stale.visitor.token';
const cw = { calls: [], down: false, botDown: false, next: 500, slow: 0, seenAt: 0, messages: [] };
const stub = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const path = req.url.split('?')[0];
    const auth = req.headers['x-auth-token'];
    cw.calls.push({ method: req.method, path, body: body ? JSON.parse(body) : null, auth, bot: req.headers.api_access_token });
    const send = async (s, d) => { if (cw.slow) await sleep(cw.slow); res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (cw.down || (cw.botDown && path.startsWith('/api/v1/accounts'))) return send(503, {});
    if (path.endsWith('/widget/config')) return send(200, { website_channel_config: { auth_token: NEW } });
    if (path.endsWith('/widget/conversations')) return send(200, { id: (cw.next += 1) });
    if (path.endsWith('/widget/messages') && auth === STALE) return send(404, { error: 'Resource could not be found' });
    if (path.endsWith('/widget/messages') && req.method === 'GET') return send(200, { payload: auth === HISTORY ? cw.messages : [], meta: { contact_last_seen_at: cw.seenAt } });
    if (path.endsWith('/widget/messages')) return send(200, { id: 9, conversation_id: 77 });
    return send(200, { id: 1 });
  });
});
await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));

const start = async (port, env) => {
  const child = spawn(process.execPath, ['server.js'], { cwd: SERVER, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(port), GEMINI_API_KEY: '', N8N_WEBHOOK_BASE_URL: '', ...env } });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    if (await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)) return { child, log: () => log };
    await sleep(150);
  }
  child.kill();
  throw new Error(`test API did not start:\n${log}`);
};
const stop = ({ child }) => { const done = new Promise((r) => child.once('exit', r)); child.kill(); return done; };
const send = async (json, port = PORT, headers = {}) => { const r = await fetch(`http://127.0.0.1:${port}/api/support/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(json) }); const text = await r.text(); return { status: r.status, text, data: JSON.parse(text) }; };
const get = async (path, headers = {}, port = PORT) => { const r = await fetch(`http://127.0.0.1:${port}/api/support${path}`, { headers }); return { status: r.status, data: await r.json().catch(() => null) }; };
const HMAC = 'secret-hmac-token';
const CW_ENV = { CHATWOOT_HMAC_TOKEN: HMAC, CHATWOOT_BASE_URL: `http://127.0.0.1:${STUB_PORT}`, CHATWOOT_WEBSITE_TOKEN: 'site', CHATWOOT_BOT_TOKEN: 'secret-bot-token', CHATWOOT_WEBHOOK_SECRET: 'secret-hook', CHATWOOT_CHAT_INBOX_ID: '3', CHATWOOT_CHAT_INBOX_IDENTIFIER: 'pn-chat-inbox', CHATWOOT_TEAM_ID: '1', CHATWOOT_ASSIGNEE_ID: '1' };
const good = { name: ' Form  Test ', email: 'Form@Example.invalid', orderNumber: 'stl-261128-7k3qd', subject: 'Late delivery', message: 'First line here\r\nSecond line' };

let api, off, customer, session;
let n = 0;
const fresh = () => ({ ...good, message: `Another question, number ${(n += 1)}` }); // an identical form is only delivered once
try {
  api = await start(PORT, { ...CW_ENV, SUPPORT_CONTACT_RATE_LIMIT: '12' });

  // ---------- validation: nothing reaches Chatwoot ----------
  const empty = await send({});
  check('empty form: 400 with an error for each required field', empty.status === 400 && ['name', 'email', 'subject', 'message'].every((f) => empty.data.errors?.[f]) && !empty.data.errors.orderNumber, empty.text);
  for (const [name, change, field] of [
    ['bad e-mail', { email: 'nope' }, 'email'], ['too long message', { message: 'x'.repeat(2001) }, 'message'],
    ['bad order number', { orderNumber: '<b>1</b>' }, 'orderNumber'], ['non-text values', { subject: { $ne: 1 } }, 'subject'],
  ]) { const r = await send({ ...good, ...change }); check(`${name} is refused`, r.status === 400 && Boolean(r.data.errors?.[field]), r.text); }
  const bot = await send({ ...good, faxNumber: '123' });
  check('a filled-in hidden field (bot) is refused', bot.status === 400, bot.text);
  check('refused forms are never sent to Chatwoot', cw.calls.length === 0);

  // ---------- a good form ----------
  const ok = await send(good);
  await sleep(500);
  const conv = cw.calls.find((c) => c.path.endsWith('/widget/conversations'));
  check('good form: 201', ok.status === 201 && ok.data.success, ok.text);
  check('conversation opened with the customer\'s name and e-mail', conv?.body.contact.name === 'Form Test' && conv.body.contact.email === 'form@example.invalid' && conv.auth === NEW, JSON.stringify(conv));
  check('the message carries subject, order number and line breaks', conv?.body.message.content === 'Subject: Late delivery\nOrder number: STL-261128-7K3QD\n\nFirst line here\nSecond line', conv?.body.message.content);
  check('the automatic greeting counts as read, so no e-mail goes out before an agent replies', cw.calls.some((c) => c.path.endsWith('/update_last_seen') && c.auth === NEW));
  check('marked as a contact form message', conv?.body.custom_attributes.source === 'stitchly_contact_form' && conv.body.custom_attributes.order_number === 'STL-261128-7K3QD');
  const note = cw.calls.find((c) => c.path.endsWith('/messages'));
  check('private note warns that a guest is not verified', note?.body.private === true && note.body.content.includes('not verified') && note.body.content.includes('STL-261128-7K3QD') && note.bot === 'secret-bot-token');
  check('assigned to the support team and agent', cw.calls.filter((c) => c.path.endsWith('/assignments')).map((c) => Object.keys(c.body)[0]).join() === 'team_id,assignee_id');
  check('only the visitor\'s own chat token is returned', ok.data.chatToken === NEW && !/secret|50\d/.test(ok.text), ok.text);
  const before = cw.calls.length;
  const noOrder = await send({ ...fresh(), orderNumber: '' });
  check('order number is optional', noOrder.status === 201 && !cw.calls.slice(before).find((c) => c.path.endsWith('/widget/conversations')).body.message.content.includes('Order number'));

  // ---------- sent twice ----------
  const count = () => cw.calls.filter((c) => c.path.endsWith('/widget/conversations')).length;
  const c0 = count(), twice = fresh();
  cw.slow = 150;
  const both = await Promise.all([send(twice), send(twice)]);
  cw.slow = 0;
  const later = await send(twice);
  check('the same form sent twice (double click, retry) is delivered once', [...both, later].every((r) => r.status === 201 && r.data.chatToken === NEW) && count() === c0 + 1, `${count() - c0} conversations`);

  // ---------- a visitor who already has a conversation ----------
  cw.messages = [{ id: 1, message_type: 0, created_at: 100 }];
  await sleep(400); // the previous form's note and assignment
  let from = cw.calls.length;
  const joined = await send(fresh(), PORT, { 'X-Chat-Token': HISTORY });
  await sleep(400);
  let after = cw.calls.slice(from);
  check('the form joins the visitor\'s existing conversation', joined.status === 201 && !joined.data.chatToken && !after.some((c) => c.path.endsWith('/widget/conversations')) && after.some((c) => c.method === 'POST' && c.path.endsWith('/widget/messages') && c.auth === HISTORY && c.body.message.content.startsWith('Subject: ')), JSON.stringify(after));
  check('its contact gets the name and e-mail, so the reply can be e-mailed', after.some((c) => c.method === 'PATCH' && c.path.endsWith('/widget/contact') && c.body.email === 'form@example.invalid'));
  check('an existing assignment is left alone', !after.some((c) => c.path.endsWith('/assignments')) && after.some((c) => c.path.endsWith('/conversations/77/messages') && c.body.private));
  from = cw.calls.length;
  const stale = await send(fresh(), PORT, { 'X-Chat-Token': STALE });
  check('an outdated chat token: a new conversation is started', stale.status === 201 && stale.data.chatToken === NEW && cw.calls.slice(from).some((c) => c.path.endsWith('/widget/conversations')), stale.text);

  // ---------- unread replies ----------
  const user = { type: 'user' };
  cw.messages = [{ message_type: 0, created_at: 100 }, { message_type: 3, created_at: 101 }, { message_type: 1, created_at: 110, sender: user }, { message_type: 1, created_at: 120, sender: user }, { message_type: 1, created_at: 121 }];
  cw.seenAt = 110;
  const inbox = await get('/inbox', { 'X-Chat-Token': HISTORY });
  check('unread = replies by a person after the visitor last looked', inbox.data?.conversation === true && inbox.data.unread === 1, JSON.stringify(inbox));
  cw.seenAt = 120;
  check('nothing unread once read', (await get('/inbox', { 'X-Chat-Token': HISTORY })).data.unread === 0);
  from = cw.calls.length;
  const noToken = await get('/inbox'), junk = await get('/inbox', { 'X-Chat-Token': 'x y<script>' });
  check('no or malformed token: nothing is asked or revealed', [noToken, junk].every((r) => r.status === 200 && !r.data.conversation && r.data.unread === 0) && cw.calls.length === from);
  check('unknown token: no conversation', (await get('/inbox', { 'X-Chat-Token': STALE })).data.conversation === false);
  cw.down = true;
  check('Chatwoot unreachable: 503 for the unread check', (await get('/inbox', { 'X-Chat-Token': HISTORY })).status === 503);
  cw.down = false;

  // ---------- customer identity ----------
  await mongoose.connect(process.env.MONGO_URI);
  const User = (await import(new URL('../../models/User.js', import.meta.url))).default;
  const SupportSession = (await import(new URL('../../models/SupportSession.js', import.meta.url))).default;
  const SupportMessage = (await import(new URL('../../models/SupportMessage.js', import.meta.url))).default;
  customer = await User.create({ name: 'PN Customer', email: `customer-${Date.now()}@pn.test`, password: crypto.randomBytes(12).toString('hex') + 'a1', role: 'customer' });
  const auth = { Authorization: `Bearer ${jwt.sign({ id: customer._id }, process.env.JWT_SECRET, { expiresIn: '5m' })}` };
  const ident = (await get('/chat-identity', auth)).data?.identity;
  check('logged-in customer gets their own signed identity', ident?.identifier === `stitchly-${customer._id}` && ident.email === customer.email && ident.hash === crypto.createHmac('sha256', HMAC).update(ident.identifier).digest('hex'));
  check('guests get no identity (401)', (await get('/chat-identity')).status === 401);

  // ---------- AI panel: a reply read there is not e-mailed as well ----------
  const token = crypto.randomBytes(32).toString('base64url');
  session = await SupportSession.create({ tokenHash: crypto.createHash('sha256').update(token).digest('hex'), state: 'human_active', expiresAt: new Date(Date.now() + 3600e3), nextSeq: 2, chatwoot: { sourceId: 'pn-source', conversationId: 77, setupDone: true } });
  await SupportMessage.create({ session: session._id, seq: 1, role: 'agent', text: 'Hello from the team', agentName: 'Agent', expiresAt: new Date(Date.now() + 3600e3) });
  const seenCalls = () => cw.calls.filter((c) => c.path.startsWith('/public/') && c.path.endsWith('/update_last_seen'));
  const poll = async (q) => { const r = await get(`/session${q}`, { 'X-Support-Session': token }); await sleep(300); return r; };
  const closed = await poll('');
  check('panel closed: the reply is not marked as read', closed.data?.messages?.length === 1 && seenCalls().length === 0, JSON.stringify(closed.data));
  await poll('?seen=1'); await poll('?seen=1');
  check('panel open: marked as read in Chatwoot, once per reply', seenCalls().length === 1 && seenCalls()[0].path.includes('/inboxes/pn-chat-inbox/contacts/pn-source/'), String(seenCalls().length));

  // ---------- honest failures ----------
  cw.down = true;
  const retry = fresh();
  const down = await send(retry);
  check('Chatwoot unreachable: 503, never a false "sent"', down.status === 503 && down.data.success === false, down.text);
  cw.down = false;
  const again = await send(retry);
  check('trying again after a failure really sends it', again.status === 201, again.text);
  cw.botDown = true;
  check('message delivered but note failed: still reported as sent', (await send(fresh())).status === 201);
  cw.botDown = false;
  let last; for (let i = 0; i < 12; i++) last = await send(fresh());
  check('rate limited per visitor (429)', last.status === 429, last.text);
  await sleep(300);
  check('no message text, e-mail or token in the server log', !/First line|form@example|secret-/i.test(api.log()), api.log());

  off = await start(5080, { CHATWOOT_BASE_URL: '', CHATWOOT_BOT_TOKEN: '', CHATWOOT_WEBHOOK_SECRET: '', CHATWOOT_WEBSITE_TOKEN: '' });
  check('Chatwoot not configured: 503, never a false "sent"', (await send(good, 5080)).status === 503);
} catch (err) {
  fail++;
  console.log('ERROR', err);
} finally {
  if (mongoose.connection.readyState === 1) {
    if (session) { await mongoose.connection.collection('supportmessages').deleteMany({ session: session._id }); await mongoose.connection.collection('supportsessions').deleteOne({ _id: session._id }); }
    if (customer) await mongoose.connection.collection('users').deleteOne({ _id: customer._id });
    await mongoose.disconnect();
  }
  for (const a of [api, off]) if (a) await stop(a);
  stub.closeAllConnections();
  stub.close();
}

// ---------- storefront: one floating chat, human support only on Contact Us ----------
const SRC = SERVER + '../client/src/';
const files = fs.readdirSync(SRC, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => /\.(jsx?|css)$/.test(f));
const read = (f) => fs.readFileSync(SRC + f, 'utf8');
const using = (text) => files.filter((f) => read(f).includes(text));
check('the Chatwoot SDK is loaded in exactly one place', using('packs/js/sdk.js').join() === 'services/supportChat.js', using('packs/js/sdk.js'));
check('only the Contact Us page opens it', using('openSupportChat').sort().join() === 'pages/Contact.jsx,services/supportChat.js', using('openSupportChat'));
check('its floating launcher is switched off', read('services/supportChat.js').includes('hideMessageBubble: true') && read('services/supportChat.js').includes('showUnreadMessagesDialog: false') && !files.some((f) => read(f).includes('toggleBubbleVisibility')));
const layout = read('layouts/MainLayout.jsx');
check('the AI assistant is still on every storefront page, without a Chatwoot launcher', layout.includes('<BoutiqueAssistant />') && !/chatwoot/i.test(layout));
check('Contact Us is in the router, the menu and the footer', read('router.jsx').includes("page('/contact', Contact)") && read('components/Navbar.jsx').includes("to: '/contact'") && read('components/Footer.jsx').includes('to="/contact"'));
check('logging out ends the support chat in this browser', read('context/AuthContext.jsx').includes('resetSupportChat()'));
check('no agent or bot credential in the storefront code', !files.some((f) => /BOT_TOKEN|HMAC_TOKEN|api_access_token|WEBHOOK_SECRET/.test(read(f))));

console.log(`\nPhase N contact support: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
