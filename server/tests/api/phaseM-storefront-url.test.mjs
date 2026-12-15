// Phase M — the storefront is hosted on Vercel only, the API on the Azure host.
// Every page link put into an automation event (the only source of links in the n8n e-mails) must use CLIENT_URL,
// and CORS must allow exactly CLIENT_URL + CORS_EXTRA_ORIGINS. Nothing is written to any database.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const SHOP = 'https://stitchly-lyart.vercel.app';
const API_HOST = 'https://stitchly-api.southindia.cloudapp.azure.com';
const EXTRA = 'https://extra.example';
const RETIRED_HOST = 'stitchly.southindia' + '.cloudapp.azure.com'; // retired 2026-12-15, must not come back
process.env.CLIENT_URL = SHOP;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 400) : ''}`); };
const ev = await import(new URL('../../services/automationEvents.js', import.meta.url));

// ---------------------------------------------------------------- links in every event type
const now = new Date();
const id = () => new mongoose.Types.ObjectId();
const cust = { _id: id(), name: 'Link Test', email: 'link@example.invalid', createdAt: now };
const order = { _id: id(), orderNumber: 'STL-TEST', orderStatus: 'Confirmed', createdAt: now, items: [], subtotal: 1, deliveryCharges: 0, totalAmount: 1, notificationPlan: 'combined', shipping: { courier: 'X', trackingNumber: '1', updatedAt: now } };
const product = { _id: id(), name: 'Link Product' };
const status = (from, to, role = 'admin') => ev.orderStatusEvent(order, cust, { from, to, changedAt: now, changedByRole: role });
const events = {
  welcome: ev.customerRegisteredEvent(cust),
  'order received': ev.orderCreatedEvent(order, cust),
  'combined confirmation': status('Pending', 'Confirmed', 'system'),
  'normal confirmation': status('Pending', 'Confirmed'),
  shipped: status('Preparing', 'Shipped'),
  delivered: status('Shipped', 'Delivered'),
  cancelled: status('Confirmed', 'Cancelled'),
  'shipping update': ev.orderShippingUpdatedEvent(order, cust, ['courier']),
  'low stock': ev.stockAlertEvents(product, 100, 1)[0],
  'out of stock': ev.stockAlertEvents(product, 100, 0)[0],
};
for (const [name, e] of Object.entries(events)) {
  const links = Object.values(e?.data?.links || {});
  check(`${name}: all page links use the Vercel storefront`, links.length > 0 && links.every((l) => l.startsWith(`${SHOP}/`)) && !JSON.stringify(e).includes('cloudapp'), JSON.stringify(links));
}
check('order links keep the order id', events.shipped.data.links.customerOrderUrl === `${SHOP}/my-orders/${order._id}` && events.shipped.data.links.adminOrderUrl === `${SHOP}/admin/orders/${order._id}`);
check('stock links keep the product id', events['low stock'].data.links.adminProductUrl === `${SHOP}/admin/products/${product._id}` && events['low stock'].data.links.adminInventoryUrl === `${SHOP}/admin/inventory`);
check('only the automatic confirmation carries the combined template', Boolean(events['combined confirmation'].data.notification) && !events['normal confirmation'].data.notification);
const idBefore = events.welcome.id;
process.env.CLIENT_URL = API_HOST;
check('event ids do not depend on the storefront address (no event is sent again after the move)', ev.customerRegisteredEvent(cust).id === idBefore && ev.orderCreatedEvent(order, cust).id === events['order received'].id);

// ---------------------------------------------------------------- the retired host name stays out of code and config
const ROOT = SERVER + '../';
const using = execFileSync('git', ['ls-files', 'client', 'server', 'deploy'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
  .filter((f) => f && !f.endsWith('.md') && /\.(jsx?|mjs|json|ya?ml|sh|ps1|html|css|example)$|Caddyfile/.test(f))
  .filter((f) => fs.existsSync(ROOT + f) && fs.readFileSync(ROOT + f, 'utf8').includes(RETIRED_HOST));
check('no code, config or script uses the retired Azure host name', using.length === 0, using.join(', '));

// ---------------------------------------------------------------- CORS
const PORT = 5077;
const origins = async (extra) => {
  const child = spawn(process.execPath, ['server.js'], { cwd: SERVER, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(PORT), CLIENT_URL: SHOP, CORS_EXTRA_ORIGINS: extra, N8N_WEBHOOK_BASE_URL: '', CHATWOOT_BASE_URL: '', GEMINI_API_KEY: '' } });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
  try {
    let up = false;
    for (let i = 0; i < 200 && !up && child.exitCode === null; i++) { await new Promise((r) => setTimeout(r, 150)); up = await fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false); }
    if (!up) throw new Error(`test API did not start (exit ${child.exitCode}):\n${log}`);
    const out = {};
    for (const o of [SHOP, API_HOST, EXTRA, `https://${RETIRED_HOST}`, 'https://evil.example', 'https://stitchly-lyart.vercel.app.evil.example']) {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/auth/me`, { method: 'OPTIONS', headers: { Origin: o, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
      out[o] = r.headers.get('access-control-allow-origin');
    }
    return out;
  } finally { const done = new Promise((r) => child.once('exit', r)); child.kill(); await done; }
};
const w = await origins(EXTRA);
check('an extra origin is allowed only when listed exactly', w[SHOP] === SHOP && w[EXTRA] === EXTRA && !w['https://evil.example'] && !w['https://stitchly-lyart.vercel.app.evil.example'], JSON.stringify(w));
const a = await origins('');
check('production setting: only Vercel allowed', a[SHOP] === SHOP && !a[API_HOST] && !a[EXTRA] && !a[`https://${RETIRED_HOST}`] && !a['https://evil.example'], JSON.stringify(a));

console.log(`\nPhase M storefront URL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
