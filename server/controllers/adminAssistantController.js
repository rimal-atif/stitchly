import { ADMIN_CHAT_LIMITS, adminAssistantSettings, SUGGESTIONS } from '../config/adminAssistant.js';
import { validateAdminMessage } from '../services/adminAssistant/assistant.js';
import { ask, getConversation, listConversations, pressButton } from '../services/adminAssistant/conversations.js';
import { isStylistConfigured } from '../services/stylistAI.js';
import ApiError from '../utils/ApiError.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';

// Admin Assistant (chat, and changes the admin confirms with a button). Mounted under the admin router: every route needs a signed-in admin.

// Its own limit per admin, apart from the shop assistant's limit per visitor
export const adminChatLimiter = createRateLimiter(
  () => ({ limit: adminAssistantSettings().rateLimit, windowMs: adminAssistantSettings().rateWindowMs }),
  (m) => `You have asked many questions in a short while. Please try again in ${minutesText(m)}.`
);

// Buttons on a prepared change, counted before anything is looked up, so ids cannot be tried out either
export const adminActionLimiter = createRateLimiter(
  () => ({ limit: adminAssistantSettings().actionRateLimit, windowMs: adminAssistantSettings().rateWindowMs }),
  (m) => `You have used these buttons many times in a short while. Please try again in ${minutesText(m)}.`
);

// GET /api/admin/assistant — what the page needs before the first question
export const getInfo = (req, res) => {
  res.json({ success: true, aiConfigured: isStylistConfigured(), suggestions: SUGGESTIONS.map((s) => s.text), maxLength: ADMIN_CHAT_LIMITS.message });
};

// GET /api/admin/assistant/sessions — the signed-in admin's own conversations
export const getSessions = async (req, res) => {
  res.json({ success: true, sessions: await listConversations(req.user) });
};

// GET /api/admin/assistant/sessions/:id
export const getSession = async (req, res) => {
  res.json({ success: true, ...(await getConversation(req.user, req.params.id)) });
};

// POST /api/admin/assistant/messages  { message, sessionId? } — no sessionId starts a new conversation
export const postMessage = async (req, res) => {
  const input = validateAdminMessage(req.body); // a wrong request never counts towards the limit
  adminChatLimiter.hit(String(req.user._id));
  res.json({ success: true, ...(await ask(req.user, input)) });
};

/*
 * POST /api/admin/assistant/confirmations/:id/(confirm|cancel|renew)  { sessionId }
 * The body names the conversation only. What is carried out, on which record and with which values, is stored on the server.
 *   200 done (or done before: a repeated request gets the same answer) · 202 another request is carrying it out
 *   409 not carried out, with the reason and, when the record had changed, a new preview
 */
const button = (operation) => async (req, res) => {
  adminActionLimiter.hit(String(req.user._id));
  const sessionId = req.body?.sessionId;
  if (typeof sessionId !== 'string' || !/^[a-f\d]{24}$/i.test(sessionId)) throw new ApiError(400, 'sessionId is not a valid id', { sessionId: 'sessionId is not a valid id' });
  const out = await pressButton(req.user, operation, { id: req.params.id, sessionId });
  const expected = { confirm: 'succeeded', cancel: 'cancelled' }[operation];
  const status = out.confirmation?.status;
  const ok = !expected || status === expected;
  res.status(ok ? 200 : status === 'executing' ? 202 : 409).json({ success: ok, ...(ok ? {} : { message: out.confirmation.result }), ...out });
};
export const confirmPrepared = button('confirm');
export const cancelPrepared = button('cancel');
export const renewPrepared = button('renew');
