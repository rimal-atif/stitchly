/*
 * Language support for the support chat: English, informal Roman Urdu and (basic) Urdu script.
 *
 * Two layers work together:
 *   1. This file — fast, deterministic understanding of the everyday phrases Pakistani shoppers type
 *      ("ye suit add krdo", "do pieces chahiye", "nahi, rehny do", "15 hazar sy kam"). `normalize` rewrites the
 *      message into plain English keywords that the existing parsers (budget, size, colour, quantity, order
 *      intents) already understand. It ONLY helps parsing: the customer's own words are stored and shown.
 *   2. Gemini (assistantService) — reads the original message, answers in the customer's language and returns
 *      a structured intent for anything these rules do not recognise. The backend validates every action
 *      either way; neither layer can change a price, a stock figure, a customer or a product id.
 *
 * Replies written by the server (cart and ordering steps) come from `say()` in English or Roman Urdu, matching
 * the language the customer is using.
 */

// ---------- which language is the customer using? ----------

const URDU_SCRIPT = /[؀-ۿ]/;
// Words that are (almost) never English. One strong word, or two weaker ones, means Roman Urdu.
const STRONG = /\b(mujhe|mjhe|mujhy|muje|mjhy|krdo|kardo|kr\s?do|kar\s?do|karo|kro|krna|karna|kardein|kar\s?dein|chahiye|chaheye|chahye|chaiye|chahie|chahiyay|nahi|nhi|nahin|nae|haan|han\s?ji|jee|ji\s?haan|theek|thik|acha|accha|achha|dikhao|dikha\s?do|batao|btao|bata\s?do|kitna|kitne|kitni|hazar|hazaar|hzar|daal|dal\s?do|hata|hatao|htado|rehne|rehny|rehnay|rehn[ae]?\s?do|pasand|wala|wali|waly|walay|mera|meri|mere|mra|iski|iska|isko|isay|aur|koi|sasta|sasti|saste|mehnga|mehenga|abhi|sirf|rakhna|rakho|bana\s?do|bna\s?do|banao|kapr[ae]y?|jora|joda|shadi|shaadi|kya|kyun|kaise|kahan|lekin|bhi|wapis|nikal|hatado|barha|barhao|ghata|zyada|kam\s?kar|hain|hai\b|tha\b|thi\b|hoon|hun\b|aap|ap\s?ka|apka|shukriya|dusra|doosra|dusri|pehla|pehli|teesra|aakhri|kahan|kahaan|kidhar|kab|pohancha|pohncha|pahuncha|pohanch|pichla|pichle|pichli|krwana|karwana|krwani|karwani|rok|dobara|dubara|sardi|sardiyon|garmi|garmiyon|wohi|wahi|dafa|phir)\b/i;

export const detectLanguage = (text = '') => {
  if (URDU_SCRIPT.test(text)) return 'ur';
  const t = ` ${String(text).toLowerCase()} `;
  const hits = (t.match(new RegExp(STRONG.source, 'gi')) || []).length;
  return hits >= 1 ? 'roman_ur' : 'en';
};

/** The language to answer in: this message's, or the conversation's when the message is neutral ("M", "2"). */
export const replyLanguage = (text, previous = 'en') => {
  const words = String(text).trim().split(/\s+/);
  const neutral = words.length <= 2 && !STRONG.test(text) && !URDU_SCRIPT.test(text);
  if (neutral) return previous || 'en';
  const lang = detectLanguage(text);
  return lang === 'ur' ? 'roman_ur' : lang; // server templates exist in English and Roman Urdu
};

// ---------- Roman Urdu / Urdu → English keywords (for parsing only) ----------

const NUM_WORDS = { ek: 'one', aik: 'one', do: 'two', teen: 'three', tin: 'three', char: 'four', chaar: 'four', panch: 'five', paanch: 'five', chay: 'six', chhe: 'six', saat: 'seven', aath: 'eight', nau: 'nine', das: 'ten' };
const COUNT_NOUN = String.raw`(?:pieces?|pcs|piece|suits?|dresses?|items?|kurt[ai]s?|kameez|shirts?|sets?|jor[ae]y?|dupatt[ae]s?|bags?|units?)`;

