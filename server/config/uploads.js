import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// All uploaded files live in server/uploads and are served at /uploads
export const UPLOADS_ROOT = path.resolve(__dirname, '..', 'uploads');
export const UPLOADS_URL = '/uploads';

export const ALLOWED_IMAGE_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

export const MAX_IMAGE_SIZE_MB = 2;
export const MAX_PRODUCT_IMAGES = 6;
