// Phase 8 API tests — AI Outfit Stylist
//
// Part A talks to the running API (http://localhost:5000, or STITCHLY_API_URL).
// Part B runs the stylist service in this process. To test how the server treats AI answers
// (made-up products, duplicates, over-budget outfits, timeouts, provider errors) WITHOUT spending
// money on a real AI call, it uses clearly labelled TEST STAND-INS:
//   - FAKE AI answers passed straight to the service (options.provider), and
//   - a STAND-IN for the Gemini SDK client passed to the provider module (options.client).
// Neither exists in the app itself; the app has no fallback that invents recommendations.
//
// Uses only temporary "P9 …" products and categories, all removed at the end. Real data is never changed.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ApiError as GeminiApiError } from '@google/genai';
import { idsOf, removeTestEvents } from './lib/testEvents.mjs';

const SERVER = fileURLToPath(new URL('../../', import.meta.url)); // the server folder
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');

const B = (process.env.STITCHLY_API_URL || 'http://localhost:5000') + '/api';
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const call = async (method, url, json) => {
  const init = { method, headers: {} };
  if (json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = typeof json === 'string' ? json : JSON.stringify(json); }
  const r = await fetch(B + url, init);
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, data, text };
};
const valid = { occasion: 'Party', weather: 'Hot', style: 'Eastern', budgetMax: 20000 };

await mongoose.connect(process.env.MONGO_URI);
const db = mongoose.connection.db;
const { default: Category } = await import(new URL('../../models/Category.js', import.meta.url));
const { default: Product } = await import(new URL('../../models/Product.js', import.meta.url));
const stylist = await import(new URL('../../services/stylistService.js', import.meta.url));
const ai = await import(new URL('../../services/stylistAI.js', import.meta.url));

const cleanup = async () => {
  await removeTestEvents(db, { products: await idsOf(db, 'products', { name: /^P9 / }) });
  await db.collection('products').deleteMany({ name: /^P9 / });
  await db.collection('categories').deleteMany({ name: /^P9 / });
};
await cleanup();

// ================= Part A: HTTP =================
console.log('\n--- Options');
const opts = await call('GET', '/stylist/options');
check('GET /stylist/options -> 200', opts.status === 200);
check('options list the occasions, weathers and styles', opts.data?.occasions?.length === 8 && opts.data?.weathers?.length === 4 && opts.data?.styles?.length === 6);
check('options say whether the AI is configured (boolean only)', typeof opts.data?.configured === 'boolean');
check('options never contain a key', !/AIza|api[_-]?key|gemini_api/i.test(opts.text));

console.log('\n--- Invalid input');
const bad = async (name, body, field) => {
  const r = await call('POST', '/stylist/recommendations', body);
  check(name, r.status === 400 && (!field || Boolean(r.data?.errors?.[field])), `(${r.status} ${JSON.stringify(r.data?.errors || r.data?.message)})`);
};
await bad('empty body -> 400', {}, 'occasion');
await bad('missing maximum budget -> 400', { ...valid, budgetMax: undefined }, 'budgetMax');
await bad('unknown occasion -> 400', { ...valid, occasion: 'Picnic' }, 'occasion');
await bad('unknown weather -> 400', { ...valid, weather: 'Snowstorm' }, 'weather');
await bad('unknown style -> 400', { ...valid, style: 'Punk' }, 'style');
await bad('budget not a number -> 400', { ...valid, budgetMax: 'lots' }, 'budgetMax');
await bad('budget below Rs 500 -> 400', { ...valid, budgetMax: 100 }, 'budgetMax');
await bad('budget above Rs 1,000,000 -> 400', { ...valid, budgetMax: 5000000 }, 'budgetMax');
await bad('minimum above maximum -> 400', { ...valid, budgetMin: 30000 }, 'budgetMin');
await bad('negative minimum -> 400', { ...valid, budgetMin: -5 }, 'budgetMin');
await bad('instructions longer than 300 characters -> 400', { ...valid, instructions: 'x'.repeat(301) }, 'instructions');
await bad('colour that is not text -> 400', { ...valid, color: { $ne: 1 } }, 'color');
await bad('avoidProductIds not a list -> 400', { ...valid, avoidProductIds: 'abc' }, 'avoidProductIds');
await bad('avoidProductIds with a bad id -> 400', { ...valid, avoidProductIds: ['nope'] }, 'avoidProductIds');
await bad('a JSON array instead of an object -> 400', [valid]);
const broken = await call('POST', '/stylist/recommendations', '{"occasion":');
check('malformed JSON -> 400', broken.status === 400);

