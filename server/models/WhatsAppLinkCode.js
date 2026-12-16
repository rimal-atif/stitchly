import mongoose from 'mongoose';

/*
 * A one-time code that connects a WhatsApp chat to a Stitchly account. It is shown to a logged-in customer on the
 * website and works once, for a few minutes, when it arrives in a WhatsApp chat. Only its SHA-256 hash is stored.
 */
const schema = new mongoose.Schema({
  codeHash: { type: String, required: true, unique: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  expiresAt: { type: Date, required: true },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('WhatsAppLinkCode', schema);
