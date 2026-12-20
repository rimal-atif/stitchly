import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

export const USER_ROLES = ['admin', 'customer'];

const addressSchema = new mongoose.Schema(
  {
    street: { type: String, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    province: { type: String, trim: true, default: '' },
    postalCode: { type: String, trim: true, default: '' },
    country: { type: String, trim: true, default: 'Pakistan' },
  },
  { _id: false }
);

/*
 * Communication preferences (prepared for email/WhatsApp automation; no UI or endpoint changes them yet).
 *
 *   Transactional email (order confirmations, status updates) is part of the service and is NOT a preference.
 *   marketingEmail — separate, explicit opt-in for promotional email.
 *   whatsapp       — separate, explicit opt-in for WhatsApp updates, with the number the customer confirmed.
 *                    A phone number on the account or an order is NOT consent.
 * Everything defaults to "not opted in". Existing customers are not changed; a missing block simply reads as
 * "not opted in". An opt-out is recorded with its own time, so the latest of optedInAt / optedOutAt wins.
 */
const consentFields = {
  optedIn: { type: Boolean, default: false },
  optedInAt: { type: Date },
  optedOutAt: { type: Date },
  source: { type: String, trim: true, default: '', maxlength: 40 }, // where consent was given, e.g. "checkout"
};
const marketingConsentSchema = new mongoose.Schema(consentFields, { _id: false });
const whatsappConsentSchema = new mongoose.Schema(
  { ...consentFields, phone: { type: String, trim: true, default: '', maxlength: 20 } },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [80, 'Name cannot exceed 80 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email address'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false, // never returned by queries unless explicitly requested
    },
    googleId: { type: String, select: false }, // Google's permanent user id, for accounts that use "Continue with Google"
    // A customer who ordered on WhatsApp without a website account (services/whatsappAccountService.js). `email` is then an
    // internal key nobody can log in with; `contactEmail` is the address they gave for the order e-mails.
    guest: { type: Boolean, default: undefined },
    contactEmail: { type: String, trim: true, lowercase: true, default: undefined, maxlength: 254 },
    // Guests only: they agreed that `address` and these details are offered for their next WhatsApp orders. Not set = not agreed.
    savedContact: {
      type: new mongoose.Schema({ fullName: String, phone: String, email: String, savedAt: Date }, { _id: false }),
      default: undefined,
    },
    phone: { type: String, trim: true, default: '' },
    role: { type: String, enum: USER_ROLES, default: 'customer' },
    address: { type: addressSchema, default: () => ({}) },
    communication: {
      marketingEmail: { type: marketingConsentSchema, default: () => ({}) },
      whatsapp: { type: whatsappConsentSchema, default: () => ({}) },
    },
  },
  { timestamps: true } // adds createdAt and updatedAt
);

// One account per Google user (accounts without Google are not in this index)
userSchema.index({ googleId: 1 }, { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } });

// Hash the password whenever it is created or changed
userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
});

// Compare a plain-text password with the stored hash
userSchema.methods.matchPassword = function (enteredPassword) {
  return bcrypt.compare(enteredPassword, this.password);
};

// Remove sensitive fields when converting to JSON
userSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.password;
    delete ret.googleId;
    delete ret.__v;
    return ret;
  },
});

const User = mongoose.model('User', userSchema);
export default User;
