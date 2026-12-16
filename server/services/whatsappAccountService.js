import crypto from 'node:crypto';
import SupportSession from '../models/SupportSession.js';
import User from '../models/User.js';
import WhatsAppLinkCode from '../models/WhatsAppLinkCode.js';
import { supportSettings } from '../config/support.js';
import { createRateLimiter, minutesText } from '../utils/rateLimit.js';

/*
 * Connects a WhatsApp chat to a Stitchly account.
 *
 * A phone number typed into an account or an order is never proof, so nothing is matched by number. The customer
 * logs in on the website, gets a one-time code there and sends it in the WhatsApp chat: that proves both. The code
 * works once and only for a few minutes; the connection ends by itself after some weeks, or with "disconnect".
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letters and digits that cannot be confused
const hash = (code) => crypto.createHash('sha256').update(`whatsapp-link:${code}`).digest('hex');
const CODE_RE = /\bLINK-([A-Z2-9]{4})-?([A-Z2-9]{4})\b/i;

/** The code in a message, or null. */
export const findCode = (text) => {
  const m = CODE_RE.exec(text || '');
  return m ? `${m[1]}${m[2]}`.toUpperCase() : null;
};

const codeLimiter = createRateLimiter(() => ({ limit: 10, windowMs: 60 * 60 * 1000 }), (m) => `You have asked for several codes. Please try again in ${minutesText(m)}.`);
const tries = createRateLimiter(() => ({ limit: 5, windowMs: 60 * 60 * 1000 }), () => 'Too many codes');

/** A new code for a logged-in customer; an earlier one stops working. */
export const createLinkCode = async (user) => {
  codeLimiter.hit(String(user._id));
  const raw = Array.from(crypto.randomBytes(8), (b) => ALPHABET[b % 32]).join('');
  const expiresAt = new Date(Date.now() + supportSettings().whatsapp.codeMs);
  await WhatsAppLinkCode.deleteMany({ user: user._id });
  await WhatsAppLinkCode.create({ codeHash: hash(raw), user: user._id, expiresAt });
  return { code: `LINK-${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
};

const maskEmail = (email) => String(email || '').replace(/^(.).*(@.*)$/, '$1•••$2');

// Open questions and lists that belong to the account used before
const FORGET = {
  'checkout.status': 'none', 'checkout.address': {}, 'checkout.addressSource': '', 'checkout.prompt': null, 'checkout.awaiting': '',
  cartAction: null, cartSnapshot: null, cartFocus: null, orderAction: null, orderList: null, orderFocus: null,
  reorderAction: null, reorderList: null, reorderFocus: null, focus: '', 'whatsapp.reply': null,
};

/** The chat is nobody's account any more. */
export const disconnect = async (session) => {
  await SupportSession.updateOne({ _id: session._id }, { $set: { user: null, 'whatsapp.linkedUntil': null, ...FORGET } });
  session.user = null;
};

/** The customer this chat is connected to, read again for every message; undefined when there is none. */
export const connectedCustomer = async (session) => {
  if (!session.user) return undefined;
  const user = session.whatsapp?.linkedUntil > new Date() ? await User.findById(session.user) : null;
  if (user?.role === 'customer') return user;
  await disconnect(session);
  return undefined;
};

/** Uses up a code. Returns { user, who }, null for a wrong or old code, or 'limit' after too many attempts. */
export const connectWithCode = async (session, code) => {
  try { tries.hit(String(session._id)); } catch { return 'limit'; } // counted before looking, so codes cannot be guessed
  const found = await WhatsAppLinkCode.findOneAndDelete({ codeHash: hash(code), expiresAt: { $gt: new Date() } });
  const user = found && await User.findById(found.user);
  if (user?.role !== 'customer') return null;
  if (session.user && !session.user.equals(user._id)) await disconnect(session);
  const linkedUntil = new Date(Date.now() + supportSettings().whatsapp.linkDays * 24 * 60 * 60 * 1000);
  await SupportSession.updateOne({ _id: session._id }, { $set: { user: user._id, 'whatsapp.linkedUntil': linkedUntil } });
  session.user = user._id;
  return { user, who: maskEmail(user.email) };
};
