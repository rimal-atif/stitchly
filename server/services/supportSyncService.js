import crypto from 'node:crypto';
import mongoose from 'mongoose';
import SupportSession from '../models/SupportSession.js';
import SupportMessage from '../models/SupportMessage.js';
import User from '../models/User.js';
import { HUMAN_STATES, isHandoverConfigured, supportSettings } from '../config/support.js';
import { orderContextForAgent } from './supportOrderService.js';
import { reorderNote } from './supportReorderService.js';
import * as chatwoot from './chatwootService.js';

/*
 * Copies every website chat into Chatwoot's chatbot inbox, from the customer's first message: what the customer
 * wrote (incoming) and what the AI assistant answered (outgoing, sent by the "Stitchly AI" bot). One chat is one
 * Chatwoot conversation for its whole life, so a handover, an agent joining by themself and the return to the AI all
 * happen in the same conversation.
 *
 * Nothing is sent twice and nothing is lost:
 *   - messages that still have to be copied carry forward.status "pending" and are sent in order, one at a time;
 *   - the contact (source id) and the conversation (one per contact) can be created again without a second one;
 *   - every message carries a reference; after an unclear failure Chatwoot is asked whether it already has it;
 *   - what could not be sent is tried again every minute (retryPendingSupport).
 *
 * The customer never waits for this while the AI answers, and status notices are never copied. While the AI answers,
 * delivery addresses, phone numbers and card-like numbers are left out of the copy; the order in Stitchly has them.
 */
const log = (msg) => console.log(`[support] ${msg}`);
const short = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const CUSTOMER = 'Logged-in customer';
const GUEST = 'Guest (not logged in)';

// ---------- what is copied ----------

const hideSecrets = (text) => text
  .replace(/\b(?:\d[ -]?){12,18}\d\b/g, '[number hidden]') // card and CNIC numbers
  .replace(/\b(password|passcode|otp|cvv)\b(\s*(?:is|hai|:|=)\s*)\S+/gi, '$1$2[hidden]');
const hidePhones = (text) => text.replace(/(?<!\d)(?:\+?92|0)[ -]?3\d{2}[ -]?\d{3}[ -]?\d{4}(?!\d)/g, '[phone number hidden]');

// What the assistant just asked for: the answer is personal and not needed by the team
export const privateAnswer = (session) => {
  const asked = ['collecting', 'confirming'].includes(session.checkout?.status) ? session.checkout.awaiting : '';
  const changing = session.orderAction?.status === 'open' ? session.orderAction.awaiting : '';
  if ([asked, changing].includes('street')) return 'street';
  if ([asked, changing].includes('phone')) return 'phone';
  return undefined;
};

export const contentForChatwoot = (m, session) => {
  if (m.forward?.team) return hideSecrets(m.text || ''); // written to a person
  if (m.role === 'customer') {
    if (m.forward?.mask === 'street') return '[The customer answered the delivery address question. Not copied here.]';
    if (m.forward?.mask === 'phone') return '[The customer answered the phone number question. Not copied here.]';
    return hideSecrets(hidePhones(m.text || ''));
  }
  const personal = [m.checkout?.delivery, session.checkout?.address, session.orderAction, session.orderAction?.change]
    .flatMap((a) => [a?.street, a?.phone]).filter((v) => typeof v === 'string' && v.length >= 4);
  const shown = [
    m.products?.length ? `products: ${m.products.map((p) => p.name).join(', ')}` : '',
    m.orders?.length ? `orders: ${m.orders.map((o) => `${o.orderNumber} (${o.status})`).join(', ')}` : '',
  ].filter(Boolean).join('; ');
  const answer = hideSecrets(hidePhones(personal.reduce((t, v) => t.split(v).join('[hidden]'), m.text || '')));
  return `${short(answer, 4000)}${shown ? `\n\n[Shown to the customer: ${short(shown, 1500)}]` : ''}`;
};

// ---------- who it is ----------

