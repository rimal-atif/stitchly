import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { googleClientId } from '../config/googleAuth.js';
import { customerRegisteredEvent, emitEvent } from './automationEvents.js';
import { loginLimiter } from './loginLimiter.js';

/*
 * Google sign-in for customers. The browser gets an ID token from Google and sends it here; nothing else from the browser is trusted.
 *
 *   - Google's own library checks the signature, audience (our client ID), issuer and expiry.
 *   - Each token must carry a nonce that this server signed less than 30 minutes ago, and it signs in only once (replay/CSRF protection).
 *   - Accounts are found by Google's permanent user id. The e-mail address only counts when Google has verified it.
 *   - Registration here does not verify e-mail addresses, so somebody else may have registered this address before. An existing
 *     password account is therefore linked only after its password was entered once.
 *   - Admin accounts are never created, linked or signed in this way.
 */
const NONCE_MS = 30 * 60e3;
const client = new OAuth2Client();
const used = new Map(); // nonce -> when it expires

const sign = (value) => crypto.createHmac('sha256', process.env.JWT_SECRET).update(`google-nonce:${value}`).digest('base64url');

export const createNonce = (now = Date.now()) => {
  const value = `${now}.${crypto.randomBytes(16).toString('base64url')}`;
  return `${value}.${sign(value)}`;
};

const nonceIsValid = (nonce, now = Date.now()) => {
  const [at, random, signature, ...rest] = String(nonce || '').split('.');
  if (!signature || rest.length) return false;
  const expected = Buffer.from(sign(`${at}.${random}`));
  const given = Buffer.from(signature);
  const age = now - Number(at);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) && age >= 0 && age < NONCE_MS && !used.has(nonce);
};

// Returns false when another request with the same token was faster
const useNonce = (nonce, now = Date.now()) => {
  for (const [key, expires] of used) if (expires < now) used.delete(key);
  if (used.has(nonce)) return false;
  used.set(nonce, now + NONCE_MS);
  return true;
};

const failed = () => new ApiError(401, 'Google sign-in could not be verified. Please try again.');

// `expose`: the message is written for the customer (middleware/errorMiddleware.js)
const unavailable = (message) => Object.assign(new ApiError(503, message), { expose: true });

const verify = async (credential) => {
  const audience = googleClientId();
  if (!audience) throw unavailable( 'Google sign-in is not available right now. Please use your email and password.');
  if (typeof credential !== 'string' || !credential || credential.length > 5000) throw new ApiError(400, 'Google sign-in was not completed. Please try again.');
  let token;
  try {
    token = (await client.verifyIdToken({ idToken: credential, audience })).getPayload();
  } catch (error) {
    if (/Failed to retrieve verification certificates/i.test(error.message)) throw unavailable( 'Google could not be reached. Please try again in a moment.');
    throw failed();
  }
  if (!token?.sub || !nonceIsValid(token.nonce)) throw failed();
  if (token.email_verified !== true || !token.email) throw new ApiError(403, 'Please verify your email address with Google first, or use your email and password.');
  return { googleId: String(token.sub), email: token.email.trim().toLowerCase(), name: String(token.name || '').trim(), nonce: token.nonce };
};

const customerOnly = (user) => {
  if (user.role !== 'customer') throw new ApiError(403, 'Google sign-in is for customer accounts. Please log in with your email and password.');
  return user;
};

const linkRequired = (email) =>
  new ApiError(409, 'You already have an account with this email address. Enter its password once to connect Google.', { link: email });

const findOrCreate = async ({ googleId, email, name }) => {
  const linked = await User.findOne({ googleId });
  if (linked) return { user: customerOnly(linked), created: false };
  const existing = await User.findOne({ email }).select('+googleId');
  if (existing) {
    customerOnly(existing);
    if (existing.googleId) throw new ApiError(409, 'This account is connected to a different Google account. Please log in with your email and password.');
    throw linkRequired(email);
  }
  const user = await User.create({
    name: (name.length >= 2 ? name : email.split('@')[0]).slice(0, 80),
    email,
    googleId,
    password: crypto.randomBytes(32).toString('base64url'), // nobody knows it; this account signs in with Google
    role: 'customer',
  });
  return { user, created: true };
};

/** Signs in, or creates the customer account. @returns { user, created } */
export const signInWithGoogle = async (credential) => {
  const profile = await verify(credential);
  let result;
  try {
    result = await findOrCreate(profile);
  } catch (error) {
    if (error.code !== 11000) throw error;
    result = await findOrCreate(profile); // two first sign-ins at the same moment: the other one created the account
  }
  if (!useNonce(profile.nonce)) throw failed();
  if (result.created) await emitEvent(() => customerRegisteredEvent(result.user)); // the same welcome e-mail as after a normal registration
  return result;
};

/** Connects Google to an existing customer account, after its password was checked (with the same limits as the login). */
export const linkGoogle = async (credential, password, ip) => {
  const profile = await verify(credential);
  if (typeof password !== 'string' || !password || password.length > 200) throw new ApiError(400, 'Password is required', { password: 'Password is required' });
  const attempt = loginLimiter.begin(ip, profile.email);
  let user;
  let correct;
  try {
    user = await User.findOne({ email: profile.email }).select('+password');
    correct = Boolean(user) && (await user.matchPassword(password));
  } catch (error) {
    attempt.cancelled();
    throw error;
  }
  if (!correct) throw new ApiError(401, 'That password is not correct.', { password: 'That password is not correct' });
  attempt.succeeded();
  customerOnly(user);
  if (!useNonce(profile.nonce)) throw failed();
  let linked;
  try {
    linked = await User.findOneAndUpdate({ _id: user._id, role: 'customer', googleId: { $exists: false } }, { $set: { googleId: profile.googleId } }, { returnDocument: 'after' });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  if (!linked) throw new ApiError(409, 'This account or Google account is already connected. Please try "Continue with Google" again.');
  return linked;
};
