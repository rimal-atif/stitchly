// Phase Z — "Continue with Google" (docs/GOOGLE-LOGIN.md)
//
// Isolation: a SEPARATE test database ("<your db>_google_test"), dropped again at the end, and a copy of the API on port 5103.
// Google is never contacted: the copy is started with Google's certificates replaced by a key made here,
// so the real signature, audience, issuer and expiry checks of Google's library run on tokens signed here.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(SERVER + 'package.json');
require('dotenv').config({ path: SERVER + '.env', quiet: true });
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const PORT = 5103;
const CLIENT_ID = '123456789-testclient.apps.googleusercontent.com';

const mainUri = process.env.MONGO_URI;
const testUri = new URL(mainUri);
const TEST_DB = `${testUri.pathname.replace(/^\//, '') || 'test'}_google_test`;
testUri.pathname = `/${TEST_DB}`;

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra && !cond ? '  ' + String(extra).slice(0, 600) : ''}`); };
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const mainConn = await mongoose.createConnection(mainUri).asPromise();
const hashUsers = async () => crypto.createHash('sha256').update(mongoose.mongo.BSON.EJSON.stringify(await mainConn.db.collection('users').find().sort({ _id: 1 }).toArray())).digest('hex');
const realBefore = await hashUsers();
await mongoose.connect(testUri.toString());
const db = mongoose.connection.db;
const dropTestDb = async () => {
  if (db.databaseName !== TEST_DB || !TEST_DB.endsWith('_google_test')) throw new Error('refusing to drop a non-test database');
  await db.dropDatabase();
};
await dropTestDb();

// The key "Google" signs with, and another one
const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const [google, stranger] = [pair(), pair()];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stitchly-google-'));
const preload = path.join(dir, 'fake-certs.mjs');
fs.writeFileSync(preload, `import { createRequire } from 'node:module';
const { OAuth2Client } = createRequire(${JSON.stringify(SERVER + 'package.json')})('google-auth-library');
OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => {
  if (process.env.TEST_GOOGLE_DOWN) throw new Error('Failed to retrieve verification certificates: offline');
  return { certs: { k1: ${JSON.stringify(google.publicKey)} }, format: 'PEM' };
};
`);

let api = null, log = '';
const start = async (env = {}) => {
  api = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'server.js'], { cwd: SERVER, env: { ...process.env, NODE_ENV: 'test', PORT: String(PORT), MONGO_URI: testUri.toString(), GOOGLE_CLIENT_ID: CLIENT_ID, N8N_WEBHOOK_BASE_URL: '', BREVO_API_KEY: '', GEMINI_API_KEY: '', CHATWOOT_BASE_URL: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  api.stdout.on('data', (d) => { log += d; });
  api.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) return; } catch { /* starting */ }
  }
  throw new Error(`test API did not start:\n${log}`);
};
const stop = async () => { if (!api) return; const gone = new Promise((r) => api.once('exit', r)); api.kill(); await gone; api = null; };
// A fresh visitor address per call, so that the request limits of other tests do not matter
let visitor = 0;
const call = async (method, url, json, { token, ip } = {}) => {
  visitor += 1;
  const r = await fetch(`http://127.0.0.1:${PORT}/api${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip || `10.1.${visitor >> 8}.${visitor & 255}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: r.status, data: await r.json() };
};
const nonce = async () => (await call('GET', '/auth/google')).data.nonce;
const idToken = async (claims = {}, { key = google.privateKey, kid = 'k1', algorithm = 'RS256' } = {}) => {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: 'https://accounts.google.com', aud: CLIENT_ID, azp: CLIENT_ID, sub: 'g-1', email: 'new@gl.test', email_verified: true, name: 'New Customer', iat: now, exp: now + 3600, nonce: await nonce(), ...claims };
  return jwt.sign(JSON.parse(JSON.stringify(payload)), key, { algorithm, keyid: kid });
};
const signIn = async (claims, options) => call('POST', '/auth/google', { credential: await idToken(claims, options) });
const users = db.collection('users');

