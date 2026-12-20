import mongoose from 'mongoose';
import SupportSession from '../models/SupportSession.js';
import SupportMessage from '../models/SupportMessage.js';
import ApiError from '../utils/ApiError.js';
import { HUMAN_STATES, SUPPORT_LIMITS, isWhatsAppAiOn, supportSettings } from '../config/support.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';
import { chatLimiter } from '../controllers/assistantController.js';
import { addMessage, aiReply, claimDelivery, clean, endUnfinished, expiry } from './supportService.js';
import { handoverNote } from './supportSyncService.js';
import { productTurn } from './whatsappProductService.js';
import { hasActiveCheckout, interruptedOrder, productCard } from './supportCheckoutService.js';
import { hasOpenCartAction } from './supportCartService.js';
import { hasOpenOrderAction } from './supportOrderActionService.js';
import { hasOpenReorderAction } from './supportReorderService.js';
import { findVisibleProduct } from './catalogService.js';
import { wantsHuman } from './supportOrderService.js';
import { detectLanguage, normalize, replyLanguage } from './supportLanguage.js';
import { TEXT, renderProduct, renderReply, safeToSend } from './whatsappText.js';
import { connectWithCode, connectedCustomer, disconnect, findCode } from './whatsappAccountService.js';
import * as chatwoot from './chatwootService.js';

/*
 * The website's AI assistant on WhatsApp. Nothing is understood, sold or looked up here: every question goes through
 * the same engine as the website chat (supportService.aiReply) and only its answer is written as a WhatsApp text.
 *
 *   customer ─► WAHA ─► Chatwoot inbox "Stitchly WhatsApp" ─► signed webhook ─► applyWhatsAppWebhook
 *   customer ◄─ WAHA ◄─ callback gateway ◄─ the same Chatwoot conversation ◄─ the reply, posted by "Stitchly AI"
 *
 * Stitchly never talks to WAHA. Chatwoot holds one copy of every message, so there is nothing to synchronise.
 *
 * - Only a customer's own message is answered: the assistant's, an agent's, private and status messages never are.
 * - A person takes over by replying in Chatwoot or from the phone itself, or when the customer asks for one. The
 *   assistant is then silent until the conversation is resolved in Chatwoot. This is checked again right before a
 *   reply is sent.
 * - A message is answered at most once (unique Chatwoot id, one claim per message, one worker per chat), also after
 *   a restart. Messages that waited too long are left to the team.
 * - A WhatsApp number proves nothing about a Stitchly account. The website cart, saved details and website orders
 *   need a code that a logged-in customer gets on the website (whatsappAccountService.js).
 * - Anyone can order here: product, details, summary, an explicit YES, then the same order placement as the website.
 * - Questions about a piece shown before ("the second one", "in black?") are answered from MongoDB, without the AI
 *   (whatsappProductService.js). What they refer to is read from the stored messages, so a restart changes nothing.
 * - Numbers, addresses, names and message texts are never logged.
 */
const log = (msg) => console.log(`[whatsapp] ${msg}`);
const settings = () => supportSettings().whatsapp;
const MINUTE = 60 * 1000;
const INTEGRATION_CONTACT = 'whatsapp.integration'; // WAHA's own control conversation: everything written there is a command

export const isWhatsAppEvent = (payload) => {
  const { whatsappInboxId } = supportSettings().chatwoot;
  const inbox = Number(payload?.event === 'message_created' ? payload?.inbox?.id : payload?.inbox_id ?? payload?.inbox?.id);
  return whatsappInboxId > 0 && inbox === whatsappInboxId;
};

// ---------- limits ----------

const slow = (m) => `Please try again in ${minutesText(m)}.`;
const chatMessages = createRateLimiter(() => ({ limit: settings().messageLimit, windowMs: 10 * MINUTE }), slow);
const chatDay = createRateLimiter(() => ({ limit: settings().dailyLimit, windowMs: 24 * 60 * MINUTE }), slow);
const allChats = createRateLimiter(() => ({ limit: settings().hourlyLimit, windowMs: 60 * MINUTE }), slow);
const within = (limiter, key) => {
  try { limiter.hit(key); return true; } catch { return false; }
};
export const resetWhatsAppLimitsForTests = () => [chatMessages, chatDay, allChats].forEach((l) => l.reset());

// ---------- what WAHA wrote into Chatwoot ----------

