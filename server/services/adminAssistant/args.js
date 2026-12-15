import { parseDate, PERIODS, resolvePeriod } from '../../utils/pakistanTime.js';

/*
 * Arguments of the read-only lookups. They come from Gemini (or the keyword rules), so they are treated like any other
 * untrusted input: every argument is declared here by type, anything undeclared or out of range rejects the whole call.
 * Values are only ever used as plain strings, whole numbers or fixed words, never as a database query.
 */
export class ToolArgumentError extends Error {}

const reject = (message) => { throw new ToolArgumentError(message); };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export const oneOf = (values, describe = '') => ({
  schema: { type: 'string', enum: values },
  describe: describe || values.join(' | '),
  read: (v, key) => {
    const found = typeof v === 'string' && values.find((x) => x.toLowerCase() === v.trim().toLowerCase());
    return found || reject(`${key} must be one of: ${values.join(', ')}`);
  },
});
export const whole = (min, max, describe = '') => ({
  schema: { type: 'integer' },
  describe: `${describe ? `${describe}, ` : ''}whole number ${min}-${max}`,
  read: (v, key) => (Number.isInteger(v) && v >= min && v <= max ? v : reject(`${key} must be a whole number from ${min} to ${max}`)),
});
export const words = (max, describe) => ({
  schema: { type: 'string' },
  describe,
  read: (v, key) => {
    if (typeof v !== 'string' || CONTROL.test(v) || v.trim().length > max) reject(`${key} must be text of at most ${max} characters`);
    return v.trim();
  },
});
const date = (describe) => ({
  schema: { type: 'string' },
  describe,
  read: (v, key) => (parseDate(v) ? String(v) : reject(`${key} must be a date like 2026-12-15`)),
});

// Every period argument is understood the same way, always in Pakistan time
export const PERIOD_ARGS = {
  period: oneOf(PERIODS, `${PERIODS.join(' | ')} (custom needs from and to)`),
  from: date('YYYY-MM-DD, with period custom'),
  to: date('YYYY-MM-DD (included), with period custom'),
};

/** Checks raw arguments against a tool's declaration. `required` names must be present. */
export const validateArgs = (tool, raw) => {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) reject('Arguments must be an object');
  const out = {};
  for (const key of Object.keys(raw)) {
    const spec = Object.hasOwn(tool.args, key) ? tool.args[key] : null;
    const value = raw[key];
    if (value === null || value === undefined || value === '') continue; // "not given"
    if (!spec) reject(`${tool.name} has no argument "${String(key).slice(0, 40)}"`);
    out[key] = spec.read(value, key);
  }
  for (const key of tool.required || []) if (!out[key]) reject(`${tool.name} needs ${key}`);
  return out;
};

/** The { key, from, to, ongoing, previous } range of period arguments. */
export const periodOf = ({ period, from, to }, fallback, now) => {
  try {
    return resolvePeriod(period || (from ? 'custom' : fallback), { from, to, now });
  } catch (err) {
    return reject(err.message);
  }
};
