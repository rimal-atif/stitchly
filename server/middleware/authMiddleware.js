import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';

/**
 * protect — requires a valid JWT in the header:  Authorization: Bearer <token>
 * Loads the user from the database and attaches it to req.user.
 */
export const protect = async (req, res, next) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    throw new ApiError(401, 'Not authorized: no token provided');
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    const message =
      error.name === 'TokenExpiredError'
        ? 'Session expired, please log in again'
        : 'Not authorized: invalid token';
    throw new ApiError(401, message);
  }

  // Re-check the database so deleted users or changed roles take effect immediately
  const user = await User.findById(decoded.id);
  if (!user) {
    throw new ApiError(401, 'Not authorized: user no longer exists');
  }

  req.user = user;
  next();
};

/**
 * authorize — allows only the listed roles. Use after protect.
 *   router.get('/stats', protect, authorize('admin'), handler)
 */
export const authorize =
  (...roles) =>
  (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      throw new ApiError(403, 'Forbidden: you do not have permission to access this resource');
    }
    next();
  };

// Shortcut for admin-only routes
export const adminOnly = authorize('admin');

// Customer-only features (wishlist, writing reviews). Admins get a clear 403.
export const customerOnly = (req, res, next) => {
  if (req.user?.role !== 'customer') {
    throw new ApiError(403, 'This feature is only available to customer accounts');
  }
  next();
};

/**
 * optionalAuth — for public pages that show a little extra to logged-in users
 * (e.g. "your review" on a product). Never blocks the request:
 * a missing or invalid token simply means "guest".
 */
export const optionalAuth = async (req, res, next) => {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme === 'Bearer' && token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      req.user = (await User.findById(decoded.id)) || undefined;
    } catch {
      req.user = undefined;
    }
  }
  next();
};