try {
  await start({ GOOGLE_CLIENT_ID: '' });
  console.log('\n--- 1. Not configured');
  eq('the button is not offered', (await call('GET', '/auth/google')).data, { success: true, enabled: false });
  eq('sign-in and linking answer 503', [(await call('POST', '/auth/google', { credential: 'x' })).status, (await call('POST', '/auth/google/link', { credential: 'x', password: 'y' })).status], [503, 503]);
  const reg = { name: 'Password Customer', email: 'old@gl.test', password: 'Password123' };
  eq('normal registration and login work', [(await call('POST', '/auth/register', reg)).status, (await call('POST', '/auth/login', reg)).status], [201, 200]);
  await stop();
  await start({ GOOGLE_CLIENT_ID: 'my-secret-GOCSPX' });
  eq('a malformed client ID counts as not configured and is not shown', (await call('GET', '/auth/google')).data, { success: true, enabled: false });
  await stop();
  await start({ TRUST_PROXY: '1' });

  console.log('\n--- 2. New and returning customers');
  const settings = (await call('GET', '/auth/google')).data;
  eq('the settings have the public client ID and nothing else', [settings.clientId, Object.keys(settings)], [CLIENT_ID, ['success', 'enabled', 'clientId', 'nonce']]);
  let r = await signIn({});
  eq('a new customer', [r.status, r.data.user.role, r.data.user.email, r.data.user.name], [201, 'customer', 'new@gl.test', 'New Customer']);
  check('the answer has no password and no Google id', !('password' in r.data.user) && !('googleId' in r.data.user));
  const id = r.data.user._id;
  const me = await call('GET', '/auth/me', undefined, { token: r.data.token });
  check('the normal Stitchly login token', me.status === 200 && me.data.user._id === id && !('googleId' in me.data.user));
  eq('the same events as a normal registration', await db.collection('automationevents').countDocuments({ type: 'customer.registered' }), 2);
  r = await signIn({});
  eq('again: the same account', [r.status, r.data.user._id, await users.countDocuments({ email: 'new@gl.test' })], [200, id, 1]);
  r = await signIn({ email: 'changed@gl.test' });
  eq('with a changed Google address: still the same account', [r.data.user._id, r.data.user.email], [id, 'new@gl.test']);
  eq('an account made with Google cannot be opened with a guessed password', [(await call('POST', '/auth/login', { email: 'new@gl.test', password: 'undefined' })).status, (await call('POST', '/auth/login', { email: 'new@gl.test', password: 'Password123' })).status], [401, 401]);
  eq('registering the same address again is refused', (await call('POST', '/auth/register', { ...reg, email: 'new@gl.test' })).status, 409);
  const many = await Promise.all(Array.from({ length: 6 }, () => signIn({ sub: 'g-many', email: 'many@gl.test' })));
  eq('six first sign-ins at once make one account', [many.every((x) => x.status < 300), new Set(many.map((x) => x.data.user?._id)).size, await users.countDocuments({ email: 'many@gl.test' })], [true, 1, 1]);
  r = await signIn({ sub: 'g-noname', email: 'NoName@GL.test', name: undefined });
  eq('without a name, and with capitals in the address', [r.data.user.name, r.data.user.email], ['noname', 'noname@gl.test']);
  r = await call('POST', '/auth/google', { credential: await idToken({ sub: 'g-extra', email: 'extra@gl.test' }), role: 'admin', email: 'admin@gl.test', name: 'Boss' });
  eq('anything else the browser sends is ignored', [r.data.user.role, r.data.user.email], ['customer', 'extra@gl.test']);

  console.log('\n--- 3. Tokens that are refused');
  const before = await users.countDocuments();
  const bad = { sub: 'g-bad', email: 'bad@gl.test' };
  for (const [name, make, want] of [
    ['no token', () => undefined, 400], ['an empty token', () => '', 400], ['an object', () => ({ $ne: '' }), 400], ['not a token', () => 'abc.def.ghi', 401], ['a very long text', () => 'a'.repeat(9000), 400],
    ['signed by somebody else', () => idToken(bad, { key: stranger.privateKey }), 401], ['an unknown key', () => idToken(bad, { kid: 'k2' }), 401],
    ['for another application', () => idToken({ ...bad, aud: '999-other.apps.googleusercontent.com' }), 401], ['from another issuer', () => idToken({ ...bad, iss: 'https://evil.example' }), 401],
    ['expired', () => idToken({ ...bad, iat: Math.floor(Date.now() / 1000) - 9000, exp: Math.floor(Date.now() / 1000) - 5400 }), 401],
    ['without a nonce', () => idToken({ ...bad, nonce: undefined }), 401], ['with a made-up nonce', () => idToken({ ...bad, nonce: `${Date.now()}.abc.def` }), 401],
    ['with an address that Google has not verified', () => idToken({ ...bad, email_verified: false }), 403], ['with "true" as text', () => idToken({ ...bad, email_verified: 'true' }), 403], ['without an address', () => idToken({ ...bad, email: undefined }), 403],
    ['changed after signing', async () => { const [h, p, s] = (await idToken(bad)).split('.'); const c = JSON.parse(Buffer.from(p, 'base64url')); c.email = 'old@gl.test'; return [h, Buffer.from(JSON.stringify(c)).toString('base64url'), s].join('.'); }, 401],
    ['unsigned (alg none)', async () => `${Buffer.from('{"alg":"none","kid":"k1"}').toString('base64url')}.${(await idToken(bad)).split('.')[1]}.`, 401],
  ]) { const x = await call('POST', '/auth/google', { credential: await make() }); check(name, x.status === want && !x.data.token, `${x.status} ${x.data.message}`); }
  const old = (() => { const value = `${Date.now() - 31 * 60e3}.abcdef`; return `${value}.${crypto.createHmac('sha256', process.env.JWT_SECRET).update(`google-nonce:${value}`).digest('base64url')}`; })();
  eq('an old nonce', (await signIn({ ...bad, nonce: old })).status, 401);
  const once = await idToken({});
  eq('the same token a second time', [(await call('POST', '/auth/google', { credential: once })).status, (await call('POST', '/auth/google', { credential: once })).status], [200, 401]);
  eq('none of them made an account', await users.countDocuments(), before);

  console.log('\n--- 4. An address that already has an account');
  const claims = { sub: 'g-old', email: 'old@gl.test', name: 'Somebody' };
  r = await signIn(claims);
  eq('it is not opened: the password is asked', [r.status, r.data.errors, r.data.token], [409, { link: 'old@gl.test' }, undefined]);
  check('nothing was connected', !(await users.findOne({ email: 'old@gl.test' })).googleId);
  const credential = await idToken(claims);
  eq('a wrong or missing password', [(await call('POST', '/auth/google/link', { credential, password: 'wrong' })).status, (await call('POST', '/auth/google/link', { credential })).status, (await call('POST', '/auth/google/link', { credential, password: { $ne: '' } })).status], [401, 400, 400]);
  eq('an address that is not verified cannot be connected', (await call('POST', '/auth/google/link', { credential: await idToken({ ...claims, email_verified: false }), password: reg.password })).status, 403);
  r = await call('POST', '/auth/google/link', { credential, password: reg.password });
  eq('with the right password it is connected, with its own name', [r.status, r.data.user.email, r.data.user.name, Boolean(r.data.token)], [200, 'old@gl.test', 'Password Customer', true]);
  const oldId = r.data.user._id;
  eq('the token works only once', (await call('POST', '/auth/google/link', { credential, password: reg.password })).status, 401);
  r = await signIn(claims);
  eq('from now on Google opens it directly', [r.status, r.data.user._id], [200, oldId]);
  eq('the password still works', (await call('POST', '/auth/login', reg)).data.user._id, oldId);
  eq('another Google account with that address is refused', [(await signIn({ ...claims, sub: 'g-other' })).status, (await call('POST', '/auth/google/link', { credential: await idToken({ ...claims, sub: 'g-other' }), password: reg.password })).status], [409, 409]);
  eq('no duplicate accounts', await users.countDocuments({ email: 'old@gl.test' }), 1);
  await call('POST', '/auth/register', { ...reg, email: 'guess@gl.test' });
  const guess = { sub: 'g-guess', email: 'guess@gl.test' };
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await call('POST', '/auth/google/link', { credential: await idToken(guess), password: `wrong${i}` }, { ip: '10.9.9.9' })).status);
  eq('guessing the password is limited like the login', statuses, [...Array(10).fill(401), 429]);
  const flood = [];
  for (let i = 0; i < 31; i++) flood.push((await call('POST', '/auth/google', { credential: 'x' }, { ip: '10.9.9.8' })).status);
  eq('so are sign-in attempts', [flood.slice(0, 30).every((s) => s === 401), flood[30]], [true, 429]);

  console.log('\n--- 5. Admins');
  await call('POST', '/auth/register', { ...reg, email: 'admin@gl.test' });
  await users.updateOne({ email: 'admin@gl.test' }, { $set: { role: 'admin' } });
  const boss = { sub: 'g-boss', email: 'admin@gl.test' };
  r = await signIn(boss);
  eq('an admin cannot sign in with Google', [r.status, r.data.token], [403, undefined]);
  r = await call('POST', '/auth/google/link', { credential: await idToken(boss), password: reg.password });
  eq('… nor connect it, even with the password', [r.status, r.data.token, (await users.findOne({ email: 'admin@gl.test' })).googleId], [403, undefined, undefined]);
  await users.updateOne({ email: 'many@gl.test' }, { $set: { role: 'admin' } });
  eq('a customer who becomes an admin cannot use it any more', (await signIn({ sub: 'g-many', email: 'many@gl.test' })).status, 403);
  const customerToken = (await signIn({})).data.token;
  eq('a Google customer gets no admin page', (await call('GET', '/admin/orders', undefined, { token: customerToken })).status, 403);
  eq('the admin password login works', (await call('POST', '/auth/login', { email: 'admin@gl.test', password: reg.password })).data.user.role, 'admin');
  const index = (await users.indexes()).find((i) => i.key.googleId);
  eq('one account per Google user is enforced by the database', [index?.unique, Boolean(index?.partialFilterExpression)], [true, true]);
  await stop();

  await start({ TEST_GOOGLE_DOWN: '1' });
  r = await signIn({});
  eq('Google not reachable: 503, not a refused login', [r.status, r.data.message, Boolean(r.data.token)], [503, 'Google could not be reached. Please try again in a moment.', false]);
  check('the log has no token, address or certificate', !/eyJ|@gl\.test|BEGIN/.test(log));
} catch (error) {
  check('ran to the end without crashing', false, error.stack);
} finally {
  await stop();
  await dropTestDb();
  fs.rmSync(dir, { recursive: true, force: true });
}
check('real database unchanged', (await hashUsers()) === realBefore);
await mongoose.disconnect();
await mainConn.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
