import mongoose from 'mongoose';
import { MESSAGE_ROLES } from '../config/support.js';

/*
 * A message in a website support conversation (see SupportSession).
 *   customer  typed by the shopper (clientId makes a resent message idempotent)
 *   ai        the assistant's answer (product cards / order summaries are snapshots of real data)
 *   agent     a human reply received from Chatwoot (chatwootMessageId makes a repeated webhook harmless)
 *   system    status notices ("connecting you to our team", "resolved")
 * `forward` tracks the copy of customer and AI messages in Chatwoot (`team`: written to a person, not to the AI;
 * `mask`: an answer with personal delivery details, which is not copied).
 */
const supportMessageSchema = new mongoose.Schema(
  {
    session: { type: mongoose.Schema.Types.ObjectId, ref: 'SupportSession', required: true },
    seq: { type: Number, required: true },
    role: { type: String, enum: MESSAGE_ROLES, required: true },
    text: { type: String, default: '' },
    products: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    orders: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    productIds: { type: [String], default: undefined, select: false }, // for follow-up questions ("the first one")
    suggestions: { type: [String], default: undefined },
    handoverOffered: { type: Boolean, default: undefined },
    notice: { type: String, default: undefined },
    loginRequired: { type: Boolean, default: undefined },
    agentName: { type: String, default: undefined },
    checkout: { type: mongoose.Schema.Types.Mixed, default: undefined }, // ordering step / summary / result shown in the chat
    cart: { type: mongoose.Schema.Types.Mixed, default: undefined }, // cart / outfit card or cart question (Milestone 2)
    cartChanged: { type: Boolean, default: undefined },
    orderAction: { type: mongoose.Schema.Types.Mixed, default: undefined }, // order cancel/change card (Milestone 3)
    orderList: { type: Number, default: undefined }, // version of the order list shown ("View details" buttons)
    orderChanged: { type: Boolean, default: undefined }, // this reply cancelled or changed an order
    reorder: { type: mongoose.Schema.Types.Mixed, default: undefined }, // reorder card (Milestone 4)
    answeringAt: { type: Date, default: undefined, select: false }, // the AI is answering this customer message (one reply per message) // this reply changed the customer's cart (the website refreshes its bag)
    attachments: { type: [{ _id: false, name: String, url: String }], default: undefined },
    clientId: { type: String, default: undefined },
    chatwootMessageId: { type: Number, default: undefined },
    // WhatsApp only: is the AI's answer to this customer message still due, and the text that was sent for an answer
    answer: { type: String, enum: ['pending', 'done'], default: undefined },
    out: { type: String, default: undefined, select: false },
    personal: { type: Boolean, default: undefined }, // delivery details: never part of what the AI is shown
    replyTo: { type: Number, default: undefined }, // Chatwoot id of the customer message this answers
    forward: {
      status: { type: String, enum: ['pending', 'sent', 'dropped'], default: undefined },
      sentAt: { type: Date, default: undefined },
      must: { type: Boolean, default: undefined }, // an order was placed or changed: always told, however late
      attempts: { type: Number, default: undefined },
      team: { type: Boolean, default: undefined },
      mask: { type: String, default: undefined },
    },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

supportMessageSchema.index({ session: 1, seq: 1 }, { unique: true });
supportMessageSchema.index({ session: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });
supportMessageSchema.index({ chatwootMessageId: 1 }, { unique: true, partialFilterExpression: { chatwootMessageId: { $type: 'number' } } });
supportMessageSchema.index({ 'forward.status': 1 }, { partialFilterExpression: { 'forward.status': 'pending' } });
supportMessageSchema.index({ answer: 1 }, { partialFilterExpression: { answer: 'pending' } });
supportMessageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const SupportMessage = mongoose.model('SupportMessage', supportMessageSchema);
export default SupportMessage;
