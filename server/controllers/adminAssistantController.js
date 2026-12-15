import { ADMIN_CHAT_LIMITS, adminAssistantSettings, SUGGESTIONS } from '../config/adminAssistant.js';
import { validateAdminMessage } from '../services/adminAssistant/assistant.js';
import { ask, getConversation, listConversations } from '../services/adminAssistant/conversations.js';
import { isStylistConfigured } from '../services/stylistAI.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';

// Admin Assistant (read-only chat). Mounted under the admin router: every route needs a signed-in admin.

// Its own limit per admin, apart from the shop assistant's limit per visitor
export const adminChatLimiter = createRateLimiter(
  () => ({ limit: adminAssistantSettings().rateLimit, windowMs: adminAssistantSettings().rateWindowMs }),
  (m) => `You have asked many questions in a short while. Please try again in ${minutesText(m)}.`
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
