import crypto from 'node:crypto';
import { supportSettings } from '../config/support.js';

/*
 * Every request to Chatwoot goes through this file (server side only).
 *
 * Three kinds of access, never sent to the browser:
 *   - The chatbot inbox's client API (/public/api/v1/inboxes/<identifier>/*): the contacts and conversations of
 *     website chats. The identifier stays on this server.
 *   - The website inbox's WIDGET API (/api/v1/widget/*): the public website token + a per-contact token
 *     (X-Auth-Token). Used for the Contact Us form: creating the contact, the conversation and the customer's
 *     messages — Chatwoot only accepts customer ("incoming") messages in a website inbox through this API.
 *   - The Stitchly AI agent bot's access token (CHATWOOT_BOT_TOKEN) on the account API, limited by Chatwoot to
 *     conversation messages, assignments and labels. Used for the messages of website chats, private notes for
 *     the agent, the team/agent assignment and the labels.
 * Webhooks from Chatwoot are checked with verifyWebhookSignature (HMAC-SHA256 with CHATWOOT_WEBHOOK_SECRET).
 * Tokens, secrets and message contents are never logged.
 */

export class ChatwootError extends Error {
  constructor(message, { status = 0, retryable = true } = {}) {
    super(message);
    this.name = 'ChatwootError';
    this.status = status;
    this.retryable = retryable;
  }
}

const request = async (path, { method = 'GET', body, headers = {}, fetchImpl } = {}) => {
  const { baseUrl, timeoutMs } = supportSettings().chatwoot;
  if (!baseUrl) throw new ChatwootError('Chatwoot is not configured', { retryable: false });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await (fetchImpl || fetch)(`${baseUrl}${path}`, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    throw new ChatwootError(err?.name === 'AbortError' ? 'Chatwoot timed out' : 'Chatwoot could not be reached');
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    // 5xx / 429: try again later. 4xx: our request is wrong (or the token was revoked): do not hammer Chatwoot.
    throw new ChatwootError(`Chatwoot answered HTTP ${res.status} for ${method} ${path.startsWith('/public/') ? 'chat inbox' : path.split('?')[0]}`, {
      status: res.status,
      retryable: res.status >= 500 || res.status === 429,
    });
  }
  return data;
};

// Test hook: the API tests pass a stand-in for fetch (a fake Chatwoot) through this setter.
let fetchOverride = null;
export const setChatwootFetchForTests = (impl) => {
  fetchOverride = impl;
};
const call = (path, options = {}) => request(path, { ...options, fetchImpl: fetchOverride || undefined });

const widgetPath = (path) => {
  const { websiteToken } = supportSettings().chatwoot;
  return `/api/v1/widget/${path}?website_token=${encodeURIComponent(websiteToken)}`;
};

const botHeaders = () => ({ api_access_token: supportSettings().chatwoot.botToken });
const accountPath = (path) => `/api/v1/accounts/${supportSettings().chatwoot.accountId}/${path}`;

/** New contact in the website inbox. Returns its widget token (kept server-side only). */
export const createContact = async () => {
  const data = await call(widgetPath('config'), { method: 'POST' });
  const token = data?.website_channel_config?.auth_token;
  if (typeof token !== 'string' || !token) throw new ChatwootError('Chatwoot did not return a contact token', { retryable: false });
  return token;
};

/** Opens a conversation for the contact with the customer's first message. Returns the conversation id. */
export const createConversation = async (contactToken, { name, email, message, customAttributes }) => {
  const data = await call(widgetPath('conversations'), {
    method: 'POST',
    headers: { 'X-Auth-Token': contactToken },
    body: {
      contact: { ...(name ? { name } : {}), ...(email ? { email } : {}) },
      message: { content: message, timestamp: new Date().toString() },
      custom_attributes: customAttributes || {},
    },
  });
  const id = Number(data?.id);
  if (!Number.isInteger(id) || id <= 0) throw new ChatwootError('Chatwoot did not return a conversation id', { retryable: false });
  // Chatwoot answers at once with its automatic greeting. Unless that counts as read, it e-mails the customer
  // "You have new messages" although nobody has replied yet. A later reply by an agent is still e-mailed.
  await markConversationSeen(contactToken).catch((err) => console.warn(`[chatwoot] greeting not marked as read (conversation ${id}): ${err?.message || err}`));
  return id;
};

/** A message from the customer into their latest conversation (reopens it in Chatwoot if it was resolved). */
export const sendCustomerMessage = async (contactToken, content, echoId) => {
  const data = await call(widgetPath('messages'), {
    method: 'POST',
    headers: { 'X-Auth-Token': contactToken },
    body: { message: { content, ...(echoId ? { echo_id: echoId } : {}) } },
  });
  return { id: Number(data?.id) || null, conversationId: Number(data?.conversation_id) || null };
};

/** Details of the contact this token belongs to (name and e-mail only; blank values are ignored by Chatwoot). */
export const updateContact = (contactToken, { name, email }) =>
  call(widgetPath('contact'), { method: 'PATCH', headers: { 'X-Auth-Token': contactToken }, body: { name, email } });

/** The visitor's latest conversation: its recent messages and when the visitor last read it (seconds). */
export const getConversation = async (contactToken) => {
  const data = await call(widgetPath('messages'), { headers: { 'X-Auth-Token': contactToken } });
  return { messages: Array.isArray(data?.payload) ? data.payload : [], lastSeenAt: Number(data?.meta?.contact_last_seen_at) || 0 };
};

/** Tells Chatwoot that the customer has read the conversation, so it does not e-mail them the same reply. */
export const markConversationSeen = (contactToken) =>
  call(widgetPath('conversations/update_last_seen'), { method: 'POST', headers: { 'X-Auth-Token': contactToken } });

