import mongoose from 'mongoose';

/*
 * Chatwoot webhook deliveries already processed (X-Chatwoot-Delivery), so a retried or replayed delivery is
 * ignored. Kept for a day (TTL index); message-level duplicates are also blocked by SupportMessage.chatwootMessageId.
 */
const supportWebhookDeliverySchema = new mongoose.Schema({
  deliveryId: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
});

supportWebhookDeliverySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const SupportWebhookDelivery = mongoose.model('SupportWebhookDelivery', supportWebhookDeliverySchema);
export default SupportWebhookDelivery;
