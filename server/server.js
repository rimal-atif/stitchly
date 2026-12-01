import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import connectDB from './config/db.js';
import { UPLOADS_ROOT, UPLOADS_URL } from './config/uploads.js';
import apiRoutes from './routes/index.js';
import { notFound, errorHandler } from './middleware/errorMiddleware.js';

// JWT authentication cannot work without a signing secret
if (!process.env.JWT_SECRET) {
  console.error('✖ JWT_SECRET is not set. Add it to server/.env (see server/.env.example).');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';

// Middleware
app.use(cors({ origin: CLIENT_URL, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Uploaded images (product/category photos) are served as static files
app.use(
  UPLOADS_URL,
  express.static(UPLOADS_ROOT, {
    index: false,
    dotfiles: 'deny',
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  })
);

// Routes
app.use('/api', apiRoutes);

// Error handling
app.use(notFound);
app.use(errorHandler);

const start = async () => {
  await connectDB(); // logs a clear message on failure; server still starts so /api/health stays reachable
  app.listen(PORT, () => {
    console.log(`✔ Server running in ${process.env.NODE_ENV || 'development'} mode on http://localhost:${PORT}`);
  });
};

start();
