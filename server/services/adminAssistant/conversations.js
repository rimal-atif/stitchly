import AdminChatSession from '../../models/AdminChatSession.js';
import AdminChatMessage from '../../models/AdminChatMessage.js';
import ApiError from '../../utils/ApiError.js';
import { ADMIN_CHAT_LIMITS, adminAssistantSettings } from '../../config/adminAssistant.js';
import { answerAdmin } from './assistant.js';
import { maskPersonal } from './privacy.js';

/*
 * Conversations of the Admin Assistant. Every query names the admin as well as the conversation: another admin's
 * conversation answers 404, exactly like one that does not exist.
 */
const toSession = (s) => ({ id: String(s._id), title: s.title, lastMessageAt: s.lastMessageAt, createdAt: s.createdAt });
const toMessage = (m) => ({ id: String(m._id), role: m.role, text: m.text, blocks: m.blocks || [], notice: m.notice || '', createdAt: m.createdAt });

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
  return { session: toSession(session), messages: messages.reverse().map(toMessage) };
};

// What a follow-up needs: the last questions with their lookups, and the records of the last answer that had any
const contextOf = async (session) => {
  const recent = (await AdminChatMessage.find({ session: session._id, admin: session.admin }).sort({ seq: -1 }).limit(ADMIN_CHAT_LIMITS.contextTurns * 2).lean()).reverse();
  const turns = [];
  for (const m of recent) {
    if (m.role === 'user') turns.push({ question: m.text, calls: [] });
    else if (turns.length) turns[turns.length - 1].calls = m.calls || [];
  }
  return { turns, refs: recent.findLast((m) => m.refs?.length)?.refs || [], lang: session.lang };
};

/**
 * Answers one question and stores both messages. Nothing is stored when answering fails, so the question can simply be
 * sent again. `provider` is only given by the tests.
 */
export const ask = async (admin, { message, sessionId }, { provider, now = Date.now() } = {}) => {
  const existing = sessionId ? await findOwn(admin, sessionId) : null;
  const answer = await answerAdmin({ admin, message, context: existing ? await contextOf(existing) : {}, provider, now });

  const question = maskPersonal(message);
  const at = new Date();
  const expiresAt = new Date(at.getTime() + adminAssistantSettings().retentionDays * 86400e3);
  let session;
  let seq = 1;
  if (existing) {
    const before = await AdminChatSession.findOneAndUpdate({ _id: existing._id, admin: admin._id }, { $inc: { nextSeq: 2 }, $set: { lastMessageAt: at, expiresAt, lang: answer.lang } }, { returnDocument: 'before' }).lean();
    if (!before) throw new ApiError(404, 'Conversation not found');
    seq = before.nextSeq;
    session = { ...before, lastMessageAt: at };
    await AdminChatMessage.updateMany({ session: session._id }, { $set: { expiresAt } }); // a conversation expires as a whole
  } else {
    const { title: max } = ADMIN_CHAT_LIMITS;
    session = (await AdminChatSession.create({ admin: admin._id, title: question.length > max ? `${question.slice(0, max - 1)}…` : question, lang: answer.lang, nextSeq: 3, lastMessageAt: at, expiresAt })).toObject();
  }
  const own = { session: session._id, admin: admin._id, expiresAt };
  const [asked, answered] = await AdminChatMessage.insertMany([
    { ...own, seq, role: 'user', text: question },
    { ...own, seq: seq + 1, role: 'assistant', text: answer.text, blocks: answer.blocks, calls: answer.calls, refs: answer.refs, notice: answer.notice },
  ]);
  return { session: toSession(session), messages: [toMessage(asked), toMessage(answered)] };
};
