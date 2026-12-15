import crypto from 'node:crypto';
import ApiError from '../utils/ApiError.js';
import { minutesText } from '../utils/rateLimit.js';

/*
 * Slows down password guessing on POST /api/auth/login (admins and customers share that endpoint).
 *
 *   - FAILED logins are counted in a sliding 15-minute window, per network address + e-mail (10) and per network
 *     address over all e-mails (50). Successful logins are never counted, and one clears the e-mail's count.
 *   - Nothing is ever locked permanently: the oldest attempt leaves the window after 15 minutes. Refused requests
 *     are not counted, so retrying does not extend the wait.
 *   - The e-mail limit only applies to the address the attempts came from. A stranger who keeps guessing an admin's
 *     password cannot lock the admin out from elsewhere.
 *   - Known and unknown e-mails are treated exactly the same.
 *
 * An attempt is counted BEFORE the password is checked and taken back when it succeeds, so many requests sent at
 * the same moment cannot slip past the limit. Counts are kept in memory like the other limiters (one API process);
 * a restart clears them.
 */
export const LOGIN_LIMITS = Object.freeze({ perAccount: 10, perAddress: 50, windowMs: 15 * 60e3 });
const MAX_KEYS = 5000;

// An IPv6 customer gets a whole /64 network, so its addresses count as one. (::ffff:1.2.3.4 is an IPv4 address.)
export const networkOf = (ip = '') => {
  const address = String(ip).replace(/^::ffff:(?=\d+\.)/i, '');
  if (!address.includes(':')) return address;
  const [head, tail] = address.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`;
};

export const createLoginLimiter = ({ perAccount, perAddress, windowMs } = LOGIN_LIMITS, now = () => Date.now()) => {
  const attempts = new Map(); // key -> [{ at }]
  const recent = (key) => (attempts.get(key) || []).filter((a) => now() - a.at < windowMs);
  const prune = () => {
    for (const key of attempts.keys()) if (!recent(key).length) attempts.delete(key);
  };

  return {
    /** Counts one attempt, or throws 429 when the limit is reached. @returns { succeeded, cancelled } */
    begin(ip, email) {
      const network = networkOf(ip);
      const accountKey = crypto.createHash('sha256').update(`${network}|${String(email).trim().toLowerCase()}`).digest('hex'); // no e-mails kept in memory
      const limits = [[accountKey, perAccount], [network, perAddress]];
      let waitMs = 0;
      for (const [key, limit] of limits) {
        const list = recent(key);
        if (list.length >= limit) waitMs = Math.max(waitMs, windowMs - (now() - list[list.length - limit].at));
      }
      if (waitMs > 0) {
        const error = new ApiError(429, `Too many login attempts. Please try again in ${minutesText(Math.max(1, Math.ceil(waitMs / 60000)))}.`);
        error.retryAfterSeconds = Math.ceil(waitMs / 1000);
        throw error;
      }
      if (attempts.size > MAX_KEYS) prune();
      const attempt = { at: now() };
      for (const [key] of limits) attempts.set(key, [...recent(key), attempt]);
      const takeBack = (key) => {
        const rest = recent(key).filter((a) => a !== attempt);
        if (rest.length) attempts.set(key, rest);
        else attempts.delete(key);
      };
      return {
        /** Correct password: the e-mail's count starts again; the address keeps its other failures */
        succeeded() {
          attempts.delete(accountKey);
          takeBack(network);
        },
        /** The password could not be checked (e.g. the database was unreachable): the attempt does not count */
        cancelled() {
          takeBack(accountKey);
          takeBack(network);
        },
      };
    },
  };
};

export const loginLimiter = createLoginLimiter();
