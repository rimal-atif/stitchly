import fs from 'node:fs/promises';
import path from 'node:path';
import { UPLOADS_ROOT, UPLOADS_URL, UPLOAD_STORAGE } from '../config/uploads.js';
import { deleteFromGridfs } from './gridfsStorage.js';

// Converts a saved multer file to the public path stored in MongoDB, e.g. /uploads/products/abc.webp
// (In GridFS mode the upload middleware has already set file.publicPath.)
export const toPublicPath = (file) =>
  file.publicPath || `${UPLOADS_URL}/${path.relative(UPLOADS_ROOT, file.path).split(path.sep).join('/')}`;

// Deletes previously uploaded files. Only touches files inside server/uploads (no path traversal).
export const deleteUploadedFiles = async (publicPaths = []) => {
  if (UPLOAD_STORAGE === 'gridfs') {
    try {
      await deleteFromGridfs(publicPaths.filter((p) => typeof p === 'string' && p.startsWith(`${UPLOADS_URL}/`)));
    } catch (error) {
      console.error('Could not delete stored images:', error.message);
    }
    return;
  }
  await Promise.all(
    publicPaths
      .filter((p) => typeof p === 'string' && p.startsWith(`${UPLOADS_URL}/`))
      .map(async (p) => {
        const absolute = path.resolve(UPLOADS_ROOT, p.slice(UPLOADS_URL.length + 1));
        if (!absolute.startsWith(UPLOADS_ROOT + path.sep)) return;
        try {
          await fs.unlink(absolute);
        } catch (error) {
          if (error.code !== 'ENOENT') console.error('Could not delete file', absolute, error.message);
        }
      })
  );
};
