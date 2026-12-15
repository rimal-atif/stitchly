import crypto from 'node:crypto';
import ApiError from '../utils/ApiError.js';
import { isValidEmail } from '../utils/validators.js';
import { isHandoverConfigured, supportSettings } from '../config/support.js';
import * as chatwoot from './chatwootService.js';

/*
 * The Contact Us page: contact form, unread replies and customer identity. Conversations live only in Chatwoot's
 * website inbox, where the Stitchly team answers; nothing is stored in MongoDB.
 *
 * A visitor's Chatwoot token (kept in the browser by Chatwoot's own chat widget) opens only that visitor's own
 * conversation. The form uses it when there is one, so the message joins the conversation they already have;
 * otherwise a new contact is created and its token returned, and the reply can then be read on Contact Us too.
 * Typing somebody's e-mail address never gives access to that person's conversations.
 *
 * "Sent" is reported only after Chatwoot has accepted the message.
 */
export const CONTACT_LIMITS = { name: 80, email: 120, orderNumber: 40, subject: 120, message: 2000 };
const UNAVAILABLE = 'We could not send your message right now. Please try again in a few minutes.';
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

// eslint-disable-next-line no-control-regex
const oneLine = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '');
// eslint-disable-next-line no-control-regex
const multiLine = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim() : '');
const validToken = (t) => (typeof t === 'string' && t.length < 1000 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(t) ? t : '');

export const validateContactInput = (body) => {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  if (b.faxNumber) throw new ApiError(400, 'Your message could not be accepted.'); // hidden field: only bots fill it in
  const data = {
    name: oneLine(b.name),
    email: oneLine(b.email).toLowerCase(),
    orderNumber: oneLine(b.orderNumber).toUpperCase(),
    subject: oneLine(b.subject),
    message: multiLine(b.message),
  };
  const errors = {};
  if (data.name.length < 2) errors.name = 'Please enter your name';
  if (!data.email) errors.email = 'Email is required';
  else if (!isValidEmail(data.email)) errors.email = 'Please enter a valid email address';
  if (data.orderNumber && !/^[A-Z0-9#-]+$/.test(data.orderNumber)) errors.orderNumber = 'Please check the order number (for example STL-261128-7K3QD)';
  if (data.subject.length < 3) errors.subject = 'Please enter a subject';
  if (data.message.length < 10) errors.message = 'Please write a few more words (at least 10 characters)';
  for (const [field, max] of Object.entries(CONTACT_LIMITS)) {
    if (data[field].length > max) errors[field] = `Please keep this under ${max} characters`;
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'Please check the form', errors);
  return data;
};

// Helps the agent (who sent it, team assignment). The message is already in the inbox, so a failure is only logged.
const prepareForAgent = async (conversationId, data, user, isNew) => {
  const { teamId, assigneeId } = supportSettings().chatwoot;
  const sameEmail = user && String(user.email).toLowerCase() === data.email;
  const note = [
    `Contact form message from ${data.name} (${data.email})${data.orderNumber ? `, order ${data.orderNumber}` : ''}.`,
    user
      ? `Logged in as ${user.name} (${user.email})${sameEmail ? '' : ' — a DIFFERENT e-mail than the one in the form'}.`
      : 'Not logged in: the name, e-mail and order number are not verified. Do not share order details before checking.',
    'Reply in this conversation: the customer sees it on the Contact Us page and gets it by e-mail if they have not read it there.',
  ].join('\n');
  await chatwoot.addPrivateNote(conversationId, note);
  if (isNew) await chatwoot.assignConversation(conversationId, { teamId, assigneeId });
};

const messageText = (d) => `Subject: ${d.subject}\n${d.orderNumber ? `Order number: ${d.orderNumber}\n` : ''}\n${d.message}`;

// Into the visitor's existing conversation. Returns null when there is none (or it cannot be used any more).
const addToConversation = async (token, data) => {
  try {
    const { messages } = await chatwoot.getConversation(token);
    if (!messages.length) return null;
    await chatwoot.updateContact(token, { name: data.name, email: data.email });
    return (await chatwoot.sendCustomerMessage(token, messageText(data))).conversationId;
  } catch (err) {
    if ([401, 403, 404].includes(err?.status)) return null;
    throw err;
  }
};

const deliver = async (data, { user, chatToken }) => {
  const existing = validToken(chatToken);
  try {
    let conversationId = existing ? await addToConversation(existing, data) : null;
    const isNew = !conversationId;
    let newToken;
    if (isNew) {
      newToken = await chatwoot.createContact();
      conversationId = await chatwoot.createConversation(newToken, {
        name: data.name,
        email: data.email,
        message: messageText(data),
        customAttributes: { source: 'stitchly_contact_form', ...(data.orderNumber ? { order_number: data.orderNumber } : {}) },
      });
    }
    prepareForAgent(conversationId, data, user, isNew).catch((err) => console.warn(`[contact] note/assignment failed (conversation ${conversationId}): ${err?.message || err}`));
    return { chatToken: newToken };
  } catch (err) {
    console.warn(`[contact] message not sent: ${err?.message || err}`);
    throw new ApiError(503, UNAVAILABLE);
  }
};

// The same form from the same visitor (double click, retry after a slow answer) is delivered once.
// In memory is enough: there is one API process, and the worst case after a restart is a repeated message.
const recent = new Map(); // key -> { at, result: Promise }

export const sendContactMessage = async (data, { user, visitor, chatToken, beforeSend }) => {
  if (!isHandoverConfigured()) throw new ApiError(503, UNAVAILABLE);
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at > DUPLICATE_WINDOW_MS) recent.delete(k);
  const key = crypto.createHash('sha256').update(JSON.stringify([visitor, data])).digest('hex');
  if (recent.has(key)) return recent.get(key).result;
  beforeSend?.();
  const result = deliver(data, { user, chatToken });
  recent.set(key, { at: now, result });
  result.catch(() => recent.delete(key)); // not sent: a new attempt is a real one
  return result;
};

/** Does this visitor have a conversation, and how many agent replies have they not read yet? */
export const getInboxStatus = async (chatToken) => {
  const none = { conversation: false, unread: 0 };
  const token = validToken(chatToken);
  if (!token || !isHandoverConfigured()) return none;
  try {
    const { messages, lastSeenAt } = await chatwoot.getConversation(token);
    const unread = messages.filter((m) => m.message_type === 1 && m.sender?.type === 'user' && m.created_at > lastSeenAt).length;
    return { conversation: messages.length > 0, unread };
  } catch (err) {
    if ([401, 403, 404].includes(err?.status)) return none; // an old or unknown token
    throw new ApiError(503, 'Support messages are not available right now');
  }
};

/** Who the logged-in customer is, signed for Chatwoot (agents see name and e-mail; replies can be e-mailed). */
export const chatIdentity = (user) => {
  const identifier = `stitchly-${user._id}`;
  const hash = user.role === 'customer' ? chatwoot.signIdentity(identifier) : '';
  return hash ? { identifier, hash, name: user.name, email: user.email } : null;
};
