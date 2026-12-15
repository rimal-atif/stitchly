/*
 * Personal data in the admin chat.
 *   - What the admin types goes to Gemini only after redact(): e-mail addresses and phone numbers become placeholders
 *     ([email1], [phone1]), and the lookup arguments Gemini returns get the real value back on the server (restore).
 *   - Stored questions and answers contain masked e-mail addresses and phone numbers only.
 */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?<![\w-])(?:\+?92|0)[\s-]?3\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/g;
// Keys and tokens someone might paste by mistake: never stored, never sent
const SECRET = /\b(?:AIza[\w-]{20,}|AQ\.[\w-]{20,}|xkeysib-[\w-]{20,}|sk-[\w-]{16,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*|mongodb(?:\+srv)?:\/\/\S+)|\b(?:password|passwd|secret|api[_ ]?key|token)\s*[:=]\s*\S+/gi;

export const maskEmail = (email = '') => {
  const [name, domain] = String(email).split('@');
  return domain ? `${name.slice(0, 2)}•••@${domain}` : '';
};
const maskPhone = (phone) => `•••${phone.replace(/\D/g, '').slice(-3)}`;

export const maskPersonal = (text = '') => String(text).replace(SECRET, '[removed]').replace(EMAIL, (m) => maskEmail(m)).replace(PHONE, (m) => maskPhone(m));

/** An answer block with every text masked the same way (links and ids are left alone). */
export const maskBlock = (block) => {
  const walk = (value, key) => {
    if (['link', 'more', 'ref', 'alertRef', 'confirmationId'].includes(key)) return value;
    if (typeof value === 'string') return maskPersonal(value);
    if (Array.isArray(value)) return value.map((v) => walk(v));
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)])) : value;
  };
  return walk(block);
};

export const redact = (text = '') => {
  const values = {};
  let n = 0;
  const hide = (kind) => (value) => {
    n += 1;
    values[`[${kind}${n}]`] = value;
    return `[${kind}${n}]`;
  };
  const safe = String(text).replace(SECRET, '[removed]').replace(EMAIL, hide('email')).replace(PHONE, hide('phone'));
  const restore = (value) => (typeof value === 'string' ? Object.entries(values).reduce((s, [k, v]) => s.split(k).join(v), value) : value);
  return { text: safe, restore };
};
