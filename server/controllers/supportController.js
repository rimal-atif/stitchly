import ApiError from '../utils/ApiError.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';
import { supportSettings } from '../config/support.js';
import { chatLimiter } from './assistantController.js';
import { verifyWebhookSignature } from '../services/chatwootService.js';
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

const sessionToken = (req) => req.get('X-Support-Session') || null;
const visitorKey = (req) => String(req.user?._id || req.ip || 'unknown');

// GET /api/support/session?after=<seq> — state + messages (all, or only those after `after`, for polling)
export const getSession = async (req, res) => {
  const result = await getSessionForBrowser({ token: sessionToken(req), user: req.user, after: req.query.after });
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
  const status = await applyWebhook(req.body, req.get('X-Chatwoot-Delivery'));
  res.json({ success: true, status });
};