console.log('\n--- Budget with nothing in stock below it');
// The Stylist budgets by the SELLING price (the sale price when a product is on sale), so the cheapest
// purchasable product is found by sellingPrice, not by the regular price. Ignoring category visibility
// gives a lower bound: a budget below it fits no real product at all.
const cheapestRealSellingPrice = async () =>
  (await db.collection('products').find({ isActive: true, stock: { $gt: 0 }, sellingPrice: { $gt: 0 } }).sort({ sellingPrice: 1 }).limit(1).next())?.sellingPrice;
const cheapestPrice = await cheapestRealSellingPrice();
const tinyBudget = Math.max(500, (cheapestPrice || 1000) - 1);
const none = await call('POST', '/stylist/recommendations', { ...valid, budgetMax: tinyBudget });
if (cheapestPrice && cheapestPrice > 500) {
  check('nothing fits -> 200 with status "no_match"', none.status === 200 && none.data?.status === 'no_match' && none.data?.outfits?.length === 0, `(${none.status} ${none.data?.status})`);
  check('no_match says so honestly', /nothing in stock fits/i.test(none.data?.message || ''));
  check('closest alternatives are real products marked as over budget',
    none.data?.closestAlternatives?.length > 0 && none.data.closestAlternatives.every((p) => p.price > tinyBudget && p.overBudgetBy === p.price - tinyBudget));
} else {
  console.log('SKIP  (the cheapest product costs Rs 500 or less)');
}

console.log('\n--- Valid request');
if (opts.data?.configured === false) {
  const live = await call('POST', '/stylist/recommendations', valid);
  check('no API key -> 503 "not set up" (no invented outfits)', live.status === 503 && /not been set up/i.test(live.data?.message || '') && !live.data?.outfits);
} else {
  console.log('SKIP  the API has a Gemini key: the automated suite never makes a real AI call (it would use free-tier quota)');
}

