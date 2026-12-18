/*
 * Hands the report of the VM's health check (scripts/health.sh, JSON on standard input) to the API in this container, signed
 * like a request of n8n, so the secret never leaves the container. Prints "handled", "disabled" or "failed" and nothing else.
 *   docker compose exec -T api node scripts/sendHostReport.js < report.json
 */
import crypto from 'node:crypto';

const PATH = '/api/automation/monitoring/report';

const read = async () => {
  let text = '';
  for await (const part of process.stdin) {
    text += part;
    if (text.length > 20000) throw new Error('too long');
  }
  return JSON.stringify(JSON.parse(text));
};

try {
  const body = await read();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(24).toString('hex');
  const signature = `sha256=${crypto.createHmac('sha256', process.env.N8N_INBOUND_SECRET).update(`${timestamp}.${nonce}.POST.${PATH}.${body}`).digest('hex')}`;
  const res = await fetch(`http://127.0.0.1:${process.env.PORT || 5000}${PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Stitchly-Timestamp': timestamp, 'X-Stitchly-Nonce': nonce, 'X-Stitchly-Signature': signature },
    body,
    signal: AbortSignal.timeout(40000),
  });
  const out = res.ok ? await res.json() : null;
  console.log(out?.handled ? 'handled' : out?.success ? 'disabled' : 'failed');
} catch {
  console.log('failed');
}