const RULES = [
  // Urdu script — the most common words
  [/دوبارہ|پھر سے/g, ' again '], [/پچھلا|پچھلی|پچھلے/g, ' previous '], [/وہی/g, ' same '], [/خریدا|خریدی|خریدے/g, ' bought '],
  [/کہاں|کدھر/g, ' where '], // before ہاں (yes), which is part of کہاں
  [/ہاں|جی ہاں/g, ' yes '], [/نہیں|نہی/g, ' no '], [/کارٹ|ٹوکری/g, ' cart '], [/شامل|ڈال/g, ' add '], [/ہٹا|نکال/g, ' remove '],
  [/دکھاؤ|دکھائیں|دکھا/g, ' show '], [/کتنا|کتنے|کتنی/g, ' how much '], [/ہزار/g, ' thousand '], [/آرڈر/g, ' order '], [/سائز/g, ' size '],
  [/مجھے/g, ' i '], [/کب/g, ' when '], [/منسوخ|کینسل/g, ' cancel '], [/پتہ|ایڈریس/g, ' address '], [/میرا|میری|میرے/g, ' my '], [/حالت|اسٹیٹس/g, ' status '], [/چاہیے|چاہئے/g, ' want '], [/یہ/g, ' this '], [/شادی/g, ' wedding '], [/سستا|سستی/g, ' cheaper '],

  // budgets: "15 hazar sy kam", "20 hazar ke andar", "10k tak" → "under 15 thousand"
  [/(\d[\d,]*(?:\.\d+)?)\s*(k\b|hazar|hazaar|hzar|thousand|lakh|lac)?\s*(?:rs|rupay|rupees?|rupy)?\s*(?:se|sy|say|sey)\s*(?:kam|neechay|neeche|nichy|kum)\b/gi, (m, n, u) => ` under ${n} ${unit(u)} `],
  [/(\d[\d,]*(?:\.\d+)?)\s*(k\b|hazar|hazaar|hzar|thousand|lakh|lac)?\s*(?:rs|rupay|rupees?)?\s*(?:ke|k|kay|key)\s*(?:andar|under|ander|bheetar)\b/gi, (m, n, u) => ` under ${n} ${unit(u)} `],
  [/(\d[\d,]*(?:\.\d+)?)\s*(k\b|hazar|hazaar|hzar|thousand|lakh|lac)?\s*(?:rs|rupay|rupees?)?\s*tak\b/gi, (m, n, u) => ` under ${n} ${unit(u)} `],
  [/\b(hazar|hazaar|hzar)\b/gi, ' thousand '],

  [/\b(?:ghata|ghatao|ghata\s?do|kam\s+(?:kar|kr|karo|kro|krdo|kardo))\b/gi, ' decrease '],
  [/\b(?:cart|bag|tokri|basket)\s+(?:mein|me|main|mai|mn)\b/gi, (m) => `${m.split(/\s+/)[0]} in`],
  // reorder (Milestone 4) — before "pichla" → previous
  [/\b(?:pichli|pichle|pichla|pichhli|pichlay|previous|last)\s+(?:dafa|dafaa|daffa|bar|baar|martaba|time)\b/gi, ' last time '],
  [/\b(?:dobara|dobaara|dubara|dubaara|dobra|phir\s+se|phir\s+say|phirse|phr\s+se)\b/gi, ' again '],
  [/\b(?:wohi|wohee|wahi|wuhi|vohi|yehi|yahi)\b/gi, ' same '],
  [/\b(?:liya|liye|lia|li|kharida|kharidi|kharide|khareeda|khareedi|mangwaya|mangwaya)\s+(?:tha|thay|the|thi|thein)\b/gi, ' bought '],
  [/\b(?:kharida|kharidi|kharide|khareeda)\b/gi, ' bought '],
  [/\b(?:order|orders)\s+(?:kiya|kia|kiye|kie|kiay)\s+(?:tha|thay|the|thi)\b/gi, ' ordered '],
  [/\b(?:maine|mainay|meine|mene|mainey)\b/gi, ' i '],
  [/\bpehle\b(?=\s+(?:kya|kia|what))/gi, ' before '],
  [/\bkya\s+kya\b/gi, ' what '],
  [/\b(?:thay|tha|thi)\b/gi, ' '],
  [/\bjo\b/gi, ' '],
  [/\bkoi\s+(?=similar|option)/gi, ' any '],
  // order tracking / cancellation / changes (Milestone 3)
  [/\b(?:kahan|kahaan|kidhar|kidr)\b/gi, ' where '], [/\bkab\b/gi, ' when '],
  [/\b(?:pohancha|pohncha|pahuncha|pohanch\w*|pahunch\w*|puhancha)\b/gi, ' arrived '],
  [/\bdeliver\s+(?:hoga|hogi|ho\s+ga|ho\s+jayega|hoga\?)/gi, ' will deliver '],
  [/\b(?:dispatch|ship)\s+(?:hua|huwa|ho\s+gaya|hogaya|ho\s+gya|kiya|kia)\b/gi, ' dispatched '],
  [/\b(?:pichla|pichle|pichli|pichlay|purana|purane)\b/gi, ' previous '],
  [/\b(?:rok|roko|rok\s?do|rokdo|rok\s?dein)\b/gi, ' cancel '],
  [/\b(?:krwana|karwana|krwani|karwani|krwa|karwa|krwao|karwao)\b/gi, ' '],
  [/\bconfirm\s+(?:kar|kr)\w*/gi, ' confirm '],
  // ordering phrases (Milestone 1 checkout): "ye order kar do", "order karna hai"
  [/\border\s+(?:karna|krna|karni|krni|dena|deni)\s+(?:hai|he|h|hy|chahti|chahta)\b/gi, ' want to order '],
  [/\border\s+(?:kar|kr)\s?(?:do|dein|den|dijiye)\b|\border\s+(?:krdo|kardo|kardein|karwa\s?do|krwa\s?do|place\s+kr\w*)\b/gi, ' order it '],
  // "kar do / krdo / kardein / karo / kijiye" are just "please do": dropped, the verb before them carries the meaning
  [/\b(?:kar|kr|ker)\s?(?:do|dein|den|dijiye|dijye|dena|de)\b|\b(?:krdo|kardo|krdein|kardein|krden|karden|krdijiye|karo|kro|krein|karein|kijiye|kariye|karna|krna|karni|krni)\b/gi, ' '],

  // cart verbs
  [/\b(?:daal|dal|daalo|dalo|daldo|daaldo|dal\s?do|daal\s?do|shamil|shaamil|add\s?kr|ad)\b/gi, ' add '],
  [/\b(?:hata|hatao|htao|hatado|htado|hata\s?do|nikal|nikaal|nikalo|nikal\s?do|delete)\b/gi, ' remove '],
  [/\b(?:dikhao|dikhaao|dikha\s?do|dikhado|dikhaein|dikhayein|dikha|dekhna|dekhao)\b/gi, ' show '],
  [/\b(?:batao|btao|bata\s?do|batado|bataein|bata|btado)\b/gi, ' tell '],
  [/\b(?:barha|barhao|barha\s?do|bdha|badha|badhao|zyada|ziada|zayada)\b/gi, ' increase '],
  [/\b(?:rakhna|rakho|rakh\s?do|rakhdo|rakhein|rakh)\b/gi, ' keep '],
  [/\b(?:badal|badlo|badal\s?do|tabdeel|change\s?kr)\b/gi, ' change '],
  [/\b(?:bana|bna|banao|bnao|bana\s?do|bna\s?do|banado)\b/gi, ' make '],
  [/\b(?:suggest\s?kr|suggest\s?karo|suggest\s?kro)\b/gi, ' suggest '],

  // yes / no / cancel / not now
  [/\b(?:nahi|nhi|nahin|nai|nae|nehi|na)\s+(?:rehne|rehny|rehnay|rhne|rehn[ae]?)\s+do\b|\b(?:rehne|rehny|rehnay|rhne|rhny)\s+do\b|\b(?:chhoro|choro|chodo|chhodo|chor\s?do)\b/gi, ' no cancel '],
  [/\babhi\s+(?:nahi|nhi|nai|nahin)\b|\b(?:nahi|nhi|nai|nahin)\s+abhi\b/gi, ' not now '],
  [/\b(?:pasand\s+(?:nahi|nhi|nai|nahin)\s*(?:aya|ayi|aaya|hai|hua)?)\b/gi, ' dislike '],
  [/\b(?:nahi|nhi|nahin|nai|nae|nehi)\b/gi, ' no '],
  [/\b(?:haan|haa|han|haanji|han\s?ji|ji\s?haan|jee|g|ji)\b/gi, ' yes '],
  [/\b(?:theek|thik|thek|teek)\s+(?:hai|he|h|hy)\b/gi, ' ok '],
  [/\b(?:pakka|bilkul|zaroor|zarur)\b/gi, ' sure '],
  [/\b(?:chahiye|chaheye|chahye|chaiye|chahie|chahiyay|chahiey|chaahiye)\b/gi, ' want '],

  // pointing and positions
  [/\b(?:ye|yeh|yah|is|isko|iski|iska|iske|isay|isse|issi)\b/gi, ' this '],
  [/\b(?:wo|woh|us|usko|uski|uska)\b/gi, ' that '],
  [/\b(?:wala|wali|waly|walay|wale|waali|waala)\b/gi, ' one '],
  [/\b(?:pehla|pehli|pehle|pehlay|pahla)\b/gi, ' first '], [/\b(?:dusra|doosra|dusri|doosri|dosra|dusre)\b/gi, ' second '],
  [/\b(?:teesra|teesri|tisra|tesra)\b/gi, ' third '], [/\b(?:chautha|chothi|chotha)\b/gi, ' fourth '], [/\b(?:aakhri|akhri|last\s?wala)\b/gi, ' last '],

  // amounts and questions
  [/\b(?:kitna|kitne|kitni|ktna|ktne)\b/gi, ' how much '],
  [/\b(?:mera|meri|mere|mra|mri|mre|apna|apni)\b/gi, ' my '],
  [/\b(?:mujhe|mjhe|mujhy|muje|mjhy|main|mein\s+(?=chahti|chahta)|hum|humein)\b/gi, ' i '],
  [/\b(?:sasta|sasti|saste|sastay)\b/gi, ' cheaper '], [/\b(?:mehnga|mehenga|mehngi|mehngay)\b/gi, ' expensive '],
  [/\b(?:koi\s+aur|kuch\s+aur|aur\s+(?:dikhao|show)|doosra\s+option)\b/gi, ' another '],
  [/\b(?:pasand)\b/gi, ' like '], [/\b(?:acha|accha|achha|achchha|pyara|pyari|khoobsurat)\b/gi, ' nice '],
  [/\b(?:available|mil\s+(?:jaye|jayega|sakta)|stock\s+mein)\b/gi, ' available '],
  [/\b(?:sirf|bas|only)\b/gi, ' only '],
  [/\b(?:kapr[ae]y?|kapde|jora|joda|jorra)\b/gi, ' suit '],
  [/\b(?:sardi|sardiyon|sardiyo|sardion|sardiyan|thand|thandi|garam\s+(?=kapr|kapde|suit|jor|libas|cheez))\b/gi, ' winter '], [/\b(?:garmi|garmiyon|garmiyo|garmion|garmiyan)\b/gi, ' summer '],
  [/\b(?:shadi|shaadi|barat|baraat|walima|mehndi|nikah)\b/gi, ' wedding '], [/\b(?:dawat|daawat)\b/gi, ' party '],
  [/\b(?:poora|pura|complete|mukammal)\s+outfit\b/gi, ' complete outfit '],
  [/\b(?:ke\s+sath|ke\s+saath|k\s+sath|sath|saath)\b/gi, ' with '],
  [/\b(?:matching)\b/gi, ' matching '],
  [/\b(?:delivery\s+charges?|delivery\s+fee|shipping\s+charges?)\b/gi, ' delivery charges '],
  [/\b(?:size)\s+(?:ka|ki|ke)\b/gi, ' size '],
  [/\b(?:kya\s+kya|kya)\b/gi, ' what '],
  [/\b(?:ka|ki|ke|ko|se|sy|say|par|pe|tou|bhi|hai|hain|hy|ho|hon|raha|rahi|rahe|ban|liye|lye|wa|gaya|gayi|hua|huwa)\b/gi, ' '],
];
function unit(u) {
  if (!u) return '';
  if (/^k$/i.test(u) || /haz|hzar|thousand/i.test(u)) return 'thousand';
  return 'lakh';
}

