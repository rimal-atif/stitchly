/*
 * Exact numbers for changes that cannot be taken lightly (a price, a stock level). A number counts only when the admin
 * wrote exactly that number: 500 is never found inside 5000, and nothing is rounded, completed or guessed.
 *
 * Understood:  5000 · 5,000 · 1,50,000 · 5k · 1.5k · 5 hazar · 5 thousand · 2 lakh · Rs 5,000/- · 5000 rupees
 * Not clear (so the admin is asked):  50,00 · 5000x · 5.5 · 05 · -5 · 5-6 · "5 hazar 500" · "sarhe 5 hazar" · "by 500" · 10%
 */
const MAX = 1e9;
const UNITS = { k: 1e3, hazar: 1e3, hazaar: 1e3, thousand: 1e3, lakh: 1e5, lac: 1e5 };
const UNIT = Object.keys(UNITS).join('|');
const ATTACHED = new RegExp(`^(\\d+(?:\\.\\d+)?)(${UNIT})$`);
const GROUPED = /^[1-9]\d{0,2}(?:,\d{3})+$|^[1-9]\d?(?:,\d{2})+,\d{3}$/;
// Words that change the meaning of the number next to them
const CHANGES_NEXT = /^(?:sarhe|saarhe|sadhe|saadhe|sawa|savaa?|paune|pone|about|around|approx\w*|almost|nearly|taqreeban|taqriban|lagbhag|taqreban|minus|-|\+|<|>)$/;
const CHANGES_BEFORE = /^(?:so|sou|sau|hundred|million|crores?|karor|percent|fee?sad|%|off)$/;
// These make it a difference ("by 10", "10 more"), which is only meant when something is increased or decreased
const DIFFERENCE_NEXT = /^by$/;
const DIFFERENCE_BEFORE = /^(?:more|less|fewer|extra|zyada|ziada|kam)$/;
const HAS_DIGIT = /\p{Nd}/u;

// One written number without its surroundings: "Rs.5,000/-" → "5,000"
const bare = (token) => token
  .replace(/^[("'“‘[]+/, '')
  .replace(/^(?:rs\.?|pkr|₨)(?=\d)/, '')
  .replace(/[)"'”’\].,!?;:]+$/, '')
  .replace(/\/[-=]$/, '')
  .replace(/(?<=\d)(?:rs|pkr|rupees?|rupay|rupaye)$/, '');

const times = (digits, unit) => {
  const n = Number(digits);
  const value = Math.round(n * UNITS[unit]);
  // "5000 hazar" is a slip, and "1.2345k" is not a whole number
  return n > 0 && n < 1000 && !/^0\d/.test(digits) && Math.abs(n * UNITS[unit] - value) < 1e-6 ? value : null;
};

/** Every number in a text: [{ value }], value null when it is not clearly one whole number */
const numbersIn = (text, relative) => {
  const t = String(text).toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  for (let i = 0; i < t.length; i += 1) {
    const word = bare(t[i]);
    if (!HAS_DIGIT.test(t[i])) {
      if (word !== 'k' && word in UNITS) found.push({ value: null }); // "paanch hazar": the amount itself is not in digits
      continue;
    }
    const at = i;
    const ended = /[.,;:!?)]$/.test(t[i]);
    const next = bare(t[i + 1] || '');
    let value = null;
    let unit = false;
    const attached = ATTACHED.exec(word);
    if (attached) {
      unit = true;
      value = times(attached[1], attached[2]);
    } else if (!ended && next in UNITS) {
      unit = true;
      if (/^\d+(?:\.\d+)?$/.test(word)) value = times(word, next);
      i += 1;
    } else if (/^(?:0|[1-9]\d*)$/.test(word)) value = Number(word);
    else if (GROUPED.test(word)) value = Number(word.replace(/,/g, ''));

    const after = t[i + 1] || '';
    const before = t[at - 1] || '';
    if (CHANGES_NEXT.test(before) || CHANGES_BEFORE.test(bare(after) || after)) value = null;
    if (!relative && (DIFFERENCE_NEXT.test(before) || DIFFERENCE_BEFORE.test(bare(after)))) value = null;
    if (unit && !/[.,;:!?)]$/.test(t[i]) && HAS_DIGIT.test(after)) value = null; // "5 hazar 500"
    found.push({ value: value !== null && value <= MAX ? value : null });
  }
  return found;
};

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The text without these names, which may contain numbers or words that mean something else */
export const without = (text, names) => names.reduce((s, name) => {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  return words.length ? s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escape).join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu'), ' | ') : s;
}, String(text));

/**
 * The one number written in a message. `ignore`: names that may contain a number themselves ("3 Piece Lawn Suit").
 * `relative`: the number is a difference, so "by 10" and "10 more" are clear.
 * @returns { value } or { problem: 'none' | 'unclear' | 'several' }
 */
export const numberIn = (message, { ignore = [], relative = false } = {}) => {
  const found = numbersIn(without(message ?? '', ignore), relative);
  if (!found.length) return { problem: 'none' };
  if (found.some((n) => n.value === null)) return { problem: 'unclear' };
  return new Set(found.map((n) => n.value)).size === 1 ? { value: found[0].value } : { problem: 'several' };
};

/** Did the admin write exactly this number, and no other? `value` may come from the AI, so it must be a real whole number. */
export const numberWasSaid = (value, message, options) => Number.isSafeInteger(value) && numberIn(message, options).value === value;