const contactFor = async (session) => {
  const onWhatsApp = session.channel === 'whatsapp';
  if (session.user) {
    const u = await User.findById(session.user).select('name email role guest').lean();
    if (u?.guest) return { kind: GUEST, name: u.name, email: '', user: u, label: `${u.name} (ordered on WhatsApp without a Stitchly account)` };
    return {
      kind: CUSTOMER,
      name: u?.name || 'Customer',
      email: u?.email || '',
      identifier: u?.role === 'customer' ? `stitchly-${u._id}` : '', // the same contact as on the Contact Us page
      user: u,
      label: u ? `${u.name} (${onWhatsApp ? 'connected their Stitchly account' : 'logged-in customer'}, ${u.email})` : CUSTOMER,
    };
  }
  if (onWhatsApp) return { kind: GUEST, name: '', email: '', user: null, label: 'WhatsApp customer, no Stitchly account connected' };
  const v = session.visitor || {};
  return {
    kind: GUEST,
    name: v.name || `Website visitor ${session.chatwoot.sourceId.slice(0, 4).toUpperCase()}`,
    email: v.email || '',
    user: null,
    label: `${v.name || 'Website visitor'}${v.email ? ` (${v.email}, not verified)` : ''} — guest, not logged in`,
  };
};

// ---------- steps ----------

const acquireLock = (id) =>
  SupportSession.findOneAndUpdate(
    { _id: id, $or: [{ 'handover.lockUntil': null }, { 'handover.lockUntil': { $lt: new Date() } }] },
    { $set: { 'handover.lockUntil': new Date(Date.now() + 60 * 1000) } },
    { returnDocument: 'after' },
  ).select('+chatwoot.sourceId');

// Saves finished steps at once, so a retry continues where the last attempt stopped
const done = async (session, fields) => {
  await SupportSession.updateOne({ _id: session._id }, { $set: fields });
  for (const [path, value] of Object.entries(fields)) session.set(path, value);
};

// The name first: Chatwoot joins contacts with the same e-mail address, and the known contact then keeps its name
const updateContact = async (session, { name, email }) => {
  for (const fields of [{ name }, { email }]) {
    if (!Object.values(fields)[0]) continue;
    try {
      await chatwoot.updateChatContact(session.chatwoot.sourceId, fields);
    } catch (err) {
      if (err?.retryable !== false) throw err;
      log(`contact details not accepted by Chatwoot: ${err.message}`);
    }
  }
};

const ensureConversation = async (session) => {
  if (!session.chatwoot.sourceId) await done(session, { 'chatwoot.sourceId': crypto.randomUUID() });
  const { sourceId } = session.chatwoot;
  const contact = await contactFor(session);
  if (!session.chatwoot.contactDone) {
    await chatwoot.createChatContact(sourceId, contact);
    await done(session, { 'chatwoot.contactDone': true });
  }
  if (!session.chatwoot.conversationId) {
    await done(session, { 'chatwoot.conversationId': await chatwoot.openChatConversation(sourceId, { customer: contact.kind }) });
  }
  if (session.chatwoot.describedAs !== contact.kind) {
    if (session.chatwoot.describedAs) { // a guest who logged in meanwhile
      await updateContact(session, contact);
      await chatwoot.setConversationAttributes(session.chatwoot.conversationId, { customer: contact.kind });
    } else {
      await chatwoot.changeLabels(session.chatwoot.conversationId, { add: ['ai-chat'] });
    }
    await done(session, { 'chatwoot.describedAs': contact.kind });
  }
  return contact;
};

const send = async (session, { from, content, ref, mayExist }) => {
  const { sourceId, conversationId } = session.chatwoot;
  if (mayExist && (await chatwoot.hasChatMessage(sourceId, conversationId, ref))) return;
  await chatwoot.sendChatMessage(conversationId, { from, content, ref });
};

// Chatwoot e-mails a customer what they have not read; they saw the AI's answer on the website
const markSeen = async (session) => {
  await chatwoot.markChatSeen(session.chatwoot.sourceId, session.chatwoot.conversationId);
  await done(session, { 'chatwoot.seenPending': false });
};