// numbers written as words before a count noun: "do pieces", "teen suits", "do black suits"
const numberWords = (text) =>
  text.replace(new RegExp(String.raw`\b(ek|aik|do|teen|tin|char|chaar|panch|paanch|chay|chhe|saat|aath|nau|das)\b(?=\s+(?:\w+\s+)?${COUNT_NOUN}\b)`, 'gi'), (w) => NUM_WORDS[w.toLowerCase()]);

/** English keywords for parsing. English text passes through almost unchanged. */
export const normalize = (text = '') => {
  let t = ` ${String(text)} `;
  t = numberWords(t);
  // a bare "do" / "ek" answering a quantity question ("do", "ek hi")
  t = t.replace(/^\s*(ek|aik|do|teen|char|chaar|panch|paanch)\s*(?:hi|he)?\s*$/i, (m, w) => ` ${NUM_WORDS[w.toLowerCase()]} `);
  for (const [re, to] of RULES) t = t.replace(re, to);
  t = t
    .replace(/\b(add|remove|show|tell|increase|decrease|keep|change|make|cancel|suggest)\s+do\b/gi, '$1') // "daal do", "bana do"
    .replace(/\b(?:ek|aik)\b/gi, 'one')
    .replace(/\b(teen|chaar|paanch)\b/gi, (w) => NUM_WORDS[w.toLowerCase()])
    .replace(/\b(?:mein|mai|mn)\b/gi, 'in')
    .replace(/\s+([,.?!])/g, '$1');
  return t.replace(/\s+/g, ' ').trim();
};

