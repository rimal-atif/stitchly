// Chatwoot → WAHA callbacks. WAHA does not check Chatwoot's webhook signature itself, so this small gateway does:
//   POST /waha-callback/default/<app id>, signed by the WhatsApp inbox within the last 5 minutes, not seen before
//   → http://waha:3000/webhooks/chatwoot/default/<app id>. Nothing else is forwarded; WAHA's API and dashboard stay private.
// It logs event names and results only, never message contents.
import crypto from 'node:crypto';
import http from 'node:http';

const SECRET = process.env.CHATWOOT_WEBHOOK_SECRET || '';
const WAHA = process.env.WAHA_URL || 'http://waha:3000';
const PORT = Number(process.env.PORT || 8080);
const PATH = /^\/waha-callback\/default\/(app_[a-z0-9]{32})$/;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_AGE = 300; // seconds
if (SECRET.length < 20) throw new Error('CHATWOOT_WEBHOOK_SECRET is missing');

const seen = new Map(); // signature → time it can be forgotten
const firstTime = (signature) => {
  const now = Date.now();
  for (const [key, until] of seen) if (until < now) seen.delete(key);
  if (seen.has(signature)) return false;
  seen.set(signature, now + 2 * MAX_AGE * 1000);
  return true;
};

const signedByChatwoot = (headers, body) => {
  const timestamp = String(headers['x-chatwoot-timestamp'] || '');
  const signature = String(headers['x-chatwoot-signature'] || '');
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE) return false;
  const expected = Buffer.from(`sha256=${crypto.createHmac('sha256', SECRET).update(`${timestamp}.`).update(body).digest('hex')}`);
  const given = Buffer.from(signature);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};

const readBody = async (req) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

http.createServer(async (req, res) => {
  const reply = (status, note = '') => {
    res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' }).end(JSON.stringify({ success: status < 300 }));
    if (note) console.log(`${new Date().toISOString()} ${status} ${note}`);
  };
  try {
    if (req.method === 'GET' && req.url === '/healthz') return reply(200);
    const app = req.method === 'POST' && PATH.exec(req.url)?.[1];
    if (!app) return reply(404, 'other path or method');
    const body = await readBody(req);
    if (!body) return reply(413, 'too large');
    if (!signedByChatwoot(req.headers, body)) return reply(401, 'signature refused');
    let event;
    try { event = String(JSON.parse(body).event || ''); } catch { return reply(400, 'not JSON'); }
    event = event.replace(/[^a-z_.]/g, '').slice(0, 40);
    if (!firstTime(req.headers['x-chatwoot-signature'])) return reply(200, `${event} repeated, not forwarded`);
    const answer = await fetch(`${WAHA}/webhooks/chatwoot/default/${app}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(4000) });
    await answer.arrayBuffer();
    return reply(answer.ok ? 200 : 502, `${event} → WAHA ${answer.status}`);
  } catch (err) {
    return reply(502, `WAHA not reached (${err.name})`);
  }
}).listen(PORT, () => console.log(`callback gateway listening on ${PORT}`));