const sendPending = async (session, beforeSeq) => {
  for (;;) {
    const waiting = await SupportMessage.find({ session: session._id, 'forward.status': 'pending', ...(beforeSeq ? { seq: { $lt: beforeSeq } } : {}) }).sort({ seq: 1 }).limit(50);
    if (!waiting.length) return;
    for (const m of waiting) {
      const tried = m.forward.attempts || 0;
      await SupportMessage.updateOne({ _id: m._id }, { $set: { 'forward.attempts': tried + 1 } });
      if (m.role === 'ai' && !session.chatwoot.seenPending) await done(session, { 'chatwoot.seenPending': true });
      await send(session, { from: m.role === 'ai' ? 'ai' : 'customer', content: contentForChatwoot(m, session), ref: `${session._id}-${m.seq}`, mayExist: tried > 0 });
      await SupportMessage.updateOne({ _id: m._id }, { $set: { 'forward.status': 'sent' } });
      if (m.role === 'ai') await markSeen(session);
    }
  }
};

// An order cancellation/change the customer was asked to confirm when they asked for a person (never applied)
const orderRequest = (session) => {
  const a = session.orderAction;
  if (!a || a.endedReason !== 'handover') return '';
  return a.kind === 'cancel'
    ? `Unfinished request in the chat (NOT applied): cancel order ${a.orderNumber}.`
    : `Unfinished request in the chat (NOT applied): change order ${a.orderNumber || ''}${a.change?.type ? ` — ${a.change.type}` : ''}${a.preview?.totalAfter !== undefined && a.preview.difference ? `, new total would be Rs ${a.preview.totalAfter}` : ''}.`;
};

export const handoverNote = async (session, contact) => {
  const onWhatsApp = session.channel === 'whatsapp';
  contact ??= await contactFor(session);
  const orders = await orderContextForAgent(contact.user ? { _id: session.user } : null);
  const c = session.checkout;
  const draft = c?.status === 'cancelled' && c.endedReason === 'handover'
    ? `Unfinished order in the chat (NOT placed): ${c.productName}${c.size ? `, size ${c.size}` : ''}${c.color ? `, ${c.color}` : ''}${c.quantity ? `, qty ${c.quantity}` : ''}${c.quote?.total ? `, last quoted total Rs ${c.quote.total}` : ''}`
    : '';
  return short([
    'AI assistant handover — the customer asked to talk to the Stitchly team ' + (onWhatsApp ? 'on WhatsApp.' : 'on the website.'),
    `Customer: ${contact.label}`,
    session.handover?.reason ? `Reason given: ${session.handover.reason}` : '',
    orders ? `Recent orders on this account:\n${orders}` : '',
    draft,
    orderRequest(session),
    session.reorderAction?.endedReason === 'handover' ? reorderNote(session.reorderAction) : '',
    'The chat with the AI assistant is in this conversation, above. The assistant is silent now: your reply ' + (onWhatsApp ? 'is sent to the customer on WhatsApp' : 'appears in the customer\'s chat on the website') + '. Resolve the conversation when done; the assistant then helps the customer again.',
  ].filter(Boolean).join('\n'), 9000);
};

// The customer asked for a person: their request, a private note, the team and the label
const handOver = async (session, contact) => {
  const { teamId, assigneeId } = supportSettings().chatwoot;
  const { conversationId } = session.chatwoot;
  if (!session.handover.messageSent) {
    if (!session.user) await updateContact(session, session.visitor || {});
    await send(session, {
      from: 'customer',
      content: hideSecrets(session.handover.reason || 'I would like to talk to the Stitchly team.'),
      ref: `${session._id}-handover-${session.handover.count}`,
      mayExist: true,
    });
    await done(session, { 'handover.messageSent': true });
  }
  if (!session.chatwoot.setupDone) {
    await chatwoot.addPrivateNote(conversationId, await handoverNote(session, contact));
    await chatwoot.assignConversation(conversationId, { teamId, assigneeId });
    await chatwoot.changeLabels(conversationId, { add: ['ai-handover'], remove: ['ai-chat'] });
    await done(session, { 'chatwoot.setupDone': true });
  }
};

// The conversation was deleted in Chatwoot: the rest of the chat gets a new one
const STARTED_AGAIN = {
  'chatwoot.sourceId': '', 'chatwoot.contactDone': false, 'chatwoot.conversationId': null, 'chatwoot.describedAs': '',
  'chatwoot.seenPending': false, 'chatwoot.setupDone': false, 'handover.messageSent': false,
};

