import path from 'node:path';
import mongoose from 'mongoose';
import { GRIDFS_BUCKET } from '../config/uploads.js';

/*
 * Image storage in MongoDB GridFS (used when UPLOAD_STORAGE=gridfs, i.e. on the hosted server, whose disk is
 * temporary). Each file is stored under its public path as the filename, e.g. "/uploads/products/123-ab.jpg",
 * so the paths saved on products/categories are the same in both storage modes.
 */

const CONTENT_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml' };
// Only "/uploads/<folder>/<file>" with safe characters — no traversal, no odd names
const SAFE_PATH = /^\/uploads\/[a-z0-9-]+(\/[a-z0-9-]+)?\/[A-Za-z0-9._-]+$/;

const bucket = () => {
  if (mongoose.connection.readyState !== 1) throw new Error('MongoDB is not connected');
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: GRIDFS_BUCKET });
};

export const contentTypeFor = (publicPath) => CONTENT_TYPES[path.extname(publicPath).toLowerCase()] || 'application/octet-stream';

/** Stores one file. Resolves when the upload has finished. */
export const saveToGridfs = (publicPath, buffer, contentType = contentTypeFor(publicPath)) =>
  new Promise((resolve, reject) => {
    if (!SAFE_PATH.test(publicPath)) return reject(new Error('Unsafe upload path'));
    const stream = bucket().openUploadStream(publicPath, { metadata: { contentType } });
    stream.once('error', reject);
    stream.once('finish', () => resolve(stream.id));
    stream.end(buffer);
  });

/** Deletes every stored copy of the given public paths (missing files are ignored). */
export const deleteFromGridfs = async (publicPaths = []) => {
  const b = bucket();
  for (const p of publicPaths) {
    if (typeof p !== 'string' || !SAFE_PATH.test(p)) continue;
    const files = await b.find({ filename: p }).project({ _id: 1 }).toArray();
    for (const f of files) {
      try {
        await b.delete(f._id);
      } catch (error) {
        console.error('Could not delete stored image', p, error.message);
      }
    }
  }
};

/**
 * Express handler mounted at /uploads: streams an image from GridFS.
 * File names are unique (timestamp + random), so responses can be cached by browsers for a year.
 */
export const serveGridfsUploads = async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const publicPath = `/uploads${req.path}`;
  if (!SAFE_PATH.test(publicPath)) return res.status(404).end();
  try {
    const b = bucket();
    const [file] = await b.find({ filename: publicPath }).sort({ uploadDate: -1 }).limit(1).toArray();
    if (!file) return res.status(404).end();
    const etag = `"${file._id}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.setHeader('Content-Type', file.metadata?.contentType || contentTypeFor(publicPath));
    res.setHeader('Content-Length', file.length);
    if (req.method === 'HEAD') return res.end();
    b.openDownloadStream(file._id)
      .once('error', () => res.destroy())
      .pipe(res);
  } catch (error) {
    if (mongoose.connection.readyState !== 1) return res.status(503).end();
    next(error);
  }
};
