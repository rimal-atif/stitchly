import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import ApiError from '../utils/ApiError.js';
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_SIZE_MB, UPLOADS_ROOT, UPLOADS_URL, UPLOAD_STORAGE } from '../config/uploads.js';
import { deleteFromGridfs, saveToGridfs } from '../utils/gridfsStorage.js';

/**
 * Builds a multer instance for images in the folder <folder>:
 *   disk mode   -> written to server/uploads/<folder>
 *   gridfs mode -> kept in memory, checked, then stored in GridFS by verifyImages (hosted server)
 * - Only JPEG, PNG and WebP are accepted
 * - Files get a random name (the original filename is never used on disk)
 * - Size and count limits are enforced
 */
const randomName = (file) => `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ALLOWED_IMAGE_TYPES[file.mimetype]}`;

const createImageUpload = (folder, maxFiles) => {
  let storage;
  if (UPLOAD_STORAGE === 'gridfs') {
    storage = multer.memoryStorage();
  } else {
    const destination = path.join(UPLOADS_ROOT, folder);
    fs.mkdirSync(destination, { recursive: true });
    storage = multer.diskStorage({ destination, filename: (req, file, cb) => cb(null, randomName(file)) });
  }

  return multer({
    storage,
    limits: { fileSize: MAX_IMAGE_SIZE_MB * 1024 * 1024, files: maxFiles, fields: 30 },
    fileFilter: (req, file, cb) => {
      file.uploadFolder = folder;
      if (ALLOWED_IMAGE_TYPES[file.mimetype]) return cb(null, true);
      cb(new ApiError(400, 'Only JPEG, PNG and WebP images are allowed'));
    },
  });
};

// Real file signatures ("magic bytes") — stops renamed non-image files
const SIGNATURES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
};

const collectFiles = (req) => [...(req.files || []), ...(req.file ? [req.file] : [])];

// Runs after multer: checks every uploaded file really is the image type it claims to be
export const verifyImages = async (req, res, next) => {
  const files = collectFiles(req);
  for (const file of files) {
    let buffer;
    if (file.buffer) {
      buffer = file.buffer.subarray(0, 12);
    } else {
      const handle = await fsp.open(file.path, 'r');
      buffer = Buffer.alloc(12);
      await handle.read(buffer, 0, 12, 0);
      await handle.close();
    }

    if (!SIGNATURES[file.mimetype]?.(buffer)) {
      if (!file.buffer) await Promise.all(files.map((f) => (f.path ? fsp.unlink(f.path).catch(() => {}) : null)));
      throw new ApiError(400, `"${file.originalname}" is not a valid JPEG, PNG or WebP image`);
    }
  }

  // GridFS mode: store the checked images; the controllers then use file.publicPath like a disk path
  if (UPLOAD_STORAGE === 'gridfs' && files.length) {
    const saved = [];
    try {
      for (const file of files) {
        const publicPath = `${UPLOADS_URL}/${file.uploadFolder}/${randomName(file)}`;
        await saveToGridfs(publicPath, file.buffer, file.mimetype);
        file.publicPath = publicPath;
        file.buffer = undefined; // free the memory early
        saved.push(publicPath);
      }
    } catch (error) {
      await deleteFromGridfs(saved).catch(() => {});
      throw new ApiError(503, 'Images could not be stored right now. Please try again.');
    }
  }
  next();
};

export const productImagesUpload = (maxFiles) => createImageUpload('products', maxFiles).array('images', maxFiles);
export const categoryImageUpload = () => createImageUpload('categories', 1).single('image');
