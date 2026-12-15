import AdminChatSession from '../../models/AdminChatSession.js';
import AdminChatMessage from '../../models/AdminChatMessage.js';
import ApiError from '../../utils/ApiError.js';
import { ADMIN_CHAT_LIMITS, adminAssistantSettings } from '../../config/adminAssistant.js';
import { answerAdmin } from './assistant.js';
import { cancelAction, confirmAction, confirmationsOf, countPending, createConfirmation, keepUntil, renewAction, toConfirmation } from './confirmations.js';
import { maskBlock, maskPersonal } from './privacy.js';

/*
 * Conversations of the Admin Assistant. Every query names the admin as well as the conversation: another admin's
 * conversation answers 404, exactly like one that does not exist.
 */
const toSession = (s) => ({ id: String(s._id), title: s.title, lastMessageAt: s.lastMessageAt, createdAt: s.createdAt });
// The card of an action is stored with the message, its state is added here: it changes after the message was written
const toMessage = (m, states = new Map()) => ({
  id: String(m._id),
  role: m.role,
  text: m.text,
  blocks: (m.blocks || []).map((b) => (b.type === 'action' ? { ...b, confirmation: states.get(b.confirmationId) || null } : b)),
  notice: m.notice || '',
  createdAt: m.createdAt,
});

const findOwn = async (admin, id) => {
  const session = await AdminChatSession.findOne({ _id: id, admin: admin._id }).lean();
  if (!session) throw new ApiError(404, 'Conversation not found');
  return session;
};

export const listConversations = async (admin) =>
  (await AdminChatSession.find({ admin: admin._id }).sort({ lastMessageAt: -1 }).limit(ADMIN_CHAT_LIMITS.sessions).lean()).map(toSession);

export const getConversation = async (admin, id) => {
  const session = await findOwn(admin, id);
  const messages = await AdminChatMessage.find({ session: session._id, admin: admin._id }).sort({ seq: -1 }).limit(ADMIN_CHAT_LIMITS.messages).lean();
  const ids = messages.flatMap((m) => m.blocks || []).map((b) => b.confirmationId).filter(Boolean);
  const states = ids.length ? await confirmationsOf(admin, session._id, ids, session.lang) : undefined;
  return { session: toSession(session), messages: messages.reverse().map((m) => toMessage(m, states)) };
};

// What a follow-up needs: the last questions with their lookups, and the records of the last answer that had any
const contextOf = async (session) => {
  const recent = (await AdminChatMessage.find({ session: session._id, admin: session.admin }).sort({ seq: -1 }).limit(ADMIN_CHAT_LIMITS.contextTurns * 2).lean()).reverse();
  const turns = [];
  for (const m of recent) {
    if (m.role === 'user') turns.push({ question: m.text, calls: [] });
    else if (turns.length) turns[turns.length - 1].calls = m.calls || [];
  }
  const draft = recent.at(-1)?.draft; // only the question asked last can still be answered
  return {
    turns,
    refs: recent.findLast((m) => m.refs?.length)?.refs || [],
    lang: session.lang,
    draft: draft ? { ...draft, args: draft.args || {} } : null, // (empty arguments are not stored)
    pending: await countPending({ _id: session.admin }, session._id),
  };
};

const extended = () => new Date(Date.now() + adminAssistantSettings().retentionDays * 86400e3);

/** Stores messages at the end of a conversation; the place is reserved first, so two tabs never get the same one. */
const append = async (admin, session, { messages, lang, expiresAt }) => {
  const before = await AdminChatSession.findOneAndUpdate(
    { _id: session._id, admin: admin._id },
    { $inc: { nextSeq: messages.length }, $set: { lastMessageAt: new Date(), expiresAt, lang } },
    { returnDocument: 'before' }
  ).lean();
  if (!before) throw new ApiError(404, 'Conversation not found');
  await AdminChatMessage.updateMany({ session: session._id }, { $set: { expiresAt } }); // a conversation expires as a whole
  await keepUntil(session._id, expiresAt);
  return AdminChatMessage.insertMany(messages.map((m, i) => ({ ...m, session: session._id, admin: admin._id, expiresAt, seq: before.nextSeq + i })));
};

/** The stored answer for a prepared change: its confirmation first, then the card that names it. */
const withCard = async (admin, session, answer, expiresAt) => {
  const { proposal, ...rest } = answer;
  const message = { role: 'assistant', text: rest.text, blocks: rest.blocks || [], calls: rest.calls, refs: rest.refs, notice: rest.notice || '', ...(rest.draft ? { draft: rest.draft } : {}) };
  if (!proposal) return { message };
  const confirmation = await createConfirmation({ admin, session: session._id, removeAt: expiresAt, proposal });
  return { message: { ...message, blocks: [...message.blocks, { ...proposal.card, confirmationId: confirmation._id }] }, states: new Map([[confirmation._id, toConfirmation(confirmation, session.lang)]]) };
};

/**
 * Answers one question and stores both messages. Nothing is stored when answering fails, so the question can simply be
 * sent again. `provider` is only given by the tests.
 */
export const ask = async (admin, { message, sessionId }, { provider, now = Date.now() } = {}) => {
  const existing = sessionId ? await findOwn(admin, sessionId) : null;
  const answer = await answerAdmin({ admin, message, context: existing ? await contextOf(existing) : {}, provider, now });

  const question = maskPersonal(message);
  const expiresAt = extended();
  const { title: max } = ADMIN_CHAT_LIMITS;
  const session = existing || (await AdminChatSession.create({ admin: admin._id, title: question.length > max ? `${question.slice(0, max - 1)}…` : question, lang: answer.lang, expiresAt })).toObject();
  const { message: answered, states } = await withCard(admin, { ...session, lang: answer.lang }, answer, expiresAt);
  const stored = await append(admin, session, { messages: [{ role: 'user', text: question }, answered], lang: answer.lang, expiresAt });
  return { session: toSession({ ...session, lastMessageAt: new Date() }), messages: stored.map((m) => toMessage(m, states)) };
};

const OPERATIONS = { confirm: confirmAction, cancel: cancelAction, renew: renewAction };
/**
 * A button on a prepared change: confirm, cancel or renew (a new preview).
 * @returns { session, confirmation?, messages } — messages: the new preview, or why there is none
 */
export const pressButton = async (admin, operation, { id, sessionId }) => {
  const session = await findOwn(admin, sessionId);
  const { confirmation = null, fresh } = await OPERATIONS[operation](admin, session, id);
  if (!fresh) return { session: toSession(session), confirmation, messages: [] };
  const expiresAt = extended();
  const { proposal } = fresh;
  const { message, states } = await withCard(admin, session, {
    ...fresh,
    ...(proposal ? { refs: [{ type: proposal.targetType, id: proposal.targetId }], proposal: { ...proposal, card: maskBlock(proposal.card) } } : {}),
  }, expiresAt);
  const stored = await append(admin, session, { messages: [message], lang: session.lang, expiresAt });
  return { session: toSession({ ...session, lastMessageAt: new Date() }), confirmation, messages: stored.map((m) => toMessage(m, states)) };
};
