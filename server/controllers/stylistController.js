import ApiError from '../utils/ApiError.js';
import { recommendOutfits } from '../services/stylistService.js';
import { isStylistConfigured, stylistError } from '../services/stylistAI.js';
import { BUDGET_LIMITS, OCCASIONS, STYLES, WEATHERS, stylistSettings } from '../config/stylist.js';

/*
 * AI Outfit Stylist — public (guests and customers). Adding a suggestion to the bag still goes
 * through the normal bag API, which requires a customer login and checks size, colour and stock.
 */

// Simple per-visitor limit on requests that reach the paid AI provider (in memory, per server process)
const hits = new Map(); // ip -> [timestamps]
const countProviderRequest = (ip) => {
  const { rateLimit, rateWindowMs } = stylistSettings();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < rateWindowMs);
  if (recent.length >= rateLimit) {
    const retryMinutes = Math.max(1, Math.ceil((rateWindowMs - (now - recent[0])) / 60000));
    throw new ApiError(429, `You have asked the stylist many times in a short while. Please try again in ${retryMinutes} minute${retryMinutes === 1 ? '' : 's'}.`);
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [key, list] of hits) if (!list.some((t) => now - t < rateWindowMs)) hits.delete(key);
  }
};

// GET /api/stylist/options — form choices, and whether the AI is set up (never the key itself)
export const getStylistOptions = (req, res) => {
  res.json({
    success: true,
    configured: isStylistConfigured(),
    occasions: OCCASIONS,
    weathers: WEATHERS,
    styles: STYLES,
    budget: BUDGET_LIMITS,
  });
};

// POST /api/stylist/recommendations
export const getRecommendations = async (req, res) => {
  const result = await recommendOutfits(req.body, {
    beforeProvider: () => {
      // Checked here too, so requests without a key never count towards the limit
      if (!isStylistConfigured()) throw stylistError(503, 'The AI stylist has not been set up yet.');
      countProviderRequest(req.ip || 'unknown');
    },
  });
  res.json({ success: true, ...result });
};
