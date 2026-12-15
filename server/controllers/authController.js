import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import generateToken from '../utils/generateToken.js';
import { customerRegisteredEvent, emitEvent } from '../services/automationEvents.js';
import { loginLimiter } from '../services/loginLimiter.js';
import { validateLoginInput, validateProfileInput, validateRegisterInput } from '../utils/validators.js';

// POST /api/auth/register — customers only
export const register = async (req, res) => {
  const { errors, data } = validateRegisterInput(req.body);
  if (Object.keys(errors).length > 0) {
    throw new ApiError(400, 'Please correct the highlighted fields', errors);
  }

  if (await User.exists({ email: data.email })) {
    throw new ApiError(409, 'An account with this email already exists', {
      email: 'This email is already registered — try logging in instead',
    });
  }

  // The role is ALWAYS "customer". Any role sent by the client is ignored,
  // so nobody can register as an admin.
  const user = await User.create({
    name: data.name,
    email: data.email,
    password: data.password, // hashed by the User model before saving
    phone: data.phone,
    role: 'customer',
  });

  // Email automation: tell n8n (if connected) about the new customer. Fire-and-forget — never blocks or fails registration.
  await emitEvent(() => customerRegisteredEvent(user));

  res.status(201).json({
    success: true,
    message: 'Account created successfully',
    token: generateToken(user),
    user: user.toJSON(),
  });
};

// Compared against when the e-mail is unknown, so that answer takes as long as a wrong password (same bcrypt cost as
// the User model) and the response time does not reveal which e-mails have an account
const UNKNOWN_USER_HASH = bcrypt.hashSync('no such account', 12);

// POST /api/auth/login — shared by admins and customers. Repeated failures are slowed down (services/loginLimiter.js).
export const login = async (req, res) => {
  const errors = validateLoginInput(req.body);
  if (Object.keys(errors).length > 0) {
    throw new ApiError(400, 'Please correct the highlighted fields', errors);
  }

  const email = req.body.email.trim().toLowerCase();
  let attempt;
  try {
    attempt = loginLimiter.begin(req.ip, email);
  } catch (error) {
    if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
    throw error;
  }
  let user;
  let correct;
  try {
    user = await User.findOne({ email }).select('+password');
    correct = user ? await user.matchPassword(req.body.password) : await bcrypt.compare(req.body.password, UNKNOWN_USER_HASH);
  } catch (error) {
    attempt.cancelled();
    throw error;
  }

  // Same message whether the email or the password is wrong, so attackers cannot discover accounts
  if (!user || !correct) {
    throw new ApiError(401, 'Invalid email or password');
  }
  attempt.succeeded();

  res.status(200).json({
    success: true,
    message: 'Login successful',
    token: generateToken(user),
    user: user.toJSON(),
  });
};

// GET /api/auth/me  (protected) — works for admins and customers
export const getMe = (req, res) => {
  res.status(200).json({ success: true, user: req.user });
};

// PUT /api/auth/me  (protected) — update own name, phone and address only
export const updateMe = async (req, res) => {
  const { errors, data } = validateProfileInput(req.body);
  if (Object.keys(errors).length > 0) {
    throw new ApiError(400, 'Please correct the highlighted fields', errors);
  }

  // Only whitelisted fields are written — email, role and password cannot be changed here
  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { name: data.name, phone: data.phone, address: data.address } },
    { returnDocument: 'after', runValidators: true }
  );

  res.status(200).json({ success: true, message: 'Profile updated', user });
};
