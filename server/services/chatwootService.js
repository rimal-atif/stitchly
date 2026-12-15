import crypto from 'node:crypto';
import { supportSettings } from '../config/support.js';

/*
 * Every request to Chatwoot goes through this file (server side only).
 *
 * Two kinds of access, both never sent to the browser:
 *   - The website inbox's WIDGET API (/api/v1/widget/*): the public website token + a per-contact token
 *     (X-Auth-Token). Used for the customer's side: creating the contact, the conversation and the customer's
 *     messages — Chatwoot only accepts customer ("incoming") messages in a website inbox through this API.
 *   - The Stitchly AI agent bot's access token (CHATWOOT_BOT_TOKEN) on the account API, limited by Chatwoot to
 *     conversation messages, assignments and labels. Used for the private transcript note for the agent, the
 *     team/agent assignment and the labels.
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
    throw new ChatwootError(`Chatwoot answered HTTP ${res.status} for ${method} ${path.split('?')[0]}`, {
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

/** Sets the conversation's labels (Chatwoot replaces the list, so the current labels are merged in first). */
export const addLabels = async (conversationId, labels) => {
  const current = await call(accountPath(`conversations/${conversationId}/labels`), { headers: botHeaders() });
  const merged = [...new Set([...(Array.isArray(current?.payload) ? current.payload : []), ...labels])];
  return call(accountPath(`conversations/${conversationId}/labels`), { method: 'POST', headers: botHeaders(), body: { labels: merged } });
};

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
