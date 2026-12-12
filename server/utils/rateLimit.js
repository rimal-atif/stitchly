import ApiError from './ApiError.js';

/*
 * A small in-memory rate limiter (per server process) for requests that reach the AI provider.
 * Same approach as the AI Stylist's limiter, made reusable for the Boutique Assistant and the
 * admin description generator.
 *
 *   const limiter = createRateLimiter(() => ({ limit: 30, windowMs: 600000 }), (minutes) => `… ${minutes} …`);
 *   limiter.hit(req.ip);   // throws ApiError(429) when the key has used up its requests
 */
export const createRateLimiter = (settings, message) => {
  const hits = new Map(); // key -> [timestamps]
  return {
    hit(key) {
      const { limit, windowMs } = settings();
      const now = Date.now();
      const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (recent.length >= limit) {
        const minutes = Math.max(1, Math.ceil((windowMs - (now - recent[0])) / 60000));
        throw new ApiError(429, message(minutes));
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) {
        for (const [k, list] of hits) if (!list.some((t) => now - t < windowMs)) hits.delete(k);
      }
    },
    reset() {
      hits.clear();
    },
  };
};

export const minutesText = (n) => `${n} minute${n === 1 ? '' : 's'}`;
