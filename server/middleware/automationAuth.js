import AutomationNonce from '../models/AutomationNonce.js';
import ApiError from '../utils/ApiError.js';
import { getInboundConfig } from '../config/automation.js';
import { verifyRequestSignature } from '../services/automationEvents.js';
import { checkAutomationReadiness } from '../services/automationReadiness.js';

/*
 * Authentication for the n8n -> Stitchly automation API (/api/automation/*).
 *
 * This is NOT the customer/admin JWT login: a valid JWT (even an admin's) gives no access here. Every request
 * must carry:
 *   X-Stitchly-Timestamp  unix seconds; rejected if more than 5 minutes away from the server clock
 *   X-Stitchly-Nonce      16–128 random characters [A-Za-z0-9_-]; each nonce is accepted once (stored in MongoDB)
 *   X-Stitchly-Signature  "sha256=" + hex HMAC-SHA256(N8N_INBOUND_SECRET,
 *                         "<timestamp>.<nonce>.<METHOD>.<path incl. query>.<raw body>")
 * The signature is compared in constant time. Headers and secrets are never logged.
 * The API answers 503 until N8N_INBOUND_SECRET is configured, and also while the required unique indexes
 * (event id, nonce) are not confirmed to exist (services/automationReadiness.js).
 */
const NONCE_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

/** A 503 whose (safe, generic) message is shown to the caller instead of "Internal server error". */
const unavailable = (message) => Object.assign(new ApiError(503, message), { expose: true });

export const requireAutomationSignature = async (req, res, next) => {
  const config = getInboundConfig();
  if (!config.enabled) throw unavailable('The automation API is not configured');
  // Duplicate and replay protection depend on unique indexes — never answer without them
  if (!(await checkAutomationReadiness())) throw unavailable('The automation API is temporarily unavailable');

  const timestamp = req.get('X-Stitchly-Timestamp') || '';
  const nonce = req.get('X-Stitchly-Nonce') || '';
  const signature = req.get('X-Stitchly-Signature') || '';
  if (!timestamp || !nonce || !signature) throw new ApiError(401, 'Missing automation signature');
  if (!NONCE_REGEX.test(nonce)) throw new ApiError(401, 'Invalid automation signature');

  const ts = Number(timestamp);
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - ts) > config.maxAgeSeconds) {
    throw new ApiError(401, 'Automation request timestamp is too old or in the future');
  }

  const valid = verifyRequestSignature({
    secret: config.secret,
    timestamp,
    nonce,
    signature,
    method: req.method,
    path: req.originalUrl,
    rawBody: typeof req.rawBody === 'string' ? req.rawBody : '',
    maxAgeSeconds: config.maxAgeSeconds,
  });
  if (!valid) throw new ApiError(401, 'Invalid automation signature');

  // Replay protection: a correctly signed request can be used only once
  try {
    // Kept until the signed timestamp can no longer pass the freshness check (+1 minute margin)
    const validUntilMs = (Math.max(ts, Date.now() / 1000) + config.maxAgeSeconds + 60) * 1000;
    await AutomationNonce.create({ nonce, expiresAt: new Date(validUntilMs) });
  } catch (err) {
    if (err?.code === 11000) throw new ApiError(401, 'This automation request was already used');
    throw err;
  }
  next();
};