/** Proof for Chatwoot that Stitchly knows this customer ("identity validation"). Empty when not configured. */
export const signIdentity = (identifier) => {
  const { hmacToken } = supportSettings().chatwoot;
  return hmacToken ? crypto.createHmac('sha256', hmacToken).update(identifier).digest('hex') : '';
};

/** Private note for the agents (never shown to the customer). */
export const addPrivateNote = (conversationId, content) =>
  call(accountPath(`conversations/${conversationId}/messages`), {
    method: 'POST',
    headers: botHeaders(),
    body: { content, message_type: 'outgoing', private: true },
  });

export const assignConversation = async (conversationId, { teamId, assigneeId }) => {
  if (teamId) await call(accountPath(`conversations/${conversationId}/assignments`), { method: 'POST', headers: botHeaders(), body: { team_id: teamId } });
  if (assigneeId) await call(accountPath(`conversations/${conversationId}/assignments`), { method: 'POST', headers: botHeaders(), body: { assignee_id: assigneeId } });
};

/** Nobody's conversation any more (the AI answers again). */
export const unassignConversation = async (conversationId) => {
  await call(accountPath(`conversations/${conversationId}/assignments`), { method: 'POST', headers: botHeaders(), body: { assignee_id: 0 } });
  await call(accountPath(`conversations/${conversationId}/assignments`), { method: 'POST', headers: botHeaders(), body: { team_id: 0 } });
};

/** Adds and removes labels (Chatwoot replaces the whole list, so the agents' own labels are read first and kept). */
export const changeLabels = async (conversationId, { add = [], remove = [] }) => {
  const current = await call(accountPath(`conversations/${conversationId}/labels`), { headers: botHeaders() });
  const kept = (Array.isArray(current?.payload) ? current.payload : []).filter((l) => !remove.includes(l));
  return call(accountPath(`conversations/${conversationId}/labels`), { method: 'POST', headers: botHeaders(), body: { labels: [...new Set([...kept, ...add])] } });
};

// ---------- website chats (the chatbot inbox) ----------

const chatPath = (path) => `/public/api/v1/inboxes/${encodeURIComponent(supportSettings().chatwoot.chatInboxIdentifier)}/${path}`;

/** The contact of one website chat. Asking again with the same source id never creates a second one. */
export const createChatContact = (sourceId, { name, email, identifier }) =>
  call(chatPath('contacts'), { method: 'POST', body: { source_id: sourceId, name, ...(email ? { email } : {}), ...(identifier ? { identifier } : {}) } });

export const updateChatContact = (sourceId, fields) => call(chatPath(`contacts/${sourceId}`), { method: 'PATCH', body: fields });

/** The contact's only conversation: the inbox keeps one per contact, so asking again returns the same one. */
export const openChatConversation = async (sourceId, customAttributes) => {
  const data = await call(chatPath(`contacts/${sourceId}/conversations`), { method: 'POST', body: { custom_attributes: customAttributes } });
  const id = Number(data?.id);
  if (!Number.isInteger(id) || id <= 0) throw new ChatwootError('Chatwoot did not return a conversation id', { retryable: false });
  return id;
};

export const setConversationAttributes = (conversationId, attributes) =>
  call(accountPath(`conversations/${conversationId}/custom_attributes`), { method: 'POST', headers: botHeaders(), body: { custom_attributes: attributes } });

/** One chat message: from the customer (incoming) or the AI assistant (outgoing, as the bot). */
export const sendChatMessage = async (conversationId, { from, content, ref }) => {
  try {
    return await call(accountPath(`conversations/${conversationId}/messages`), {
      method: 'POST',
      headers: botHeaders(),
      body: { content, message_type: from === 'ai' ? 'outgoing' : 'incoming', content_attributes: { stitchly_ref: ref } },
    });
  } catch (err) {
    if (err.status === 404) err.conversationGone = true; // deleted in Chatwoot
    throw err;
  }
};

/** The newest public messages of a WhatsApp conversation (Chatwoot answers with the last 20, without private notes). */
export const listWhatsAppMessages = async (sourceId, conversationId) => {
  const { whatsappInboxIdentifier } = supportSettings().chatwoot;
  const list = await call(`/public/api/v1/inboxes/${encodeURIComponent(whatsappInboxIdentifier)}/contacts/${encodeURIComponent(sourceId)}/conversations/${conversationId}/messages`);
  return Array.isArray(list) ? list : [];
};

/** Does the conversation already have this message (sent before, but the answer was lost)? */
export const hasChatMessage = async (sourceId, conversationId, ref) => {
  const list = await call(chatPath(`contacts/${sourceId}/conversations/${conversationId}/messages`));
  return (Array.isArray(list) ? list : []).some((m) => m.content_attributes?.stitchly_ref === ref);
};

/** Tells Chatwoot that the customer has read the chat, so it does not e-mail them the same messages. */
export const markChatSeen = (sourceId, conversationId) =>
  call(chatPath(`contacts/${sourceId}/conversations/${conversationId}/update_last_seen`), { method: 'POST' });

/**
 * Checks a webhook from Chatwoot: X-Chatwoot-Signature = "sha256=" + hex HMAC-SHA256(secret, "<timestamp>.<raw body>"),
 * timestamp within maxAgeSeconds of the server clock, compared in constant time. Returns true / false.
 */
export const verifyWebhookSignature = ({ rawBody, timestamp, signature, secret, maxAgeSeconds, now = Date.now() }) => {
  if (!secret || typeof rawBody !== 'string' || !/^\d{1,12}$/.test(String(timestamp || '')) || typeof signature !== 'string') return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > maxAgeSeconds) return false;
  const match = /^sha256=([a-f0-9]{64})$/i.exec(signature.trim());
  if (!match) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest();
  const given = Buffer.from(match[1], 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};
