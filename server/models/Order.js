import mongoose from 'mongoose';

export const ORDER_STATUSES = ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled'];
export const PAYMENT_METHODS = ['Cash on Delivery'];
export const PAYMENT_STATUSES = ['Pending', 'Paid', 'Failed', 'Refunded'];

// Each item stores a snapshot of the product at the time of ordering,
// so later price or name changes do not alter past orders.
const orderItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true, trim: true },
    image: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 }, // unit price in PKR (from MongoDB at order time)
    size: { type: String, default: '' },
    color: { type: String, default: '' },
    quantity: { type: Number, required: true, min: [1, 'Quantity must be at least 1'] },
    lineTotal: { type: Number, required: true, min: 0 }, // price × quantity
  },
  { _id: false }
);

const deliveryAddressSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: '' },
    street: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    province: { type: String, trim: true, default: '' },
    postalCode: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

// Phase 7 — one entry per status change (orders placed before Phase 7 simply have none)
const statusHistorySchema = new mongoose.Schema(
  {
    from: { type: String, default: '' }, // '' for the first entry (order placed)
    to: { type: String, enum: ORDER_STATUSES, required: true },
    changedAt: { type: Date, default: Date.now },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    changedByName: { type: String, default: '' }, // kept even if that account is deleted later
    changedByRole: { type: String, enum: ['admin', 'customer', 'system'], default: 'admin' },
    note: { type: String, trim: true, default: '', maxlength: 300 },
  },
  { _id: false }
);

// Optional courier details added by the admin (no courier API yet)
const shippingSchema = new mongoose.Schema(
  {
    courier: { type: String, trim: true, default: '', maxlength: 80 },
    trackingNumber: { type: String, trim: true, default: '', maxlength: 80 },
    notes: { type: String, trim: true, default: '', maxlength: 500 },
    updatedAt: { type: Date },
  },
  { _id: false }
);

/*
 * Stock given back when an order is cancelled.
 * Each product line is "claimed" (pending → restored) with an atomic update BEFORE its stock is
 * increased, so a repeated or concurrent cancel request can never add the same stock twice.
 */
export const RESTOCK_STATES = ['pending', 'restored', 'skipped'];
const restockItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, default: '' },
    quantity: { type: Number, required: true, min: 1 },
    state: { type: String, enum: RESTOCK_STATES, default: 'pending' },
    note: { type: String, default: '' }, // e.g. "Product no longer exists"
    at: { type: Date },
  },
  { _id: false }
);

const restockSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['pending', 'done'], default: 'pending' },
    items: { type: [restockItemSchema], default: undefined },
    completedAt: { type: Date },
  },
  { _id: false }
);

// Milestone 3 — changes the customer made to their own order in the chat (audit trail for the team).
// Kept apart from statusHistory: a modification is not a status change and must not trigger status e-mails.
const modificationSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    byRole: { type: String, enum: ['customer', 'admin'], default: 'customer' },
    type: { type: String, enum: ['address', 'phone', 'size', 'color', 'quantity', 'remove_item'], required: true },
    summary: { type: String, trim: true, default: '', maxlength: 500 }, // "Size M → L (PG Suit)"
    totalBefore: { type: Number, min: 0 },
    totalAfter: { type: Number, min: 0 },
  },
  { _id: false }
);

// Milestone 5 — automatic order verification (services/orderVerificationService.js). Admin-only, never sent to
// customers. status: running → passed (verified, waiting for an admin) | failed (needs review) | confirmed
// (verified and confirmed automatically). runId makes the check single-flight; attempts counts the runs.
export const VERIFICATION_STATUSES = ['running', 'passed', 'failed', 'confirmed'];
const verificationSchema = new mongoose.Schema(
  {
    status: { type: String, enum: VERIFICATION_STATUSES },
    runId: { type: String, default: '' },
    trigger: { type: String, default: '' }, // order_created | admin_rerun | admin_backlog
    startedAt: { type: Date },
    checkedAt: { type: Date },
    attempts: { type: Number, default: 0 },
    checks: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // [{ key, label, ok, detail }]
    failures: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // [{ key, message, action }]
    autoConfirmed: { type: Boolean, default: false },
    autoConfirmEnabled: { type: Boolean },
    blockedBy: { type: String, default: '' }, // why a passed order was not confirmed (setting off / high-priority alert)
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    // Human-friendly reference shown to customers, e.g. STL-261128-7K3QD
    orderNumber: { type: String, required: true, unique: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    items: {
      type: [orderItemSchema],
      validate: { validator: (items) => items.length > 0, message: 'An order needs at least one item' },
    },
    subtotal: { type: Number, required: true, min: 0 },
    deliveryCharges: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 }, // PKR
    paymentMethod: { type: String, enum: PAYMENT_METHODS, default: 'Cash on Delivery' },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: 'Pending' },
    orderStatus: { type: String, enum: ORDER_STATUSES, default: 'Pending' },
    deliveryAddress: { type: deliveryAddressSchema, required: true },
    customerNotes: { type: String, trim: true, default: '', maxlength: 500 },

    // ---- Phase 7: fulfilment (all optional, so older orders stay valid) ----
    statusHistory: { type: [statusHistorySchema], default: [] },
    shipping: { type: shippingSchema },
    deliveredAt: { type: Date },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true, default: '', maxlength: 300 },
    restock: { type: restockSchema }, // only set on cancelled orders
    modifications: { type: [modificationSchema], default: undefined }, // Milestone 3 chat changes (audit)
    // Milestone 5: true when the stock was deducted atomically while the order was created (orderService)
    stockReserved: { type: Boolean },
    // Which customer e-mails this order gets (services/orderNotificationService.js): set once, never by the client.
    //   pending -> decided by the automatic verification; combined = one "received + confirmed" e-mail;
    //   separate = "received" now, "confirmed" later. Absent = existing behaviour (automatic confirmation off).
    notificationPlan: { type: String, enum: ['pending', 'separate', 'combined'] },
    verification: { type: verificationSchema },
  },
  { timestamps: true }
);

orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ orderStatus: 1, createdAt: -1 });
orderSchema.index({ createdAt: -1 });
// Automation catch-up looks at orders changed in the last hours (services/automationCatchUp.js)
orderSchema.index({ updatedAt: -1 });
orderSchema.index({ 'verification.status': 1, orderStatus: 1 });

const Order = mongoose.model('Order', orderSchema);
export default Order;
