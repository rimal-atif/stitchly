import { answerQuestion } from '../services/assistantService.js';
import { generateDescription, validateDescriptionInput } from '../services/descriptionService.js';
import { isStylistConfigured, stylistError } from '../services/stylistAI.js';
import { assistantSettings } from '../config/assistant.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';

/*
 * AI Boutique Assistant (storefront, guests + customers) and AI product descriptions (admins only).
 * Both reuse the AI Stylist's server-only Gemini setup; the key never leaves the server.
 */

// Requests that reach Gemini are limited per visitor (IP) for the chat, per admin for descriptions
export const chatLimiter = createRateLimiter(
  () => ({ limit: assistantSettings().chatRateLimit, windowMs: assistantSettings().chatRateWindowMs }),
  (m) => `You have asked the assistant many questions in a short while. Please try again in ${minutesText(m)}.`,
);
export const descriptionLimiter = createRateLimiter(
  () => ({ limit: assistantSettings().descriptionRateLimit, windowMs: assistantSettings().descriptionRateWindowMs }),
  (m) => `Too many descriptions generated in a short while. Please try again in ${minutesText(m)}.`,
);

// GET /api/assistant/status — whether the AI is switched on (never the key or model settings)
export const getAssistantStatus = (req, res) => {
  res.json({ success: true, configured: isStylistConfigured() });
};

// POST /api/assistant/chat — { message, history?, productId? }
export const chat = async (req, res) => {
  const result = await answerQuestion(req.body, {
    beforeProvider: () => chatLimiter.hit(req.ip || 'unknown'),
  });
  res.json({ success: true, ...result });
};

// POST /api/admin/ai/product-description — admin only (mounted under the admin router)
export const createProductDescription = async (req, res) => {
  validateDescriptionInput(req.body); // invalid input never counts towards the limit
  if (!isStylistConfigured()) throw stylistError(503, 'The AI description writer has not been set up yet (no Gemini key on the server).');
  descriptionLimiter.hit(String(req.user?._id || req.ip || 'unknown'));
  const result = await generateDescription(req.body);
  res.json({ success: true, ...result });
};
