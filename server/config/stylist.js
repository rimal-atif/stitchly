/*
 * AI Outfit Stylist (Phase 8) — options and settings.
 * The provider key (GEMINI_API_KEY) is read ONLY on the server, in services/stylistAI.js.
 */

export const OCCASIONS = ['Wedding', 'Party', 'University', 'Office', 'Casual', 'Formal Event', 'Festive Occasion', 'Other'];
export const WEATHERS = ['Hot', 'Cold', 'Rainy', 'Moderate'];
export const STYLES = ['Eastern', 'Western', 'Traditional', 'Modern', 'Casual', 'Formal'];

// The three looks the stylist may return, in display order
export const OUTFIT_LABELS = ['Best Match', 'Alternative Look', 'Budget-Friendly'];

export const BUDGET_LIMITS = { min: 500, max: 1000000 }; // PKR
export const TEXT_LIMITS = { color: 40, clothingType: 60, look: 80, instructions: 300 };

export const MAX_OUTFITS = 3;
export const MAX_ITEMS_PER_OUTFIT = 4;
export const SHORTLIST_SIZE = 40; // products sent to the AI at most
export const MAX_AVOID_IDS = 24; // "regenerate": pieces from earlier suggestions the AI should try to avoid

const int = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Gemini models the stylist may use: ONLY models offered free of charge on the Gemini API free tier.
// Anything else in STYLIST_MODEL is refused (no paid models, no paid fallback).
export const FREE_TIER_MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

// Read when needed (not at import time), so tests and a restarted server always see the current .env
export const stylistSettings = () => ({
  model: (process.env.STYLIST_MODEL || DEFAULT_MODEL).trim(),
  timeoutMs: int(process.env.STYLIST_TIMEOUT_MS, 45000),
  // Requests that reach the AI provider, per visitor (IP address), per window
  rateLimit: int(process.env.STYLIST_RATE_LIMIT, 10),
  rateWindowMs: int(process.env.STYLIST_RATE_WINDOW_MINUTES, 10) * 60 * 1000,
});