// (the asterisks are part of WAHA's own lines, so a customer's sentence that starts the same way is not mistaken for one)
// Status lines that need no answer: calls, reactions, deleted messages, groups
const SILENT = /^(?:📞(?:🔔|✅|❌) \*|\*+Reacted\*+\s|\*+Reaction removed\*|❌ \*+This message was deleted|👥 \*)/u;
// Messages that are more than text
const NOT_TEXT = /^(?:👤 \*+Shared Contact|📍(?:📡)? \*+Shar|📊 \*+Poll|📅 \*+Event|💳 \*+PIX|📣 \*+Reply to WhatsApp Status|📷 \*+Album Message|⚠️ \*+This message type)/u;
const NO_MEDIA = /🖼️⚠️ \*/u;
const EDITED = /✏️ \*+Edited in WhatsApp\*+$/u;
const OLD = /\n`(?:📥)?🗓️ [^`]*`\s*$/u; // WAHA adds the time to messages that arrive late
const FROM_AD = /^📢 \*+FACEBOOK AD\*+[\s\S]*?💬 \*+CUSTOMER MESSAGE:\*+\s*/u;
const FROM_PHONE = /Sent from WhatsApp/;

/** What kind of customer message this is: { kind: text|unreadable|edited|ignore, text } */
export const readIncoming = (content, attachments = []) => {
  const raw = clean(typeof content === 'string' ? content : '');
  if (OLD.test(raw)) return { kind: 'ignore', why: 'old message' };
  if (SILENT.test(raw)) return { kind: 'ignore', why: 'status message' };
  if (attachments.length || NOT_TEXT.test(raw) || NO_MEDIA.test(raw)) return { kind: 'unreadable', text: '[not a text message]' };
  if (EDITED.test(raw)) return { kind: 'edited', text: '[edited an earlier message]' };
  const question = clean(raw.replace(FROM_AD, '').replace(/\*\*/g, ''));
  if (!question) return { kind: 'ignore', why: 'empty' };
  return { kind: 'text', text: question.slice(0, SUPPORT_LIMITS.text) };
};

// ---------- sessions ----------

const load = (id) => SupportSession.findById(id).select('+chatwoot.sourceId');

const eventContact = (payload) => {
  const conversation = payload.event === 'message_created' ? payload.conversation || {} : payload;
  const sender = conversation.meta?.sender || {};
  const attributes = sender.custom_attributes || {};
  const ids = [attributes.waha_whatsapp_chat_id, attributes.waha_whatsapp_jid, attributes.waha_whatsapp_lid].filter((v) => typeof v === 'string' && v);
  return {
    sourceId: String(conversation.contact_inbox?.source_id || ''),
    // groups, channels and broadcasts are never answered, nor is the control conversation or a blocked contact
    allowed: sender.identifier !== INTEGRATION_CONTACT && sender.blocked !== true && ids.every((id) => /^[\d:.]+@(?:c\.us|s\.whatsapp\.net|lid)$/.test(id)),
  };
};

const sessionFor = async (conversationId, contact, { create }) => {
  const tokenHash = `whatsapp:${conversationId}`;
  let session = await SupportSession.findOne({ tokenHash }).select('+chatwoot.sourceId');
  if (!session && create) {
    try {
      session = await SupportSession.create({ tokenHash, channel: 'whatsapp', chatwoot: { conversationId, sourceId: contact.sourceId }, whatsapp: { ...create }, expiresAt: expiry() });
    } catch (err) {
      if (err?.code !== 11000) throw err;
      session = await SupportSession.findOne({ tokenHash }).select('+chatwoot.sourceId');
    }
  }
  // The conversation belongs to another contact now (merged in Chatwoot): an account is never carried over
  if (session && contact.sourceId && session.chatwoot.sourceId !== contact.sourceId) {
    await disconnect(session);
    await SupportSession.updateOne({ _id: session._id }, { $set: { 'chatwoot.sourceId': contact.sourceId } });
    session = await load(session._id);
  }
  return session;
};

const keepAlive = () => ({ lastActivityAt: new Date(), expiresAt: expiry() });

/** A person answers from now on. Whatever the assistant was preparing is dropped. */
const personTookOver = async (session, { agentId = null, agentName = '' }) => {
  const changed = await SupportSession.findOneAndUpdate({ _id: session._id, state: { $ne: 'human_active' } }, {
    $set: {
      state: 'human_active', agentName, ...keepAlive(), 'whatsapp.checked': true, 'whatsapp.reply': null,
      'handover.messageSent': true, 'handover.pending': true, 'chatwoot.setupDone': false, 'chatwoot.release': false, 'chatwoot.joinedBy': agentId,
    },
  }, { returnDocument: 'before' });
  if (!changed) return false;
  if (changed.state !== 'handover_requested') await endUnfinished(session);
  await SupportMessage.updateMany({ session: session._id, answer: 'pending' }, { $set: { answer: 'done' } });
  return true;
};

// ---------- webhooks ----------

const OFF = 'ignored (WhatsApp assistant is off)';
/** One verified webhook event of the WhatsApp inbox. Answers at once; the reply is prepared in the background. */
export const applyWhatsAppWebhook = async (payload, deliveryId) => {
  // Switched off: nothing is answered, but it is still noted who talks to a known customer, so the assistant does not
  // answer over an agent when it is switched on again
  const on = isWhatsAppAiOn();
  const { accountId } = supportSettings().chatwoot;
  if (Number(payload?.account?.id ?? accountId) !== accountId) return 'ignored (other account)';
  const isMessage = payload?.event === 'message_created';
  const conversationId = Number(isMessage ? payload.conversation?.id : payload?.id);
  if (!Number.isInteger(conversationId) || conversationId <= 0) return 'ignored (no conversation)';
  const contact = eventContact(payload);
  if (!contact.allowed) return 'ignored (not a customer chat)';
  if (!(await claimDelivery(deliveryId))) return 'duplicate delivery';

  if (payload.event === 'conversation_status_changed') {
    if (payload.status !== 'resolved') return 'status noted'; // a customer's message also opens a conversation
    const session = await sessionFor(conversationId, contact, { create: on && { checked: true } });
    if (!session) return OFF;
    const changed = await SupportSession.updateOne({ _id: session._id, state: { $in: HUMAN_STATES } }, { $set: { state: 'resolved', resolvedAt: new Date(), agentName: '', 'handover.pending': false } });
    return changed.modifiedCount ? 'resolved' : 'status noted';
  }
  if (!isMessage) return 'ignored (event)';

  const id = Number(payload.id);
  const content = typeof payload.content === 'string' ? payload.content : '';
  const byPhone = payload.private === true && payload.content_attributes?.external_echo === true && FROM_PHONE.test(content.slice(0, 60));
  const byAgent = payload.private !== true && payload.message_type === 'outgoing' && payload.sender?.type === 'user';

  if (byPhone || byAgent) {
    const session = await sessionFor(conversationId, contact, { create: on && { checked: true } });
    if (!session) return OFF;
    const agentName = byPhone ? '' : clean(payload.sender?.available_name || payload.sender?.name || '').slice(0, 40);
    const first = await personTookOver(session, { agentId: byPhone ? null : Number(payload.sender?.id) || null, agentName });
    try {
      await addMessage(session, { role: 'agent', text: clean(content).slice(0, 5000), agentName, chatwootMessageId: id });
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
    if (first) work(session._id);
    return 'a person is answering';
  }
  if (payload.message_type !== 'incoming' || payload.private === true || payload.sender?.type === 'user') return 'ignored (not a customer message)';
  if (!on) return OFF;

  const incoming = readIncoming(content, Array.isArray(payload.attachments) ? payload.attachments : []);
  if (incoming.kind === 'ignore') return `ignored (${incoming.why})`;
  const createdAt = typeof payload.created_at === 'number' ? payload.created_at * 1000 : Date.parse(payload.created_at);
  if (Number.isFinite(createdAt) && Date.now() - createdAt > settings().maxAgeMs) return 'ignored (old message)';

  const session = await sessionFor(conversationId, contact, { create: {} });
  if (await SupportMessage.exists({ chatwootMessageId: id })) return 'duplicate message';
  const withPerson = HUMAN_STATES.includes(session.state);
  try {
    await addMessage(session, {
      role: 'customer', text: incoming.text, chatwootMessageId: id,
      ...(incoming.kind === 'text' ? {} : { notice: incoming.kind }),
      ...(withPerson ? {} : { answer: 'pending' }),
    });
  } catch (err) {
    if (err?.code === 11000) return 'duplicate message';
    throw err;
  }
  await SupportSession.updateOne({ _id: session._id }, { $set: keepAlive() });
  if (withPerson) return 'left to the team';
  work(session._id);
  return 'accepted';
};

// ---------- understanding what a short answer refers to ----------

const YES_WORDS = new Set('yes yeah yep yup y ok okay okey sure confirm confirmed haan han haa ji jee theek thik hai he please pls plz kar krdo kardo kr do dein order it my the place add g'.split(' '));
// ("cancel" is left to the ordering steps: it can mean "cancel the order" or "stop")
const NO_WORDS = new Set('no nope nah n nahi nhi nahin nai nae rehne rehny do dein it please ji thanks thank you shukriya not now abhi'.split(' '));
const YES_START = /\b(?:yes|yeah|yep|yup|y|ok|okay|okey|sure|confirm|confirmed|haan|han|haa|ji|jee|theek|thik)\b|^\s*(?:place (?:the |my )?order|(?:order )?(?:kar do|krdo|kardo))\b/i;
const NO_START = /\b(?:no|nope|nah|nahi|nhi|nahin|nai|nae|rehne|rehny)\b|^\s*n\s*$/i;
const tokens = (text) => text.toLowerCase().replace(/ہاں|جی/g, ' yes ').replace(/نہیں/g, ' no ').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
/** "yes", "haan ji", "ok confirm": nothing but a yes. A longer sentence is never taken as one. */
export const isPlainYes = (text) => { const w = tokens(text); return w.length > 0 && w.length <= 5 && w.every((x) => YES_WORDS.has(x)) && YES_START.test(w.join(' ')); };
// An order needs a clear yes: "ok", "theek hai" or "sure" may just mean "I have read it"
const CLEAR_YES = /\b(?:yes|yeah|yep|yup|y|haan|han|haa|ji|jee|confirm|confirmed|order)\b/i;
const ORDER_YES = new Set([...YES_WORDS, ...'now this to want i'.split(' ')]);
export const isOrderYes = (text) => { const w = tokens(text); return w.length > 0 && w.length <= 8 && w.every((x) => ORDER_YES.has(x)) && CLEAR_YES.test(w.join(' ')) && YES_START.test(w.join(' ')); };
export const isPlainNo = (text) => { const w = tokens(text); return w.length > 0 && w.length <= 5 && w.every((x) => NO_WORDS.has(x)) && NO_START.test(w.join(' ')); };
const WANTS_PERSON = /^\W*(?:agent|human|person|team|representative|support|insaan|banda)\W*$|\b(?:insaan|insan|bande?|agent|team|staff|owner|malik|kisi)\b.{0,20}\b(?:se|sy)\b.{0,10}\b(?:baat|bat)\b|\b(?:agent|insaan)\s+(?:chahiye|chahye|please|plz)\b/i;
const DISCONNECT = /^\W*(?:disconnect|log ?out|sign ?out)\W*$/i;

/** The action a short answer stands for, given what the last answer offered. Returns { action }, { bad } or {}. */
export const shortAnswer = (text, reply) => {
  if (!reply) return {};
  if (reply.yes?.type === 'confirm') {
    if (isOrderYes(text)) return { action: reply.yes };
    if (isPlainYes(text)) return { unclear: true };
  } else if (reply.yes?.type === 'save_address' && /\b(?:order|confirm\w*|place)\b/i.test(text)) { // about the order, not about saving
    return {};
  } else if (reply.yes && isPlainYes(text)) return { action: reply.yes };
  if (reply.no && isPlainNo(text)) return { action: reply.no };
  const options = reply.options || [];
  if (!options.length) return {};
  const typed = text.trim().toLowerCase();
  const exact = options.find((o) => o.label.toLowerCase() === typed);
  if (exact) return { action: exact };
  const number = /^\s*(?:no\.?|number|#|option)?\s*(\d{1,2})\s*[.)]?\s*(?:wala|wali|number)?\s*$/i.exec(text);
  if (number) return options[Number(number[1]) - 1] ? { action: options[Number(number[1]) - 1] } : { bad: options.length };
  // "add 2 to cart", "1 order krdo": the number of a product in the list
  if (options[0].type === 'product') {
    const norm = detectLanguage(text) === 'en' ? text : normalize(text);
    const digits = norm.match(/\d+/g) || [];
    const picked = digits.length === 1 && norm.length <= 60 && !/\d\s*(?:pieces?|pcs|suits?|dresses?|items?|thousand|k\b|of\b)|\b(?:size|qty|quantity|rs|under|below|budget)\W*\d/i.test(norm) ? options[Number(digits[0]) - 1] : null;
    if (picked && /\b(?:cart|bag|add)\b/i.test(norm)) return { action: { ...picked, type: 'cart_add_product' } };
    if (picked && /\b(?:order|buy|purchase)\b/i.test(norm)) return { action: { ...picked, type: 'order_product' } };
  }
  return {};
};

// ---------- answering ----------

const saveAnswer = async (session, msg, { text, out, options = [], yes = null, no = null, productIds, must, personal, role = 'ai' }) => {
  await addMessage(session, {
    role, text, out: safeToSend(out ?? text), replyTo: msg.chatwootMessageId,
    ...(productIds?.length ? { productIds } : {}),
    ...(personal ? { personal } : {}),
    forward: { status: 'pending', attempts: 0, ...(must ? { must: true } : {}) },
  });
  if (role === 'ai') await SupportSession.updateOne({ _id: session._id }, { $set: { 'whatsapp.reply': options.length || yes || no ? { options, yes, no } : null } });
};

/** The customer asked for a person: the assistant stops here, the team is told (retried until it worked). */
const callPerson = async (session, msg, lang) => {
  const moved = await SupportSession.findOneAndUpdate({ _id: session._id, state: 'ai_active' }, {
    $set: {
      state: 'handover_requested', 'handover.requestedAt': new Date(), 'handover.reason': msg.text.slice(0, 300), 'handover.messageSent': false,
      'handover.pending': true, 'chatwoot.setupDone': false, 'chatwoot.release': false, 'chatwoot.joinedBy': null, 'whatsapp.reply': null,
    },
    $inc: { 'handover.count': 1 },
  });
  if (!moved) return;
  await endUnfinished(session);
  await saveAnswer(session, msg, { role: 'system', text: TEXT.handover(lang) });
};

const isWaiting = (session) => hasActiveCheckout(session) || hasOpenCartAction(session) || hasOpenOrderAction(session) || hasOpenReorderAction(session);

/** The answer to one customer message: { text, … } for saveAnswer, or null when nothing is said. */
const answerFor = async (session, msg, { lang, tests }) => {
  const { storeUrl: url, linkDays, readMs } = settings();
  const { text } = msg;
  const code = findCode(text);
  if (code) {
    const result = await connectWithCode(session, code);
    if (result === 'limit') return { text: TEXT.tooManyCodes(lang) };
    if (!result) return { text: TEXT.badCode(lang, url) };
    const connected = TEXT.connected(lang, result.who, linkDays);
    // Carry on with what needed the account
    const now = await load(session._id);
    const action = hasActiveCheckout(now) ? { type: 'continue', value: '' }
      : now.cartAction?.awaiting === 'login' && hasOpenCartAction(now) ? { type: 'cart_continue', value: '' } : null;
    if (!action) return { text: connected };
    const next = await runEngine(now, msg, { text: 'Continue', action, user: result.user, lang, tests });
    return { ...next, out: `${connected}\n\n${next.out}`, text: `${connected}\n\n${next.text}` };
  }
  const user = await connectedCustomer(session);
  if (DISCONNECT.test(text)) {
    if (!user || user.guest) return { text: TEXT.notConnected(lang) };
    await disconnect(session);
    return { text: TEXT.disconnected(lang) };
  }

  // Was the last answer on the customer's phone when they wrote this? A "yes" written before it arrived answers
  // an older question, so it must not confirm the new one.
  const last = await SupportMessage.findOne({ session: session._id, role: 'ai' }).sort({ seq: -1 }).select('forward createdAt').lean();
  const seen = !last || (last.forward?.status === 'sent' && msg.createdAt.getTime() - new Date(last.forward.sentAt).getTime() >= readMs);
  const offered = session.whatsapp?.reply;
  const short = shortAnswer(text, offered);
  if (!seen && (short.action || (isWaiting(session) && (YES_START.test(text) || NO_START.test(text))))) {
    return { text: TEXT.checkFirst(lang), keep: offered };
  }
  if (seen && short.unclear) return { text: TEXT.sayYes(lang), keep: offered };
  if (seen && short.bad) return { text: TEXT.badNumber(lang, short.bad), keep: offered };
  if (seen && short.action?.type === 'product') {
    const product = await findVisibleProduct(short.action.value);
    if (product) {
      const view = renderProduct({ ...productCard(product), stock: product.stock, sizes: product.sizes, colors: product.colors }, { lang, url });
      return { ...view, text: product.name, out: view.text, productIds: [String(product._id)] };
    }
  }
  if (!short.action && !hasOpenCartAction(session) && !hasOpenOrderAction(session) && !hasOpenReorderAction(session)) {
    const turn = await productTurn({ session, text, lang, url });
    if (turn?.order) return runEngine(session, msg, { text: detectLanguage(text) === 'en' ? text : normalize(text), action: { type: 'order_product', value: turn.order }, user, lang, tests });
    if (turn) return turn;
  }
  // A lone yes/no with nothing to confirm never reaches the ordering steps
  if (!short.action && !isWaiting(session) && isPlainNo(text)) return { text: TEXT.noAnswerOpen(lang) };
  const action = short.action && short.action.type !== 'product' ? { type: short.action.type, value: short.action.value } : null;
  return runEngine(session, msg, { text, action, user, lang, tests });
};

const runEngine = async (session, msg, { text, action, user, lang, tests }) => {
  const input = { text, action, productId: null };
  let reply;
  try {
    reply = await aiReply({ session, customerMsg: msg, input, user, strictConfirm: true, beforeProvider: () => chatLimiter.hit(`whatsapp:${session._id}`), ...tests });
  } catch (err) {
    if (!(err instanceof ApiError) || err.statusCode !== 429) throw err;
    reply = { text: err.message };
  }
  const now = await SupportSession.findById(session._id).select('lang').lean();
  const view = renderReply(reply, { lang: now?.lang || lang, url: settings().storeUrl, guest: Boolean(user?.guest) });
  return {
    ...view, text: reply.text, out: view.text,
    // (the piece being ordered or added is what "it" means next)
    productIds: reply.productIds?.length ? reply.productIds : (reply.products?.length ? reply.products : [reply.checkout?.product || reply.cart?.product].filter(Boolean)).map((p) => String(p._id)),
    personal: Boolean(reply.checkout?.delivery),
    must: reply.checkout?.step === 'placed' || Boolean(reply.orderChanged) || Boolean(reply.cartChanged),
  };
};

/** "Please slow down" or "I can only read text": once, then silence for a while. */
const noticeOnce = async (session) => {
  const claimed = await SupportSession.updateOne(
    { _id: session._id, $or: [{ 'whatsapp.noticeAt': null }, { 'whatsapp.noticeAt': { $lt: new Date(Date.now() - 10 * MINUTE) } }] },
    { $set: { 'whatsapp.noticeAt': new Date() } },
  );
  return claimed.modifiedCount > 0;
};

// Two automatic systems writing to each other repeat themselves
const isRepeating = async (session, msg) =>
  msg.text.length > 12 && (await SupportMessage.countDocuments({ session: session._id, role: 'customer', text: msg.text, createdAt: { $gt: new Date(Date.now() - 10 * MINUTE) } })) > 3;

const answerOne = async (session, msg, tests) => {
  // One attempt per message. If a restart interrupted it, nobody knows how far it came: the customer is asked to
  // send it again, so no cart or order step ever runs twice.
  const claimed = await SupportMessage.findOneAndUpdate({ _id: msg._id, answer: 'pending', answeringAt: null }, { $set: { answeringAt: new Date() } });
  const lang = replyLanguage(msg.text, session.lang);
  const finish = () => SupportMessage.updateOne({ _id: msg._id }, { $set: { answer: 'done' } });
  if (Date.now() - msg.createdAt.getTime() > settings().maxAgeMs) return finish();
  if (!claimed) {
    const done = await SupportMessage.exists({ session: session._id, replyTo: msg.chatwootMessageId, role: { $in: ['ai', 'system'] } });
    if (!done) {
      // Was it this message that placed an order? Then the customer is told, instead of being asked to try again
      const order = await interruptedOrder(session, msg.answeringAt);
      const view = order && renderReply(order, { lang, url: settings().storeUrl });
      await saveAnswer(session, msg, order ? { ...view, text: order.text, out: view.text, must: true } : { text: TEXT.failed(lang) });
    }
    return finish();
  }

  const asksPerson = msg.notice === undefined && (wantsHuman(msg.text) || WANTS_PERSON.test(msg.text));
  if (asksPerson) {
    await callPerson(session, msg, lang);
    return finish();
  }
  if (await isRepeating(session, msg)) return finish();
  const key = String(session._id);
  if (!within(chatMessages, key) || !within(chatDay, key) || !within(allChats, 'all')) {
    if (await noticeOnce(session)) await saveAnswer(session, msg, { text: TEXT.slowDown(lang) });
    return finish();
  }
  if (msg.notice) {
    const text = msg.notice === 'edited' ? TEXT.edited(session.lang) : TEXT.unreadable(session.lang);
    if (await noticeOnce(session)) await saveAnswer(session, msg, { text, ...keep(session.whatsapp?.reply) });
    return finish();
  }

  let answer;
  try {
    answer = await answerFor(session, msg, { lang, tests });
  } catch (err) {
    log(`answer failed: ${err?.name || 'Error'} ${String(err?.message || err).slice(0, 160)}`);
    answer = { text: /^Mongo/.test(err?.name) ? TEXT.cannotCheck(lang) : TEXT.failed(lang) };
  }
  // A person may have taken over meanwhile. What was already done (an order, a cart change) is still told.
  const now = await load(session._id);
  if (now.state === 'ai_active' || answer.must) {
    if (!now.whatsapp.greeted) {
      answer.out = `${TEXT.intro(now.lang)}\n\n${answer.out ?? answer.text}`;
      await SupportSession.updateOne({ _id: session._id }, { $set: { 'whatsapp.greeted': true } });
    }
    await saveAnswer(now, msg, { ...answer, ...(answer.keep ? keep(answer.keep) : {}) });
  }
  return finish();
};
const keep = (reply) => ({ options: reply?.options || [], yes: reply?.yes || null, no: reply?.no || null });

// ---------- sending ----------

const refOf = (session, m) => `${session._id}-${m.seq}`;

const sendAnswers = async (sessionId) => {
  const waiting = await SupportMessage.find({ session: sessionId, 'forward.status': 'pending' }).select('+out').sort({ seq: 1 }).limit(20);
  for (const m of waiting) {
    const session = await load(sessionId);
    const drop = (why) => {
      log(`answer not sent (${why})`);
      return SupportMessage.updateOne({ _id: m._id }, { $set: { 'forward.status': 'dropped' } });
    };
    const { sourceId, conversationId } = session.chatwoot;
    const allowed = m.forward.must || (m.role === 'system' ? session.state === 'handover_requested' : session.state === 'ai_active');
    if (!allowed) { await drop('a person is answering'); continue; }
    if (!m.forward.must && Date.now() - m.createdAt.getTime() > settings().maxAgeMs) { await drop('too late'); continue; }
    const recent = await chatwoot.listWhatsAppMessages(sourceId, conversationId);
    const ref = refOf(session, m);
    if (!recent.some((r) => r.content_attributes?.stitchly_ref === ref)) {
      // An agent's reply that Stitchly has not been told about yet
      const agent = m.replyTo ? recent.find((r) => r.sender?.type === 'user' && Number(r.id) > m.replyTo) : null;
      if (agent) await personTookOver(session, { agentId: Number(agent.sender.id) || null });
      if (agent && !m.forward.must) { await drop('an agent replied first'); continue; }
      try {
        await chatwoot.sendChatMessage(conversationId, { from: 'ai', content: m.out || safeToSend(m.text), ref });
      } catch (err) {
        if (err?.retryable !== false) throw err;
        await drop(err.message);
        continue;
      }
    }
    await SupportMessage.updateOne({ _id: m._id }, { $set: { 'forward.status': 'sent', 'forward.sentAt': new Date() } });
  }
};

// ---------- what the team sees ----------

const tellTeam = async (session) => {
  const { teamId, assigneeId } = supportSettings().chatwoot;
  const { conversationId } = session.chatwoot;
  const set = (fields) => SupportSession.updateOne({ _id: session._id }, { $set: fields });
  if (session.state === 'handover_requested' && !session.chatwoot.setupDone) {
    if (!session.handover.messageSent) {
      await chatwoot.addPrivateNote(conversationId, await handoverNote(session));
      await set({ 'handover.messageSent': true });
    }
    await chatwoot.assignConversation(conversationId, { teamId, assigneeId });
    await chatwoot.changeLabels(conversationId, { add: ['ai-handover'], remove: ['ai-chat'] });
    await set({ 'chatwoot.setupDone': true, 'handover.pending': false });
  } else if (session.state === 'human_active' && !session.chatwoot.setupDone) {
    if (session.chatwoot.joinedBy) await chatwoot.assignConversation(conversationId, { assigneeId: session.chatwoot.joinedBy });
    await chatwoot.changeLabels(conversationId, { add: ['ai-handover'], remove: ['ai-chat'] });
    await set({ 'chatwoot.setupDone': true, 'chatwoot.joinedBy': null, 'handover.pending': false });
  } else if (session.state === 'ai_active' && session.chatwoot.release) {
    await chatwoot.unassignConversation(conversationId);
    await chatwoot.changeLabels(conversationId, { add: ['ai-chat'], remove: ['ai-handover'] });
    await set({ 'chatwoot.release': false, 'chatwoot.describedAs': 'whatsapp', 'handover.pending': false });
  } else if (session.state === 'ai_active' && !session.chatwoot.describedAs) {
    await chatwoot.changeLabels(conversationId, { add: ['ai-chat'] });
    await set({ 'chatwoot.describedAs': 'whatsapp' });
  }
};

// A conversation the assistant has never seen: if an agent was already talking to this customer, it stays with them
const checkNewChat = async (session) => {
  const recent = await chatwoot.listWhatsAppMessages(session.chatwoot.sourceId, session.chatwoot.conversationId);
  if (recent.some((m) => m.sender?.type === 'user')) {
    await personTookOver(session, {});
    await chatwoot.addPrivateNote(session.chatwoot.conversationId, 'The automatic assistant stays silent here because a team member has already replied in this conversation. Resolve the conversation and it answers from the customer\'s next message.');
  }
  await SupportSession.updateOne({ _id: session._id }, { $set: { 'whatsapp.checked': true } });
};

// ---------- one worker per chat ----------

const runChat = async (sessionId, tests) => {
  for (;;) {
    let session = await load(sessionId);
    if (!session || !isWhatsAppAiOn()) return;
    if (!session.whatsapp.checked) { await checkNewChat(session); continue; }
    const msg = await SupportMessage.findOne({ session: sessionId, answer: 'pending' }).select('+answeringAt').sort({ seq: 1 });
    if (msg && session.state === 'resolved') {
      // The team resolved the conversation: the assistant answers again from this message
      await SupportSession.updateOne({ _id: sessionId, state: 'resolved' }, { $set: { state: 'ai_active', 'chatwoot.release': true, 'handover.pending': true, 'whatsapp.greeted': false, 'whatsapp.reply': null } });
      session = await load(sessionId);
    }
    if (msg) {
      if (session.state === 'ai_active') await answerOne(session, msg, tests);
      else await SupportMessage.updateOne({ _id: msg._id }, { $set: { answer: 'done' } });
    }
    await sendAnswers(sessionId);
    await tellTeam(await load(sessionId));
    if (!msg) return;
  }
};

let testOptions = {};
/** Tests only: stand-ins for the AI provider and the order placement. */
export const setWhatsAppTestOptions = (options) => { testOptions = options || {}; };

const running = new Map(); // session id → { promise, next }
const start = (key) => {
  const run = { next: null };
  running.set(key, run);
  run.promise = runChat(key, testOptions)
    .catch((err) => log(`will be tried again: ${String(err?.message || err).slice(0, 160)}`))
    .finally(() => { if (running.get(key) === run && !run.next) running.delete(key); });
  return run.promise;
};
/** Answers what is waiting in this chat. A call during a run starts another one afterwards, so nothing is missed. */
export const work = (sessionId) => {
  const key = String(sessionId);
  const run = running.get(key);
  if (!run) return start(key);
  run.next ??= run.promise.then(() => start(key));
  return run.next;
};

let retryRunning = false;
/** Picks up what an outage or a restart left behind. */
export const retryWhatsApp = async () => {
  if (retryRunning || !isWhatsAppAiOn() || mongoose.connection.readyState !== 1) return;
  retryRunning = true;
  try {
    const chats = await SupportSession.find({ channel: 'whatsapp', lastActivityAt: { $gt: new Date(Date.now() - 24 * 60 * MINUTE) } }).select('_id handover.pending').lean();
    const ids = chats.map((c) => c._id);
    const waiting = new Set([
      ...(await SupportMessage.distinct('session', { session: { $in: ids }, $or: [{ answer: 'pending' }, { 'forward.status': 'pending' }] })).map(String),
      ...chats.filter((c) => c.handover?.pending).map((c) => String(c._id)),
    ]);
    for (const id of waiting) await work(id);
  } catch (err) {
    log(`retry pass failed: ${err?.message || err}`);
  } finally {
    retryRunning = false;
  }
};

export const startWhatsAppRetry = () => {
  if (!isWhatsAppAiOn()) return null;
  retryWhatsApp(); // messages that arrived while the server restarted
  const timer = setInterval(retryWhatsApp, supportSettings().retryIntervalMs);
  timer.unref();
  return timer;
};
