import { requestOutfits } from './stylistAI.js';

/*
 * Gemini JSON requests for features other than the AI Stylist (Boutique Assistant, product descriptions).
 *
 * Reuses the Stylist's provider module unchanged: the same server-only GEMINI_API_KEY, the same free-tier
 * model allow-list, timeout, retry rules, safety handling and key-scrubbed logging. Only the wording of
 * its customer-facing error messages ("The AI stylist …") is adapted to the feature that made the call.
 */
export const requestAiJson = async (feature, request, options) => {
  try {
    return await requestOutfits(request, options);
  } catch (err) {
    if (err?.expose && typeof err.message === 'string') {
      err.message = err.message.replace(/\bThe AI stylist\b/g, `The ${feature}`).replace(/\bThe stylist\b/g, `The ${feature}`);
    }
    throw err;
  }
};
