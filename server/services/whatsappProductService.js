import { findVisibleProduct, getVisibleCategories } from './catalogService.js';
import { parseQuestion } from './assistantService.js';
import { checkoutReminder, hasActiveCheckout, lastShownProducts, ordinalIn, productCard } from './supportCheckoutService.js';
import { matchOption } from './cartService.js';
import { detectLanguage, formatRs, normalize } from './supportLanguage.js';
import { TEXT, renderProduct, renderReply } from './whatsappText.js';

/*
 * WhatsApp has no product pages or "Order this" buttons, so customers point at pieces with words: "the second one",
 * "do you have it in black?", "what about its price?", "I want that one in medium".
 *
 * Which piece is meant comes from the stored messages of this conversation (the last list, or the last single piece).
 * What is said about it is read from MongoDB at that moment: no AI is involved, so nothing can be made up.
 * Returns null when the message is about something else: the assistant then answers as usual.
 */
const ELSEWHERE = /\b(?:cart|bag|basket|add|remove|cancel|return|refund|exchange|deliver\w*|shipping|track\w*|status|parcel|my orders?|again|another|other|different|similar|cheaper|matching|outfit|instead)\b|\bSTL?-[A-Z0-9-]{3,20}\b/i;
const NEGATED = /\b(?:no|not|don'?t|never|dislike)\b/i;
const NOUN = '(?:one|dress|suit|outfit|piece|product|item|shirt|kurta|jacket|skirt|top|shawl|design)';
const THIS_PIECE = new RegExp(String.raw`\b(?:this|that)\s+${NOUN}\b`, 'i');
const POINTS = /\b(?:this|that|it|its|it's)\b/i;
const WANTS = /\b(?:want|take|buy|order|purchase|book)\b/i;
const ASKS = /\?|^\W*(?:do|does|is|are|what|which|how|can|could|any)\b|\b(?:what|how much|which)\b/i;
const SHOWS = /\b(?:show|see|details?|tell|picture|photo|pic|image|look)\b/i;

const facts = (p, f, t, ru) => {
  const out = [];
  const list = (items) => items.join(', ');
  if (f.colour || /\bcolou?rs?\b/.test(t)) {
    const hit = f.colour && p.colors.filter((c) => f.colour.words.some((w) => c.toLowerCase().includes(w)) || c.toLowerCase().includes(f.colour.key));
    if (!p.colors.length) out.push(ru ? `${p.name} ke colours list mein nahi hain.` : `The colours of ${p.name} are not listed.`);
    else if (!f.colour) out.push(ru ? `${p.name} in colours mein hai: ${list(p.colors)}.` : `${p.name} comes in: ${list(p.colors)}.`);
    else if (hit.length) out.push(ru ? `Ji haan, ${p.name} ${list(hit)} mein hai.` : `Yes, ${p.name} comes in ${list(hit)}.`);
    else out.push(ru ? `Nahi, ${p.name} ${f.colour.key} mein nahi hai. Available: ${list(p.colors)}.` : `No, ${p.name} does not come in ${f.colour.key}. Available: ${list(p.colors)}.`);
  }
  if (f.size || /\bsizes?\b/.test(t)) {
    const hit = f.size && f.size.sizes.map((s) => matchOption(p.sizes, s)).find(Boolean);
    if (!p.sizes.length) out.push(ru ? `${p.name} ke sizes list mein nahi hain.` : `The sizes of ${p.name} are not listed.`);
    else if (!f.size) out.push(ru ? `${p.name} ke sizes: ${list(p.sizes)}.` : `${p.name} is available in these sizes: ${list(p.sizes)}.`);
    else if (hit) out.push(ru ? `Ji haan, ${p.name} size ${hit} mein hai.` : `Yes, ${p.name} is available in size ${hit}.`);
    else out.push(ru ? `Nahi, ${p.name} size ${f.size.sizes[0]} mein nahi hai. Available: ${list(p.sizes)}.` : `No, ${p.name} is not available in size ${f.size.sizes[0]}. Available: ${list(p.sizes)}.`);
  }
  if (/\b(?:price|cost|how much|rate|expensive)\b/.test(t)) out.push(ru ? `${p.name} ki price ${formatRs(productCard(p).price)} hai.` : `The price of ${p.name} is ${formatRs(productCard(p).price)}.`);
  if (/\b(?:fabric|material|made of|stuff)\b/.test(t)) out.push(p.fabric ? `${p.name}: ${p.fabric}.` : (ru ? 'Fabric list mein nahi hai.' : 'The fabric is not listed.'));
  if (p.stock <= 0) return { known: out.length > 0 || /\b(?:available|stock)\b/.test(t), text: ru ? `Maazrat, ${p.name} abhi sold out hai.` : `Sorry, ${p.name} is sold out right now.` };
  if (!out.length && /\b(?:available|stock|have it)\b/.test(t)) out.push(ru ? `Ji haan, ${p.name} stock mein hai.` : `Yes, ${p.name} is in stock.`);
  return { known: out.length > 0, text: out.join(' ') };
};

/** @returns an answer, { order: product id }, or null */
export const productTurn = async ({ session, text, lang, url }) => {
  const norm = detectLanguage(text) === 'en' ? text : normalize(text);
  const t = norm.toLowerCase();
  if (t.length > 160 || ELSEWHERE.test(t)) return null;
  const ordering = hasActiveCheckout(session);
  const asks = ASKS.test(t);
  // While an order is prepared only questions are answered here: everything else may be an answer to its question
  const otherPiece = ordering && WANTS.test(t) && !asks && !['size', 'color'].includes(session.checkout.awaiting);
  if (ordering && (session.checkout.status === 'placing' || !(asks || otherPiece))) return null;

  const f = parseQuestion(norm, await getVisibleCategories());
  const nth = ordinalIn(t);
  let id = null;
  if (nth) {
    const list = await lastShownProducts(session, { list: true });
    if (!list.length) return null;
    id = nth === -1 ? list.at(-1) : list[nth - 1];
    if (!id) return { text: TEXT.badNumber(lang, list.length), keep: session.whatsapp?.reply };
  } else {
    if (otherPiece) return null;
    // "something warm", "a party dress": a new search, unless it clearly says "this dress"
    const newSearch = f.type || f.family || f.occasion || f.warm || f.light || f.budget || f.fabrics.length || f.designWords.length || f.onSale || f.cheapest || /\b(?:collections?|range|any|something|anything)\b/.test(t);
    if (newSearch && !THIS_PIECE.test(t)) return null;
    const shown = await lastShownProducts(session);
    if (shown.length !== 1) return null;
    const attribute = f.colour || f.size || /\b(?:price|cost|how much|colou?rs?|sizes?|fabric|material|available|stock)\b/.test(t);
    if (!POINTS.test(t) && !(asks && attribute && t.split(/\s+/).length <= 8)) return null;
    [id] = shown;
  }
  const product = await findVisibleProduct(id);
  if (!product) return { text: lang === 'roman_ur' ? 'Maazrat, ye product ab available nahi hai. Kuch milta julta dikhaun?' : 'Sorry, that product is no longer available. Would you like me to show you something similar?' };

  const ru = lang === 'roman_ur';
  const about = facts(product, f, t, ru);
  const unavailable = product.stock <= 0 || /^(?:No,|Nahi,)/m.test(about.text) || / (?:No,|Nahi,) /.test(about.text);
  const wants = WANTS.test(t) && !NEGATED.test(t) && !(asks && about.known);
  if (wants && !unavailable) return { order: String(product._id) };
  const answer = wants || about.known ? about.text : '';
  if (!answer && !nth && !SHOWS.test(t)) return null;
  if (!answer && nth && !SHOWS.test(t) && t.split(/\s+/).length > 5) return null;

  if (ordering) {
    const waiting = checkoutReminder(session);
    const view = renderReply({ text: answer || product.name, ...waiting }, { lang, url });
    return { ...view, text: answer || product.name, out: view.text };
  }
  const view = renderProduct({ ...productCard(product), stock: product.stock }, { lang, url, intro: answer });
  return { ...view, text: [answer, product.name].filter(Boolean).join(' '), out: view.text, productIds: [String(product._id)] };
};
