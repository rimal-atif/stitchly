import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import connectDB, { keepRetryingConnection } from './config/db.js';
import { UPLOADS_ROOT, UPLOADS_URL, UPLOAD_STORAGE } from './config/uploads.js';
import { serveGridfsUploads } from './utils/gridfsStorage.js';
import apiRoutes from './routes/index.js';
import { startSupportRetry } from './services/supportSyncService.js';
import { startWhatsAppRetry } from './services/whatsappService.js';
import { notFound, errorHandler } from './middleware/errorMiddleware.js';
import { ensureAutomationIndexes } from './services/automationReadiness.js';

// JWT authentication cannot work without a signing secret
if (!process.env.JWT_SECRET) {
  console.error('✖ JWT_SECRET is not set. Add it to server/.env (see server/.env.example).');
  process.exit(1);
}

// In production every email link and the CORS rule come from CLIENT_URL — never fall back to localhost there
if (process.env.NODE_ENV === 'production' && !/^https:\/\/(?!localhost|127\.)/i.test((process.env.CLIENT_URL || '').trim())) {
  console.error('✖ CLIENT_URL must be the public https address of the storefront when NODE_ENV=production.');
  process.exit(1);
}

const app = express();

// Behind a reverse proxy (Caddy on the Azure VM) the visitor's address is in X-Forwarded-For. Trusting exactly one proxy hop
// gives each visitor their own req.ip, which the rate limiters rely on. Local development trusts nothing.
const trustProxy = process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? '1' : '0');
app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
app.disable('x-powered-by');
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';

// The same local frontend can be opened as localhost, 127.0.0.1 or [::1]; allow all three spellings of
// CLIENT_URL (same protocol and port) so products load whichever address is in the browser bar.
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const allowedOrigins = new Set(
  CLIENT_URL.split(',').map((u) => u.trim()).filter(Boolean).flatMap((u) => {
    const url = new URL(u);
    if (!LOOPBACK.test(url.hostname)) return [url.origin];
    const port = url.port ? `:${url.port}` : '';
    return ['localhost', '127.0.0.1', '[::1]'].map((h) => `${url.protocol}//${h}${port}`);
  })
);

// Additional storefront origins allowed to call the API from the browser (e.g. the Vercel frontend), comma separated:
//   CORS_EXTRA_ORIGINS=https://stitchly.vercel.app
// Exact origins only — no wildcards, no paths; in production only https. CLIENT_URL (first entry) stays the address
// used in e-mail links. Requests without an Origin header (server-to-server, n8n, curl) are unaffected, as before.
for (const raw of (process.env.CORS_EXTRA_ORIGINS || '').split(',').map((u) => u.trim()).filter(Boolean)) {
  let url;
  try { url = new URL(raw); } catch { url = null; }
  const ok = url && !raw.includes('*') && url.origin === raw.replace(/\/+$/, '') && (url.protocol === 'https:' || process.env.NODE_ENV !== 'production');
  if (!ok) {
    console.error(`✖ CORS_EXTRA_ORIGINS: "${raw}" is not an exact ${process.env.NODE_ENV === 'production' ? 'https ' : ''}origin (scheme://host[:port], no path, no wildcard) — ignored.`);
    continue;
  }
  allowedOrigins.add(url.origin);
}

// Middleware
app.use(cors({ origin: (origin, cb) => cb(null, !origin || allowedOrigins.has(origin)), credentials: true }));
app.use(
  express.json({
    limit: '1mb',
    // The n8n automation API signs the exact request body, so keep the raw text for those routes only
    verify: (req, _res, buf) => {
      // (the Chatwoot webhook is signed the same way)
      if (req.originalUrl.startsWith('/api/automation/') || req.originalUrl.startsWith('/api/support/chatwoot/')) req.rawBody = buf.toString('utf8');
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Uploaded images (product/category photos): static files locally, MongoDB GridFS on the hosted server
if (UPLOAD_STORAGE === 'gridfs') {
  app.use(UPLOADS_URL, serveGridfsUploads);
} else {
  app.use(
    UPLOADS_URL,
    express.static(UPLOADS_ROOT, {
      index: false,
      dotfiles: 'deny',
      setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
    })
  );
}

// Routes
app.use('/api', apiRoutes);

// Error handling
app.use(notFound);
app.use(errorHandler);

const start = async () => {
  // Logs a clear message on failure; the server still starts so /api/health stays reachable, and the connection
  // is retried in the background (a hosted database can be briefly unreachable while the service starts).
  if (!(await connectDB())) keepRetryingConnection();
  // Build + verify the automation indexes in the background. Only /api/automation/* waits for this (503 until
  // it succeeds); the shop starts immediately and keeps working even if it fails.
  ensureAutomationIndexes();
  // Copies to Chatwoot whatever could not reach it before (outage, restart), every minute
  startSupportRetry();
  // WhatsApp questions and answers that an outage or a restart left behind
  startWhatsAppRetry();
  app.listen(PORT, () => {
    console.log(`✔ Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT} (images: ${UPLOAD_STORAGE})`);
  });
};

start();
