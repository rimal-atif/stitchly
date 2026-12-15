import mongoose from 'mongoose';

/*
 * One conversation of one admin with the Admin Assistant. Completely separate from the customers' support chats
 * (SupportSession). Always read and written together with `admin`, so nobody can open another admin's conversation.
 * `expiresAt` moves forward with every message; MongoDB removes the conversation after that (ADMIN_ASSISTANT_RETENTION_DAYS).
 */
const adminChatSessionSchema = new mongoose.Schema(
  {
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, default: '', maxlength: 100 }, // the first question, with personal data masked
    lang: { type: String, enum: ['en', 'roman_ur'], default: 'en' },
    nextSeq: { type: Number, default: 1 },
    lastMessageAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

adminChatSessionSchema.index({ admin: 1, lastMessageAt: -1 });
adminChatSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AdminChatSession = mongoose.model('AdminChatSession', adminChatSessionSchema);
export default AdminChatSession;
