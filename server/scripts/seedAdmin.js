/**
 * Creates the initial admin account from environment variables.
 * Safe to run any number of times: it never creates duplicates.
 *
 *   cd server
 *   npm run seed:admin
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import User from '../models/User.js';
import { isValidEmail } from '../utils/validators.js';

const run = async () => {
  const name = process.env.ADMIN_NAME?.trim();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;

  if (!name || !email || !password) {
    console.error('✖ ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD must all be set in server/.env');
    return 1;
  }
  if (!isValidEmail(email)) {
    console.error('✖ ADMIN_EMAIL is not a valid email address');
    return 1;
  }
  if (password.length < 8) {
    console.error('✖ ADMIN_PASSWORD must be at least 8 characters');
    return 1;
  }

  if (!(await connectDB())) return 1;

  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role === 'admin') {
      console.log(`ℹ Admin ${email} already exists — nothing to do.`);
      return 0;
    }
    console.error(`✖ ${email} already belongs to a ${existing.role} account. Use a different ADMIN_EMAIL.`);
    return 1;
  }

  // The User model hashes the password automatically before saving
  await User.create({ name, email, password, role: 'admin' });
  console.log(`✔ Admin account created for ${email}`);
  return 0;
};

run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error('✖ Seeding failed:', error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
