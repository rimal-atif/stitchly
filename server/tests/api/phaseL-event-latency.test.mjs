// Phase L — e-mail latency with polling-only delivery (production has no n8n push configured).
// A new event must be offered to the poller AT ONCE when the push is not configured, and keep the push grace period
// only when a push is actually attempted. Runs on an isolated database "<your db>_event_latency_test", dropped at the
// end; the real database is fingerprinted before and after and must be unchanged.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
process.env.NODE_ENV = 'test';
// The production defaults: push grace 120 s (variable unset), no push configured, catch-up off for this test
delete process.env.AUTOMATION_PUSH_GRACE_SECONDS;
Object.assign(process.env, { N8N_WEBHOOK_BASE_URL: '', N8N_WEBHOOK_URL: '', N8N_WEBHOOK_SECRET: '', AUTOMATION_CATCHUP_ENABLED: 'false', GEMINI_API_KEY: '' });

const mainUri = process.env.MONGO_URI;
const u = new URL(mainUri);
const mainDb = u.pathname.replace(/^\//, '') || 'test';
const TEST_DB = `${mainDb}_event_latency_test`;
u.pathname = `/${TEST_DB}`;
const TEST_URI = u.toString();
if (!TEST_DB.endsWith('_event_latency_test') || TEST_DB === mainDb) throw new Error('refusing to run: test database is not isolated');

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 400) : ''}`); };

const realConn = await mongoose.createConnection(mainUri).asPromise();
const realFp = async () => crypto.createHash('sha256').update(JSON.stringify(await Promise.all(
  ['orders', 'automationevents', 'users'].map((c) => realConn.db.collection(c).find({}).sort({ _id: 1 }).toArray())
))).digest('hex');
const realBefore = await realFp();

process.env.MONGO_URI = TEST_URI;
await mongoose.connect(TEST_URI);
await mongoose.connection.db.dropDatabase();
const { default: AutomationEvent } = await import(new URL('../../models/AutomationEvent.js', import.meta.url));
await AutomationEvent.init();
const { storeEvent, customerRegisteredEvent } = await import(new URL('../../services/automationEvents.js', import.meta.url));
const { claimPendingEvents } = await import(new URL('../../services/automationEventStore.js', import.meta.url));
const { getAutomationConfig, getEventStoreConfig } = await import(new URL('../../config/automation.js', import.meta.url));

const fakeUser = (n) => ({ _id: new mongoose.Types.ObjectId(), name: `Latency Test ${n}`, email: `latency-${n}@example.invalid`, createdAt: new Date() });
const due = async (eventId) => (await AutomationEvent.findOne({ eventId }).lean()).nextAttemptAt.getTime() - Date.now();

try {
  check('defaults: push grace 120 s, push not configured', getEventStoreConfig().pushGraceSeconds === 120 && getAutomationConfig().enabled === false);

  // 1. polling only → due at once and claimable by the very next poll
  const e1 = customerRegisteredEvent(fakeUser(1));
  check('event stored', (await storeEvent(e1)).status === 'stored');
  const d1 = await due(e1.id);
  check('polling only: due immediately (no 120 s wait)', d1 <= 1000, `${d1} ms`);
  const c1 = await claimPendingEvents({ limit: 10 });
  check('the next poll receives it', c1.events?.some((x) => x.id === e1.id) || JSON.stringify(c1).includes(e1.id), JSON.stringify(c1).slice(0, 300));
  check('a claimed event is not offered twice', !JSON.stringify(await claimPendingEvents({ limit: 10 })).includes(e1.id));
  check('storing the same fact again is still a no-op (idempotent)', (await storeEvent(e1)).status === 'duplicate' && (await AutomationEvent.countDocuments({ eventId: e1.id })) === 1);

  // 2. push configured → grace kept (push and poll must not race)
  Object.assign(process.env, { N8N_WEBHOOK_BASE_URL: 'http://127.0.0.1:1', N8N_WEBHOOK_SECRET: crypto.randomBytes(24).toString('hex') });
  check('push configured', getAutomationConfig().enabled === true, getAutomationConfig().reason);
  const e2 = customerRegisteredEvent(fakeUser(2));
  await storeEvent(e2);
  const d2 = await due(e2.id);
  check('push configured: grace period kept (~120 s)', d2 > 110000 && d2 <= 120500, `${d2} ms`);
  check('not offered to the poller during the grace period', !JSON.stringify(await claimPendingEvents({ limit: 10 })).includes(e2.id));

  // 3. an explicit AUTOMATION_PUSH_GRACE_SECONDS is still honoured when pushing
  process.env.AUTOMATION_PUSH_GRACE_SECONDS = '30';
  const e3 = customerRegisteredEvent(fakeUser(3));
  await storeEvent(e3);
  const d3 = await due(e3.id);
  check('custom grace honoured when pushing (30 s)', d3 > 25000 && d3 <= 30500, `${d3} ms`);
} catch (err) {
  check('test run', false, err?.stack || err);
} finally {
  await mongoose.connection.db.dropDatabase();
  check('real database unchanged', (await realFp()) === realBefore); // before disconnect(), which closes every connection
  await realConn.close();
  await mongoose.disconnect();
}

console.log(`\nPhase L event latency: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
