import mongoose from 'mongoose';

/*
 * Replay protection for the n8n -> Stitchly automation API.
 *
 * Every signed request carries a random nonce. It is stored here once; a second request with the same nonce
 * is rejected, even if its signature and timestamp are still valid. Records expire shortly after the signature
 * window closes (TTL index), so the collection stays tiny. Stored in MongoDB rather than in memory so that
 * protection survives restarts and works with more than one API process.
 */
const automationNonceSchema = new mongoose.Schema({
  nonce: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
});

automationNonceSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AutomationNonce = mongoose.model('AutomationNonce', automationNonceSchema);
export default AutomationNonce;