const syncOnce = async (sessionId) => {
  if (!isHandoverConfigured()) return { ok: false, off: true };
  const session = await acquireLock(sessionId);
  if (!session) return { ok: false, busy: true };
  const withTeam = HUMAN_STATES.includes(session.state);
  const handingOver = withTeam && !(session.handover.messageSent && session.chatwoot.setupDone);
  try {
    const contact = await ensureConversation(session);
    const { conversationId } = session.chatwoot;
    if (session.chatwoot.seenPending) await markSeen(session);
    if (!withTeam && session.chatwoot.release) { // resolved earlier: back with the AI, no longer on an agent's list
      await chatwoot.unassignConversation(conversationId);
      await chatwoot.changeLabels(conversationId, { add: ['ai-chat'], remove: ['ai-handover'] });
      await done(session, { 'chatwoot.release': false });
    }
    if (handingOver) {
      if (session.handover.fromSeq) await sendPending(session, session.handover.fromSeq);
      await handOver(session, contact);
    } else if (withTeam && session.chatwoot.joinedBy) { // an agent answered without being asked
      await chatwoot.assignConversation(conversationId, { assigneeId: session.chatwoot.joinedBy });
      await chatwoot.changeLabels(conversationId, { add: ['ai-handover'], remove: ['ai-chat'] });
      await done(session, { 'chatwoot.joinedBy': null });
    }
    await sendPending(session);
    const left = await SupportMessage.exists({ session: session._id, 'forward.status': 'pending' });
    await SupportSession.updateOne({ _id: session._id }, {
      $set: { 'chatwoot.syncPending': Boolean(left), 'chatwoot.syncAttempts': 0, ...(withTeam ? { 'handover.pending': false } : {}) },
    });
    if (handingOver) log(`handover ready (conversation ${conversationId})`);
    return { ok: true };
  } catch (err) {
    await SupportSession.updateOne({ _id: session._id }, {
      $set: {
        'chatwoot.syncPending': true,
        ...(withTeam ? { 'handover.pending': true, 'handover.lastErrorAt': new Date() } : {}),
        ...(err?.conversationGone ? STARTED_AGAIN : {}),
      },
      $inc: { 'chatwoot.syncAttempts': 1 },
    });
    log(`chat not copied to Chatwoot yet, will retry: ${err?.message || err}`);
    return { ok: false, error: err };
  } finally {
    await SupportSession.updateOne({ _id: session._id }, { $set: { 'handover.lockUntil': null } });
  }
};

// ---------- one at a time per chat ----------

const running = new Map(); // session id → { promise, next }
const start = (key) => {
  const run = { next: null };
  running.set(key, run);
  run.promise = syncOnce(key)
    .catch((err) => {
      log(`sync failed: ${err?.message || err}`);
      return { ok: false, error: err };
    })
    .finally(() => {
      if (running.get(key) === run && !run.next) running.delete(key);
    });
  return run.promise;
};

/** Brings Chatwoot up to date with this chat. A call during a run is answered by the next run, so nothing is missed. */
export const syncChat = (sessionId) => {
  const key = String(sessionId);
  const run = running.get(key);
  if (!run) return start(key);
  run.next ??= run.promise.then(() => start(key));
  return run.next;
};

let retryRunning = false;
export const retryPendingSupport = async () => {
  if (retryRunning || !isHandoverConfigured() || mongoose.connection.readyState !== 1) return;
  retryRunning = true;
  try {
    const sessions = await SupportSession.find({ 'chatwoot.syncPending': true, 'chatwoot.syncAttempts': { $lt: 500 } })
      .sort({ 'handover.pending': -1, lastActivityAt: 1 }).select('_id').limit(50).lean();
    for (const s of sessions) {
      const result = await syncChat(s._id);
      if (result.error && !result.error.status) break; // Chatwoot cannot be reached: the others would only wait as well
    }
  } catch (err) {
    log(`retry pass failed: ${err?.message || err}`);
  } finally {
    retryRunning = false;
  }
};

export const startSupportRetry = () => {
  const timer = setInterval(retryPendingSupport, supportSettings().retryIntervalMs);
  timer.unref();
  return timer;
};