// ---------- replies written by the server ----------

const fmt = (n) => `Rs ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`;
const list = (items, lang) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${lang === 'roman_ur' ? 'aur' : 'and'} ${items.at(-1)}`);

const MESSAGES = {
  // ---- cart ----
  cartLogin: {
    en: () => 'To use your cart, please log in (or create a free account). I have kept your choice — after logging in, open this chat and tap "Continue".',
    roman_ur: () => 'Cart use karne ke liye pehle login kar lein (ya free account bana lein). Aap ki choice save hai — login ke baad yahan "Continue" dabayein.',
  },
  whichProduct: {
    en: () => 'Which piece would you like to add? Tell me its name, or ask me for suggestions and tap "Add to cart" on the one you like.',
    roman_ur: () => 'Kaunsa piece add karna hai? Naam bata dein, ya suggestions mangwa kar pasand wale par "Add to cart" dabayein.',
  },
  chooseFromMatches: {
    en: ({ n }) => `I found ${n} pieces that match. Which one should I add? Tap "Add to cart" on your choice.`,
    roman_ur: ({ n }) => `${n} pieces match kar rahe hain. Kaunsa add karun? Apni pasand par "Add to cart" dabayein.`,
  },
  productGone: {
    en: () => 'Sorry — that product is no longer available, so I can\'t add it. Shall I suggest something similar?',
    roman_ur: () => 'Maazrat — ye product ab available nahi hai, is liye add nahi ho sakta. Kuch milta julta dikhaun?',
  },
  soldOut: {
    en: ({ name }) => `Sorry — ${name} is sold out right now, so I can't add it.`,
    roman_ur: ({ name }) => `Maazrat — ${name} abhi sold out hai, is liye add nahi ho sakta.`,
  },
  askSize: {
    en: ({ name, sizes }) => `Lovely choice! Which size would you like for ${name}? Available: ${sizes.join(', ')}.`,
    roman_ur: ({ name, sizes }) => `Bilkul! ${name} ka size select kar dein. Available sizes: ${sizes.join(', ')}.`,
  },
  askColor: {
    en: ({ name, colors }) => `Which colour would you like for ${name}? Available: ${colors.join(', ')}.`,
    roman_ur: ({ name, colors }) => `${name} ka colour bata dein. Available colours: ${colors.join(', ')}.`,
  },
  badSize: {
    en: ({ size, sizes }) => `Size ${size} isn't available for this piece — available sizes are ${sizes.join(', ')}.`,
    roman_ur: ({ size, sizes }) => `Size ${size} is piece mein available nahi hai — available sizes: ${sizes.join(', ')}.`,
  },
  badColor: {
    en: ({ colors }) => `That colour isn't available — available colours are ${colors.join(', ')}.`,
    roman_ur: ({ colors }) => `Ye colour available nahi hai — available colours: ${colors.join(', ')}.`,
  },
  added: {
    en: ({ qty, name, variant, total }) => `Done! Added ${qty} × ${name}${variant ? ` (${variant})` : ''} to your cart. Your cart total is now ${fmt(total)}.`,
    roman_ur: ({ qty, name, variant, total }) => `Done! ${qty} × ${name}${variant ? ` (${variant})` : ''} aap ke cart mein add ho gaya. Ab cart total ${fmt(total)} hai.`,
  },
  addedMany: {
    en: ({ n, total }) => `Done! Added all ${n} pieces to your cart. Your cart total is now ${fmt(total)}.`,
    roman_ur: ({ n, total }) => `Done! Saare ${n} pieces cart mein add ho gaye. Ab cart total ${fmt(total)} hai.`,
  },
  removed: {
    en: ({ name }) => `Removed ${name} from your cart.`,
    roman_ur: ({ name }) => `${name} cart se hata diya.`,
  },
  qtyUpdated: {
    en: ({ name, qty }) => `Updated — ${name} is now quantity ${qty}.`,
    roman_ur: ({ name, qty }) => `Ho gaya — ${name} ki quantity ab ${qty} hai.`,
  },
  qtySame: {
    en: ({ name, qty }) => `${name} is already quantity ${qty} — nothing changed.`,
    roman_ur: ({ name, qty }) => `${name} ki quantity pehle se ${qty} hai — kuch change nahi kiya.`,
  },
  variantUpdated: {
    en: ({ name, variant }) => `Updated — ${name} is now ${variant}.`,
    roman_ur: ({ name, variant }) => `Ho gaya — ${name} ab ${variant} hai.`,
  },
  variantSame: {
    en: ({ name }) => `${name} already has that selection — nothing changed.`,
    roman_ur: ({ name }) => `${name} mein pehle se yahi selection hai — kuch change nahi kiya.`,
  },
  stockLimit: {
    en: ({ max }) => (max > 0 ? `Sorry, only ${max} can be in your cart for this piece (stock limit). Nothing was changed.` : 'Sorry, there is no more stock for this piece. Nothing was changed.'),
    roman_ur: ({ max }) => (max > 0 ? `Maazrat, is piece ke sirf ${max} cart mein ho sakte hain (stock limit). Kuch change nahi kiya.` : 'Maazrat, is piece ka aur stock nahi hai. Kuch change nahi kiya.'),
  },
  lineLimit: {
    en: ({ max }) => `You can have up to ${max} of one item in your cart. Nothing was changed.`,
    roman_ur: ({ max }) => `Ek item ke zyada se zyada ${max} cart mein ho sakte hain. Kuch change nahi kiya.`,
  },
  notInCart: {
    en: () => 'I couldn\'t find that item in your cart. Here is what your cart has now:',
    roman_ur: () => 'Ye item aap ke cart mein nahi mila. Abhi aap ke cart mein ye hai:',
  },
  emptyCart: {
    en: () => 'Your cart is empty. Tell me what you\'re looking for and I\'ll help you find something!',
    roman_ur: () => 'Aap ka cart khali hai. Bataein kya dhoond rahe hain, main help karti hoon!',
  },
  cartView: {
    en: ({ count, total, fee }) => `Your cart has ${count} ${count === 1 ? 'piece' : 'pieces'}. Total ${fmt(total)}${fee ? ` including ${fmt(fee)} delivery` : ' (free delivery)'}, Cash on Delivery.`,
    roman_ur: ({ count, total, fee }) => `Aap ke cart mein ${count} ${count === 1 ? 'piece' : 'pieces'} hain. Total ${fmt(total)}${fee ? ` (${fmt(fee)} delivery shamil)` : ' (delivery free)'}, Cash on Delivery.`,
  },
  cartIssues: {
    en: () => 'Some items need attention (stock or availability changed) — see the notes in the cart.',
    roman_ur: () => 'Kuch items mein masla hai (stock ya availability change hui) — cart mein notes dekh lein.',
  },
  whichItem: {
    en: ({ action }) => `Which item should I ${action}? Tap one:`,
    roman_ur: ({ action }) => `Kaunsa item ${action}? Ek select kar dein:`,
  },
  whichItemAction: { en: { remove: 'remove', quantity: 'update', variant: 'change' }, roman_ur: { remove: 'hatana hai', quantity: 'update karna hai', variant: 'change karna hai' } },
  askQty: {
    en: ({ name }) => `How many of ${name} would you like?`,
    roman_ur: ({ name }) => `${name} ki quantity kitni rakhni hai?`,
  },
  askNewSize: {
    en: ({ name, sizes }) => `Which size should ${name} be? Available: ${sizes.join(', ')}.`,
    roman_ur: ({ name, sizes }) => `${name} ka size kaunsa karna hai? Available: ${sizes.join(', ')}.`,
  },
  confirmClear: {
    en: ({ count }) => `Remove all ${count} ${count === 1 ? 'piece' : 'pieces'} from your cart? This can't be undone.`,
    roman_ur: ({ count }) => `Cart se saare ${count} pieces hata dun? Ye wapis nahi hoga.`,
  },
  cleared: { en: () => 'Your cart is now empty.', roman_ur: () => 'Aap ka cart ab khali hai.' },
  cancelled: { en: () => 'No problem — I haven\'t changed anything.', roman_ur: () => 'Theek hai — main ne kuch change nahi kiya.' },
  expired: {
    en: () => 'That request has expired, so I haven\'t changed anything. Tell me again what you\'d like to do.',
    roman_ur: () => 'Ye request purani ho gayi, is liye kuch change nahi kiya. Dobara bata dein kya karna hai.',
  },
  staleButton: { en: () => 'That option is no longer current — here is the latest.', roman_ur: () => 'Ye option ab purana hai — ye latest hai.' },
  failed: {
    en: () => 'Sorry — I couldn\'t update your cart because of a technical problem. Nothing was changed; please try again.',
    roman_ur: () => 'Maazrat — technical masle ki wajah se cart update nahi ho saka. Kuch change nahi hua; dobara try karein.',
  },
  interest: {
    en: ({ name }) => `Glad you like ${name}! Would you like me to add it to your cart?`,
    roman_ur: ({ name }) => `Shukriya, ${name} pasand aaya! Kya cart mein add kar dun?`,
  },
  dislike: {
    en: () => 'No problem! Here are some other options:',
    roman_ur: () => 'Koi baat nahi! Ye kuch aur options hain:',
  },
  notNow: {
    en: () => 'Sure — I won\'t start an order. Your cart stays as it is.',
    roman_ur: () => 'Theek hai — order start nahi kar rahi. Aap ka cart waise hi hai.',
  },
  checkoutCart: {
    en: ({ total }) => `Your cart total is ${fmt(total)}. Tap "Go to checkout" to place the order for your whole cart on the checkout page.`,
    roman_ur: ({ total }) => `Aap ka cart total ${fmt(total)} hai. Poore cart ka order dene ke liye "Go to checkout" dabayein.`,
  },
  delivery: {
    en: ({ fee, freeAbove }) => `Delivery is ${fmt(fee)} per order${freeAbove ? `, and free on orders of ${fmt(freeAbove)} or more` : ''}. Payment is Cash on Delivery.`,
    roman_ur: ({ fee, freeAbove }) => `Delivery charges ${fmt(fee)} per order hain${freeAbove ? `, aur ${fmt(freeAbove)} ya us se zyada ke order par delivery free hai` : ''}. Payment Cash on Delivery hai.`,
  },
  // ---- orders (Milestone 3) ----
  orderLogin: {
    en: () => 'I can check and change your orders once you are logged in — order details are only shown to the account that placed them. Please log in, then ask me again.',
    roman_ur: () => 'Orders dekhne ya change karne ke liye pehle login kar lein — order details sirf usi account ko dikhayi jati hain jis ne order kiya. Login kar ke dobara poochein.',
  },
  orderNotFound: {
    en: ({ number }) => `I couldn't find order ${number} on your account. Please check the number.`,
    roman_ur: ({ number }) => `Aap ke account par order ${number} nahi mila. Number dobara check kar lein.`,
  },
  noOrders: { en: () => 'You don\'t have any orders on this account yet.', roman_ur: () => 'Is account par abhi koi order nahi hai.' },
  noOpenOrders: {
    en: () => 'You have no order that is still in progress — your orders are already delivered or cancelled.',
    roman_ur: () => 'Aap ka koi order abhi process mein nahi hai — orders deliver ya cancel ho chuke hain.',
  },
  whichOrder: { en: () => 'Which order do you mean? Tap one:', roman_ur: () => 'Kaunsa order? Ek select kar dein:' },
  cancelAsk: {
    en: ({ number }) => `You are asking to cancel order ${number}. Nothing has been cancelled yet — do you confirm the cancellation?`,
    roman_ur: ({ number }) => `Aap order ${number} cancel karne ki request kar rahe hain. Abhi kuch cancel nahi hua — kya aap confirm karte hain?`,
  },
  cancelClarify: {
    en: ({ number }) => `Just to be sure: should I cancel order ${number}? Please tap "Yes, cancel order" or "Keep my order".`,
    roman_ur: ({ number }) => `Sirf confirm karne ke liye: kya order ${number} cancel karna hai? "Yes, cancel order" ya "Keep my order" dabayein.`,
  },
  cancelDone: {
    en: ({ number }) => `Your order ${number} has been cancelled. Nothing will be delivered or charged, and you'll receive a confirmation email.`,
    roman_ur: ({ number }) => `Aap ka order ${number} cancel ho gaya hai. Na kuch deliver hoga na koi charge — confirmation email aa jayegi.`,
  },
  cancelAlready: { en: ({ number }) => `Order ${number} is already cancelled — nothing else was changed.`, roman_ur: ({ number }) => `Order ${number} pehle hi cancel ho chuka hai — kuch aur change nahi kiya.` },
  cancelKept: { en: ({ number }) => `No problem — order ${number} has NOT been cancelled.`, roman_ur: ({ number }) => `Theek hai — order ${number} cancel NAHI kiya.` },
  cancelNegated: { en: () => 'Okay — I won\'t cancel anything.', roman_ur: () => 'Theek hai — main kuch cancel nahi kar rahi.' },
  notCancellable: {
    en: ({ number, reason }) => ({
      shipped: `Order ${number} has already been shipped, so it can't be cancelled here.`,
      delivered: `Order ${number} has already been delivered, so it can't be cancelled.`,
      preparing: `Order ${number} is already being prepared, so it can't be cancelled automatically.`,
      payment: `Order ${number} can't be cancelled automatically because of its payment status.`,
    }[reason] || `Order ${number} can't be cancelled automatically.`) + ' Our team can look at it for you — tap "Talk to our team".',
    roman_ur: ({ number, reason }) => ({
      shipped: `Order ${number} ship ho chuka hai, is liye yahan se cancel nahi ho sakta.`,
      delivered: `Order ${number} deliver ho chuka hai, is liye cancel nahi ho sakta.`,
      preparing: `Order ${number} tayyar ho raha hai, is liye automatically cancel nahi ho sakta.`,
      payment: `Order ${number} payment status ki wajah se automatically cancel nahi ho sakta.`,
    }[reason] || `Order ${number} automatically cancel nahi ho sakta.`) + ' Hamari team help kar sakti hai — "Talk to our team" dabayein.',
  },
  notModifiable: {
    en: ({ number, status, what }) => `Order ${number} is ${status}, so its ${what} can't be changed automatically. Our team can help — tap "Talk to our team".`,
    roman_ur: ({ number, status, what }) => `Order ${number} ${status} hai, is liye ${what} automatically change nahi ho sakta. Hamari team help kar sakti hai — "Talk to our team" dabayein.`,
  },
  askStreet: {
    en: ({ number }) => `Sure — please type the new delivery address for order ${number} (house, street and area).`,
    roman_ur: ({ number }) => `Zaroor — order ${number} ka naya delivery address likh dein (ghar, gali aur area).`,
  },
  askCity: { en: ({ city }) => `Which city?${city ? ` Tap "${city}" if it stays the same.` : ''}`, roman_ur: ({ city }) => `City kaunsi hai?${city ? ` Same ho to "${city}" dabayein.` : ''}` },
  askPhone: {
    en: ({ number }) => `Please type the new contact number for order ${number} (e.g. 0300 1234567).`,
    roman_ur: ({ number }) => `Order ${number} ke liye naya contact number likh dein (jaise 0300 1234567).`,
  },
  askItem: { en: () => 'Which item of the order do you want to change? Tap one:', roman_ur: () => 'Order ka kaunsa item change karna hai? Ek select kar dein:' },
  askOrderSize: { en: ({ name, sizes }) => `Which size should ${name} be? Available: ${sizes.join(', ')}.`, roman_ur: ({ name, sizes }) => `${name} ka kaunsa size karna hai? Available: ${sizes.join(', ')}.` },
  askOrderColor: { en: ({ name, colors }) => `Which colour should ${name} be? Available: ${colors.join(', ')}.`, roman_ur: ({ name, colors }) => `${name} ka kaunsa colour karna hai? Available: ${colors.join(', ')}.` },
  askOrderQty: { en: ({ name }) => `How many of ${name} would you like in the order?`, roman_ur: ({ name }) => `Order mein ${name} kitne chahiye?` },
  askWhatChange: {
    en: ({ number }) => `What would you like to change in order ${number}? You can change the delivery address or contact number${'{items}'}.`,
    roman_ur: ({ number }) => `Order ${number} mein kya change karna hai? Delivery address ya contact number${'{items}'} change ho sakta hai.`,
  },
  modifyAsk: {
    en: ({ number, diff }) => `Here is the change for order ${number}. Nothing has been changed yet — please confirm.${diff}`,
    roman_ur: ({ number, diff }) => `Order ${number} ki ye change hai. Abhi kuch change nahi hua — confirm kar dein.${diff}`,
  },
  modifyDone: {
    en: ({ number, total }) => `Done — order ${number} has been updated. The total to pay on delivery is ${fmt(total)}.`,
    roman_ur: ({ number, total }) => `Ho gaya — order ${number} update ho gaya. Delivery par pay karne ka total ${fmt(total)} hai.`,
  },
  modifyKept: { en: ({ number }) => `No problem — order ${number} has not been changed.`, roman_ur: ({ number }) => `Theek hai — order ${number} mein kuch change nahi kiya.` },
  modifyChanged: {
    en: () => 'This order changed since you saw the summary (for example its status, stock or price), so nothing was applied. Here is the current order.',
    roman_ur: () => 'Summary dikhane ke baad order mein kuch change hua (status, stock ya price), is liye kuch apply nahi kiya. Ye current order hai.',
  },
  orderActionFailed: {
    en: () => 'Sorry — I couldn\'t update your order because of a technical problem. Nothing was changed; please try again or talk to our team.',
    roman_ur: () => 'Maazrat — technical masle ki wajah se order update nahi ho saka. Kuch change nahi hua; dobara try karein ya team se baat karein.',
  },
  orderLimit: {
    en: () => 'You have changed orders several times in a short while. Please wait a little, or talk to our team.',
    roman_ur: () => 'Aap ne thore waqt mein kai dafa order change kiya hai. Thora intezar karein, ya team se baat karein.',
  },
  // ---- reorder (Milestone 4) ----
  reorderLogin: {
    en: () => 'To see what you bought before and add it to your bag, please log in first — purchase history is only shown to the account that placed the orders.',
    roman_ur: () => 'Pehle ki purchases dekhne aur bag mein add karne ke liye pehle login kar lein — purchase history sirf usi account ko dikhayi jati hai.',
  },
  noPurchases: { en: () => 'I couldn\'t find any earlier purchases on this account yet.', roman_ur: () => 'Is account par abhi koi pichli purchase nahi mili.' },
  historyIntro: {
    en: ({ n }) => `Here ${n === 1 ? 'is your recent order' : `are your ${n} most recent orders`}, with what is available today. Tap "Reorder" on an order or a piece.`,
    roman_ur: ({ n }) => `Ye aap ke ${n === 1 ? 'recent order' : `${n} recent orders`} hain, aaj ki availability ke sath. Order ya piece par "Reorder" dabayein.`,
  },
  whichPurchase: { en: () => 'Which piece do you mean? These match your earlier purchases:', roman_ur: () => 'Kaunsa piece? Aap ki pichli purchases mein se ye match karte hain:' },
  purchaseNotFound: {
    en: () => 'I couldn\'t find that piece in your earlier purchases. Here is what you bought recently:',
    roman_ur: () => 'Ye piece aap ki pichli purchases mein nahi mila. Ye aap ne recently liya tha:',
  },
  reorderOrderAsk: {
    en: ({ number, date, ok, total, bad }) => `Your order ${number} (${date}): ${ok} piece${ok === 1 ? '' : 's'} can be added at today's prices — estimated ${fmt(total)}.${bad ? ` ${bad} can't be added as before (see below).` : ''} Nothing is in your bag yet — would you like to add the available pieces to your cart?`,
    roman_ur: ({ number, date, ok, total, bad }) => `Aap ka order ${number} (${date}): ${ok} piece aaj ki price par add ho sakte hain — andazan ${fmt(total)}.${bad ? ` ${bad} pehle jaise add nahi ho sakte (neeche dekhein).` : ''} Abhi bag mein kuch add nahi hua — kya available pieces cart mein add kar dun?`,
  },
  reorderNoneAvailable: {
    en: ({ number }) => `None of the pieces from order ${number} can be added right now (details below). I can show similar options — tap "Similar options" on a piece.`,
    roman_ur: ({ number }) => `Order ${number} ka koi piece abhi add nahi ho sakta (details neeche). Main similar options dikha sakti hoon — piece par "Similar options" dabayein.`,
  },
  reorderItemAsk: {
    en: ({ name, details, price, was }) => `${name}: last time you bought ${details}${was ? ` at ${fmt(was)}` : ''}. Today's price is ${fmt(price)}. Nothing is in your bag yet — shall I add it with these details? (You can change size, colour or quantity.)`,
    roman_ur: ({ name, details, price, was }) => `${name}: pichli dafa aap ne ${details} liya tha${was ? ` (${fmt(was)})` : ''}. Aaj ki price ${fmt(price)} hai. Abhi bag mein kuch add nahi hua — kya inhi details ke sath add kar dun? (Size, colour ya quantity change kar sakte hain.)`,
  },
  reorderPriceChanged: {
    en: ({ now, was }) => ` Note: the current price is ${fmt(now)}; last time you paid ${fmt(was)}. It will be added at the current price.`,
    roman_ur: ({ now, was }) => ` Note: is product ki current price ${fmt(now)} hai. Last time aap ne ${fmt(was)} mein purchase kiya tha. Current price par add hoga.`,
  },
  reorderShort: {
    en: ({ name, have, want }) => `Only ${have} of ${name} can be added right now (you asked for ${want}). Shall I use ${have} instead?`,
    roman_ur: ({ name, have, want }) => `${name} ke abhi sirf ${have} add ho sakte hain (aap ne ${want} kahe). Kya ${have} kar dun?`,
  },
  reorderUnavailable: {
    en: ({ name, why }) => `${name} ${why}, so it can't be added.`,
    roman_ur: ({ name, why }) => `${name} ${why}, is liye add nahi ho sakta.`,
  },
  alternativesIntro: { en: () => 'I found some similar options in our current collection:', roman_ur: () => 'Hamari current collection mein ye similar options mile:' },
  noAlternatives: {
    en: () => 'I couldn\'t find a close match in our current collection right now. Our team can help — or ask me for something specific.',
    roman_ur: () => 'Abhi hamari collection mein koi qareebi option nahi mila. Hamari team help kar sakti hai — ya mujhe koi specific cheez batayein.',
  },
  reorderAdded: {
    en: ({ n, total }) => `Added ${n} piece${n === 1 ? '' : 's'} to your bag. Your cart total is now ${fmt(total)}. You can check out whenever you are ready — nothing has been ordered yet.`,
    roman_ur: ({ n, total }) => `${n} piece bag mein add ho gaye. Ab cart total ${fmt(total)} hai. Jab chahein checkout kar lein — abhi koi order place nahi hua.`,
  },
  reorderSkipped: { en: ({ skipped }) => ` Not added: ${skipped}.`, roman_ur: ({ skipped }) => ` Add nahi hua: ${skipped}.` },
  reorderChanged: {
    en: () => 'Something changed since you saw the summary (price, stock or options), so nothing was added. Here is the updated summary — please confirm again.',
    roman_ur: () => 'Summary dikhane ke baad kuch change hua (price, stock ya options), is liye kuch add nahi kiya. Ye updated summary hai — dobara confirm kar dein.',
  },
  reorderKept: { en: () => 'Okay — nothing was added to your bag.', roman_ur: () => 'Theek hai — bag mein kuch add nahi kiya.' },
  reorderLimit: { en: () => 'You have added several reorders in a short while. Please wait a little, or use the website.', roman_ur: () => 'Aap ne thore waqt mein kai reorders add kiye hain. Thora intezar karein, ya website use karein.' },
  // ---- outfits ----
  outfitAskBudget: {
    en: () => 'Happy to build a complete outfit! What is your total budget (for example "under Rs 20,000")?',
    roman_ur: () => 'Zaroor! Poore outfit ka total budget kitna hai? (jaise "20 hazar ke andar")',
  },
  outfit: {
    en: ({ occasion, total, budget, n }) => `Here is a complete ${occasion ? `${occasion.toLowerCase()} ` : ''}look with ${n} ${n === 1 ? 'piece' : 'pieces'} — total ${fmt(total)}, within your ${fmt(budget)} budget. Shall I add the complete outfit to your cart? (Prices and stock are live.)`,
    roman_ur: ({ occasion, total, budget, n }) => `Ye raha aap ka ${occasion ? `${occasion.toLowerCase()} ` : ''}complete look, ${n} pieces — total ${fmt(total)}, jo aap ke ${fmt(budget)} budget ke andar hai. Kya poora outfit cart mein add kar dun? (Prices aur stock live hain.)`,
  },
  outfitNone: {
    en: ({ budget }) => `I couldn't put together a complete outfit from what's in stock within ${fmt(budget)}. Try a slightly higher budget, or ask me for single pieces.`,
    roman_ur: ({ budget }) => `${fmt(budget)} ke andar abhi stock se complete outfit nahi ban saka. Budget thora barha dein, ya single pieces dikhaun?`,
  },
  outfitSize: {
    en: ({ name, sizes, i, n }) => `Piece ${i} of ${n}: which size for ${name}? Available: ${sizes.join(', ')}.`,
    roman_ur: ({ name, sizes, i, n }) => `Piece ${i}/${n}: ${name} ka size bata dein. Available: ${sizes.join(', ')}.`,
  },
  outfitColor: {
    en: ({ name, colors, i, n }) => `Piece ${i} of ${n}: which colour for ${name}? Available: ${colors.join(', ')}.`,
    roman_ur: ({ name, colors, i, n }) => `Piece ${i}/${n}: ${name} ka colour bata dein. Available: ${colors.join(', ')}.`,
  },
  outfitFinal: {
    en: ({ total, n }) => `All set — ${n} pieces, total ${fmt(total)}. Add them all to your cart?`,
    roman_ur: ({ total, n }) => `Sab ready — ${n} pieces, total ${fmt(total)}. Sab cart mein add kar dun?`,
  },
  outfitChanged: {
    en: ({ what }) => `Something changed since I suggested this outfit (${what}), so nothing was added. Here is the updated selection.`,
    roman_ur: ({ what }) => `Outfit suggest karne ke baad kuch change hua (${what}), is liye kuch add nahi kiya. Ye updated selection hai.`,
  },
  aiNotice: {
    en: () => 'Our AI stylist is busy right now, so this outfit was put together straight from our catalogue.',
    roman_ur: () => 'AI stylist abhi busy hai, is liye ye outfit seedha catalogue se banaya gaya hai.',
  },
};

/** A server-written reply in the customer's language (English or Roman Urdu). */
export const say = (lang, key, vars = {}) => {
  const entry = MESSAGES[key];
  if (!entry) return '';
  const v = entry[lang === 'roman_ur' ? 'roman_ur' : 'en'];
  return typeof v === 'function' ? v({ ...vars, list: (a) => list(a, lang) }) : v;
};
export const words = (lang, key) => MESSAGES[key]?.[lang === 'roman_ur' ? 'roman_ur' : 'en'];
export { fmt as formatRs };
