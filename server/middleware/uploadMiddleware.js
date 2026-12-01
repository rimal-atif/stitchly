import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import ApiError from '../utils/ApiError.js';
import { ALLOWED_IMAGE_TYPES, MAX_IMAGE_SIZE_MB, UPLOADS_ROOT } from '../config/uploads.js';

/**
 * Builds a multer instance that stores images in server/uploads/<folder>.
 * - Only JPEG, PNG and WebP are accepted
 * - Files get a random name (the original filename is never used on disk)
 * - Size and count limits are enforced
 */
const createImageUpload = (folder, maxFiles) => {
  const destination = path.join(UPLOADS_ROOT, folder);
  fs.mkdirSync(destination, { recursive: true });

  return multer({
    storage: multer.diskStorage({
      destination,
      filename: (req, file, cb) => {
        const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ALLOWED_IMAGE_TYPES[file.mimetype]}`;
        cb(null, name);
      },
    }),
    limits: { fileSize: MAX_IMAGE_SIZE_MB * 1024 * 1024, files: maxFiles, fields: 30 },
    fileFilter: (req, file, cb) => {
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
    const handle = await fsp.open(file.path, 'r');
    const buffer = Buffer.alloc(12);
    await handle.read(buffer, 0, 12, 0);
    await handle.close();

    if (!SIGNATURES[file.mimetype]?.(buffer)) {
      await Promise.all(files.map((f) => fsp.unlink(f.path).catch(() => {})));
      throw new ApiError(400, `"${file.originalname}" is not a valid JPEG, PNG or WebP image`);
    }
  }
  next();
};

export const productImagesUpload = (maxFiles) => createImageUpload('products', maxFiles).array('images', maxFiles);
export const categoryImageUpload = () => createImageUpload('categories', 1).single('image');