// ================= Part B: the service, with TEST STAND-INS =================
// CONTROLLED DATA: the test budget is set just below the cheapest real product the shop sells, and every
// "P9" item is priced as a share of that budget. So no real product can enter the shortlist, the shortlist
// is exactly the eligible P9 items, and every price, total and budget below is known in advance — however
// large the real catalogue is. The business rules being tested are the real ones (nothing is mocked here).
try {
console.log('\n--- Shortlist (real database rules, controlled test products)');
const realFloor = await cheapestRealSellingPrice();
const BUDGET = (realFloor || 1000000) - 1;
const share = (f) => Math.round(BUDGET * f);
check('controlled budget band exists (budget below every real product, and at least the Rs 500 minimum)', BUDGET >= 500, `(budget Rs ${BUDGET})`);
if (BUDGET < 500) throw new Error('the cheapest real product costs Rs 501 or less, so no controlled budget band is possible');

const visibleCat = await Category.create({ name: 'P9 Visible', isActive: true });
const hiddenCat = await Category.create({ name: 'P9 Hidden', isActive: false });
const mk = (f) => Product.create({ description: 'P9 test item', productType: 'Clothing', category: visibleCat._id, isActive: true, sizes: ['S', 'M'], colors: ['Ivory'], fabric: 'Lawn', ...f });
const lawn = await mk({ name: 'P9 Lawn Party Suit', price: share(0.25), stock: 5 });
const velvet = await mk({ name: 'P9 Velvet Formal', price: share(0.55), stock: 3, fabric: 'Velvet', colors: ['Emerald'] });
const clutch = await mk({ name: 'P9 Pearl Clutch', price: share(0.15), stock: 4, productType: 'Bags', sizes: [], colors: ['Gold'] });
const soldOut = await mk({ name: 'P9 Sold Out Kurti', price: share(0.2), stock: 0 });
const inactive = await mk({ name: 'P9 Inactive Suit', price: share(0.22), stock: 6, isActive: false });
const hidden = await mk({ name: 'P9 Hidden Category Suit', price: share(0.21), stock: 6, category: hiddenCat._id });
const pricey = await mk({ name: 'P9 Pricey Gown', price: BUDGET * 4, stock: 2 });

const input = stylist.validateStylistInput({ ...valid, budgetMax: BUDGET, color: 'Ivory', clothingType: 'suit' });
const shortlist = await stylist.buildShortlist(input);
const inList = (p) => shortlist.some((s) => s._id.equals(p._id));
check('shortlist contains in-stock, active, visible products within budget', inList(lawn) && inList(velvet) && inList(clutch));
check('shortlist is exactly the eligible test products (no real product fits the controlled budget)', shortlist.length === 3 && shortlist.every((p) => p.name.startsWith('P9 ')), shortlist.map((p) => p.name).join(' | '));
check('out-of-stock product excluded', !inList(soldOut));
check('inactive product excluded', !inList(inactive));
check('product in a hidden category excluded', !inList(hidden));
check('product above the maximum budget excluded', !inList(pricey));
check('every shortlisted product is within budget (selling price) and in stock', shortlist.every((p) => p.sellingPrice > 0 && p.sellingPrice <= BUDGET && p.stock > 0 && p.isActive));
check('preferences rank matches first (ivory lawn suit before velvet)', shortlist.findIndex((p) => p._id.equals(lawn._id)) < shortlist.findIndex((p) => p._id.equals(velvet._id)));

console.log('\n--- What the AI is sent');
let sent = null;
// The refs ("P1", "P2", …) in the prompt the AI was sent, looked up by product name
const refsIn = (prompt) => new Map([...prompt.matchAll(/"ref":"(P\d+)","name":"([^"]+)"/g)].map((m) => [m[2], m[1]]));
// FAKE AI (test stand-in) — returns a scripted answer and records what it was sent
const fakeAI = (answer) => async (req) => { sent = req; return { data: typeof answer === 'function' ? answer(req) : answer }; };

const scripted = (req) => {
  const r = refsIn(req.prompt);
  const R = { lawn: r.get('P9 Lawn Party Suit'), velvet: r.get('P9 Velvet Formal'), clutch: r.get('P9 Pearl Clutch') };
  return {
  summary: 'Light, festive looks for a summer party.',
  outfits: [
    { label: 'Best Match', title: 'Ivory lawn glow', explanation: 'Breathable and bright.', items: [{ ref: R.lawn, reason: 'Ivory lawn suits the heat.', price: 1 }, { ref: R.clutch, reason: 'Adds sparkle.' }] },
    { label: 'Alternative Look', title: 'Made-up piece', explanation: 'x', items: [{ ref: 'P999', reason: 'does not exist' }] },
    { label: 'Alternative Look', title: 'Same piece twice', explanation: 'x', items: [{ ref: R.velvet, reason: 'a' }, { ref: R.velvet, reason: 'b' }] },
    { label: 'Budget-Friendly', title: 'Near copy', explanation: 'x', items: [{ ref: R.lawn, reason: 'again' }, { ref: R.clutch, reason: 'again' }] },
    { label: 'Best Match', title: 'Velvet evening', explanation: 'Rich and formal.', items: [{ ref: R.velvet, reason: 'Statement velvet.' }] },
  ],
  };
};
const MIN_BUDGET = share(0.5); // lawn + clutch (40 % of the budget) is below it, velvet (55 %) is not
const result = await stylist.recommendOutfits({ ...valid, budgetMax: BUDGET, budgetMin: MIN_BUDGET, color: 'Ivory', clothingType: 'suit' }, { provider: fakeAI(scripted) });
check('the AI is sent short refs, not database ids', sent && !/[a-f0-9]{24}/.test(sent.prompt) && /"ref":"P1"/.test(sent.prompt));
check('the AI is sent no stock numbers or admin fields', !/"stock"|isActive|isDemo|updatedAt/.test(sent.prompt));
check('the AI gets a JSON schema for its answer', sent.schema?.type === 'object' && sent.schema.properties?.outfits);

console.log('\n--- Checking the AI answer');
check('status ok with outfits', result.status === 'ok' && result.outfits.length === 2, `(${result.status}, ${result.outfits?.length})`);
const [first, second] = result.outfits;
check('made-up product ref (P999) dropped', !result.outfits.some((o) => o.title === 'Made-up piece'));
check('outfit with the same piece twice dropped', !result.outfits.some((o) => o.title === 'Same piece twice'));
check('near-duplicate outfit dropped', !result.outfits.some((o) => o.title === 'Near copy'));
check('duplicate label renamed (each label once)', new Set(result.outfits.map((o) => o.label)).size === result.outfits.length && first.label === 'Best Match');
check('prices come from the database, not the AI', first.items[0].product.price === lawn.price && first.items[1].product.price === clutch.price);
check('outfit total = sum of real prices', first.total === lawn.price + clutch.price && second.total === velvet.price, `(${first.total}, ${second.total})`);
check('remaining budget = maximum - total', first.remainingBudget === BUDGET - first.total && second.remainingBudget === BUDGET - velvet.price);
check('outfit below the minimum budget is flagged', first.belowMinimum === true && second.belowMinimum === false);
check('items carry image, sizes, colours, stock and id for the product page', ['_id', 'images', 'sizes', 'colors', 'stock', 'stockStatus'].every((k) => k in first.items[0].product));
check('reasons and explanations are kept', first.items[0].reason === 'Ivory lawn suits the heat.' && second.explanation === 'Rich and formal.');
check('fewer than 3 outfits is reported as limited', result.limitedStock === true);

// velvet (55 %), lawn (25 %) and clutch (15 %) each fit, together (95 %) they do not; never below the Rs 500 form minimum
const TIGHT_BUDGET = Math.max(500, share(0.7));
const overBudget = await stylist.recommendOutfits({ ...valid, budgetMax: TIGHT_BUDGET }, {
  provider: fakeAI((req) => {
    const refs = refsIn(req.prompt);
    return { summary: 's', outfits: [{ label: 'Best Match', title: 'Too dear', explanation: 'x', items: [{ ref: refs.get('P9 Velvet Formal'), reason: 'a' }, { ref: refs.get('P9 Lawn Party Suit'), reason: 'b' }, { ref: refs.get('P9 Pearl Clutch'), reason: 'c' }] }] };
  }),
});
check(`outfit whose total exceeds the maximum is dropped (${velvet.price + lawn.price + clutch.price} > ${TIGHT_BUDGET})`, velvet.price + lawn.price + clutch.price > TIGHT_BUDGET && velvet.price <= TIGHT_BUDGET && overBudget.status === 'no_match' && overBudget.outfits.length === 0);
check('when every AI outfit is invalid the answer says so honestly', /could not put together/i.test(overBudget.message));

const garbage = await stylist.recommendOutfits(valid, { provider: fakeAI({ nonsense: true }) });
check('an answer without outfits -> no_match, nothing invented', garbage.status === 'no_match' && garbage.outfits.length === 0);

let thrown = null;
try {
  await stylist.recommendOutfits(valid, { provider: async () => { throw ai.stylistError(504, 'The stylist took too long to respond. Please try again.'); } });
} catch (err) { thrown = err; }
check('provider timeout is passed on as a 504 with a friendly message', thrown?.statusCode === 504 && thrown.expose === true);
} catch (err) {
  // A crash is reported as a failure (never hidden); the cleanup at the end still removes every P9 record
  check('service checks ran to the end without crashing', false, err.message);
}

console.log('\n--- Gemini provider module with a STAND-IN SDK client (test only, no network)');
const savedEnv = { key: process.env.GEMINI_API_KEY, model: process.env.STYLIST_MODEL, timeout: process.env.STYLIST_TIMEOUT_MS };
let lastCall = null;
// TEST STAND-IN for the Gemini SDK client: client.models.generateContent(...) answers as scripted
const standIn = (behaviour) => ({ models: { generateContent: async (args) => { lastCall = args; return behaviour(args); } } });
const answer = (text, finishReason = 'STOP', extra = {}) => ({ text, candidates: [{ finishReason }], ...extra });
const hang = (args) => new Promise((resolve, reject) => args.config.abortSignal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
const fails = (status, message) => () => { throw new GeminiApiError({ status, message }); };
process.env.GEMINI_API_KEY = 'test-key-not-real';
delete process.env.STYLIST_MODEL;
process.env.STYLIST_TIMEOUT_MS = '800';
const req = { system: 'sys', prompt: 'hi', schema: { type: 'object' } };
const outcome = async (behaviour) => { try { return { ok: await ai.requestOutfits(req, { client: standIn(behaviour) }) }; } catch (e) { return { err: e }; } };

let o = await outcome(() => answer(JSON.stringify({ summary: 'ok', outfits: [] })));
check('valid Gemini JSON answer is parsed', o.ok?.data?.summary === 'ok');
check('request asks for JSON with the response schema', lastCall?.config?.responseMimeType === 'application/json' && lastCall.config.responseJsonSchema === req.schema && lastCall.config.systemInstruction === 'sys');
check('default model is a free-tier model', lastCall?.model === 'gemini-3.5-flash-lite' && o.ok.model === 'gemini-3.5-flash-lite');
check('no retry on 429 (quota is not hit again); one retry on 5xx only', JSON.stringify(lastCall?.config?.httpOptions?.retryOptions) === JSON.stringify({ attempts: 2, httpStatusCodes: [500, 502, 503, 504] }));
check('the key is never part of the request', !JSON.stringify(lastCall).includes('test-key-not-real'));
o = await outcome(hang);
check('timeout -> 504', o.err?.statusCode === 504, '(' + o.err?.statusCode + ')');
o = await outcome(fails(429, 'Resource has been exhausted (e.g. check quota). quota metric: generate_content_free_tier_requests'));
check('free-tier quota used up (429) -> 503 "free usage limit"', o.err?.statusCode === 503 && /free usage limit/i.test(o.err.message));
o = await outcome(fails(400, 'API key not valid. Please pass a valid API key.'));
check('invalid key -> 503 configuration problem, no key in the message', o.err?.statusCode === 503 && /configuration/.test(o.err.message) && !o.err.message.includes('test-key'));
o = await outcome(fails(403, 'Permission denied'));
check('forbidden model/project -> 503 configuration problem', o.err?.statusCode === 503);
o = await outcome(fails(404, 'models/x is not found'));
check('unknown model -> 502', o.err?.statusCode === 502);
o = await outcome(fails(400, 'Invalid JSON payload'));
check('rejected request -> 502', o.err?.statusCode === 502);
o = await outcome(fails(503, 'The model is overloaded'));
check('Gemini overloaded / server error -> 503 "busy"', o.err?.statusCode === 503 && /busy/i.test(o.err.message));
o = await outcome(() => { throw new TypeError('fetch failed'); });
check('network failure -> 503 "could not be reached"', o.err?.statusCode === 503 && /reached/.test(o.err.message));
o = await outcome(() => answer('', 'SAFETY'));
check('safety block -> 502, no outfits', o.err?.statusCode === 502);
o = await outcome(() => answer(undefined, 'STOP', { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
check('blocked prompt -> 502', o.err?.statusCode === 502);
o = await outcome(() => answer('{"summary":"', 'MAX_TOKENS'));
check('cut-off answer -> 502', o.err?.statusCode === 502);
o = await outcome(() => answer('Here are some outfits!'));
check('answer that is not JSON -> 502', o.err?.statusCode === 502);
process.env.STYLIST_MODEL = 'gemini-3.1-pro-preview';
let called = false;
o = await outcome(() => { called = true; return answer('{}'); });
check('a model outside the free-tier list is refused before any call', o.err?.statusCode === 503 && !called);
delete process.env.STYLIST_MODEL;
process.env.GEMINI_API_KEY = '';
o = await (async () => { try { return { ok: await ai.requestOutfits(req) }; } catch (e) { return { err: e }; } })();
check('no key -> 503 "not set up", provider never contacted', o.err?.statusCode === 503 && /not been set up/.test(o.err.message));
for (const [k, v] of [['GEMINI_API_KEY', savedEnv.key], ['STYLIST_MODEL', savedEnv.model], ['STYLIST_TIMEOUT_MS', savedEnv.timeout]]) {
  if (v === undefined) delete process.env[k]; else process.env[k] = v;
}

await cleanup();
check('cleanup removed every P9 record', (await db.collection('products').countDocuments({ name: /^P9 / })) === 0 && (await db.collection('categories').countDocuments({ name: /^P9 / })) === 0);
await mongoose.disconnect();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
