import mongoose from 'mongoose';

/*
 * One message of an admin conversation. E-mail addresses and phone numbers are masked before a message is stored, and
 * keys or passwords someone pasted are removed (services/adminAssistant/privacy.js).
 *   calls   the read-only lookups behind an answer (name + checked arguments), so a follow-up can be understood
 *   blocks  the cards shown with the answer; the figures are those of the moment it was given
 *   refs    the records in the cards, so "the first one" can be found again
 */
const adminChatMessageSchema = new mongoose.Schema(
  {
    session: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminChatSession', required: true },
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    seq: { type: Number, required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, default: '', maxlength: 6000 },
    calls: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    blocks: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    refs: {
      type: [new mongoose.Schema({ type: { type: String, enum: ['order', 'product', 'customer'], required: true }, id: { type: String, required: true } }, { _id: false })],
      default: undefined,
    },
    notice: { type: String, default: '' }, // ai_unavailable: understood without Gemini
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

adminChatMessageSchema.index({ session: 1, seq: 1 }, { unique: true });
adminChatMessageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AdminChatMessage = mongoose.model('AdminChatMessage', adminChatMessageSchema);
export default AdminChatMessage;
