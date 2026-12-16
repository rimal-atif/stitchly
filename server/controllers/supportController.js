import ApiError from '../utils/ApiError.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';
import { isWhatsAppAiOn, supportSettings } from '../config/support.js';
import { chatLimiter } from './assistantController.js';
import { verifyWebhookSignature } from '../services/chatwootService.js';
import { chatIdentity, getInboxStatus, sendContactMessage, validateContactInput } from '../services/contactFormService.js';
import { applyWhatsAppWebhook, isWhatsAppEvent } from '../services/whatsappService.js';
import { createLinkCode } from '../services/whatsappAccountService.js';
import { applyWebhook, getSessionForBrowser, handleCustomerMessage, requestHandover } from '../services/supportService.js';

/*
 * /api/support — the website support chat (the "Ask Stitchly" panel): AI assistant + human handover via Chatwoot.
 * Guests and logged-in customers (optionalAuth). The browser identifies its conversation with the random token
 * it received on its first message, sent back in the X-Support-Session header. Problems with that token are
 * answered with 403/404 — never 401, which the storefront treats as "your login expired".
 */

export const messageLimiter = createRateLimiter(
  () => ({ limit: supportSettings().messageRateLimit, windowMs: supportSettings().messageRateWindowMs }),
  (m) => `You have sent a lot of messages in a short while. Please try again in ${minutesText(m)}.`,
);
export const handoverLimiter = createRateLimiter(
  () => ({ limit: supportSettings().handoverRateLimit, windowMs: supportSettings().handoverRateWindowMs }),
  (m) => `Please wait ${minutesText(m)} before asking for the team again.`,
);
export const contactLimiter = createRateLimiter(
  () => ({ limit: supportSettings().contactRateLimit, windowMs: 60 * 60 * 1000 }),
  (m) => `You have sent several messages already. Please try again in ${minutesText(m)}.`,
);
export const inboxLimiter = createRateLimiter(
  () => ({ limit: supportSettings().inboxRateLimit, windowMs: 10 * 60 * 1000 }),
  (m) => `Too many requests. Please try again in ${minutesText(m)}.`,
);

const sessionToken = (req) => req.get('X-Support-Session') || null;
const visitorKey = (req) => String(req.user?._id || req.ip || 'unknown');

// GET /api/support/session?after=<seq>&seen=1 — state + messages (all, or only those after `after`, for polling);
// seen=1: the chat is open on screen, so the agent's replies count as read
export const getSession = async (req, res) => {
  const result = await getSessionForBrowser({ token: sessionToken(req), user: req.user, after: req.query.after, seen: req.query.seen === '1' });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, ...result });
};

// POST /api/support/messages — { text, clientId, productId? }
export const postMessage = async (req, res) => {
  messageLimiter.hit(visitorKey(req));
  const result = await handleCustomerMessage({
    token: sessionToken(req),
    user: req.user,
    body: req.body,
    beforeProvider: () => chatLimiter.hit(req.ip || 'unknown'), // Gemini calls keep the assistant's own limit
  });
  res.json({ success: true, ...result });
};

// POST /api/support/handover — { name?, email?, reason? } (name/email only used for guests)
export const postHandover = async (req, res) => {
  handoverLimiter.hit(visitorKey(req));
  const result = await requestHandover({ token: sessionToken(req), user: req.user, body: req.body });
  res.json({ success: true, ...result });
};

// POST /api/support/contact — Contact Us form: { name, email, orderNumber?, subject, message }
// The visitor's own Chatwoot token (X-Chat-Token) is optional; a new one is returned when they had none.
export const postContact = async (req, res) => {
  const data = validateContactInput(req.body);
  const visitor = visitorKey(req);
  const { chatToken } = await sendContactMessage(data, {
    user: req.user,
    visitor,
    chatToken: req.get('X-Chat-Token'),
    beforeSend: () => contactLimiter.hit(visitor), // the same form sent twice is not counted (or sent) again
  });
  res.status(201).json({ success: true, message: 'Your message has been sent to our support team.', ...(chatToken ? { chatToken } : {}) });
};

// GET /api/support/inbox — X-Chat-Token → { conversation, unread } of that visitor's own Contact Us conversation
export const getInbox = async (req, res) => {
  inboxLimiter.hit(visitorKey(req));
  const result = await getInboxStatus(req.get('X-Chat-Token'));
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, ...result });
};

// GET /api/support/chat-identity — the logged-in customer's signed Chatwoot identity (null when not configured)
export const getChatIdentity = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, identity: chatIdentity(req.user) });
};

// POST /api/support/whatsapp-code — customers only: a one-time code that connects their WhatsApp chat to their account
export const postWhatsAppCode = async (req, res) => {
  if (!isWhatsAppAiOn()) throw Object.assign(new ApiError(503, 'The WhatsApp assistant is not available right now.'), { expose: true });
  const result = await createLinkCode(req.user);
  res.set('Cache-Control', 'no-store');
  res.status(201).json({ success: true, ...result });
};

// POST /api/support/chatwoot/webhook — from Chatwoot only, signed with CHATWOOT_WEBHOOK_SECRET
export const chatwootWebhook = async (req, res) => {
  const { webhookSecret, webhookMaxAgeSeconds } = supportSettings().chatwoot;
  if (!webhookSecret) throw new ApiError(503, 'Webhook not configured');
  const ok = verifyWebhookSignature({
    rawBody: req.rawBody,
    timestamp: req.get('X-Chatwoot-Timestamp'),
    signature: req.get('X-Chatwoot-Signature'),
    secret: webhookSecret,
    maxAgeSeconds: webhookMaxAgeSeconds,
  });
  if (!ok) {
    console.warn('[support] rejected a Chatwoot webhook with a missing or invalid signature');
    throw new ApiError(401, 'Invalid signature');
  }
  const status = await (isWhatsAppEvent(req.body) ? applyWhatsAppWebhook : applyWebhook)(req.body, req.get('X-Chatwoot-Delivery'));
  res.json({ success: true, status });
};
