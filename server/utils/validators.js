// Small, dependency-free validation helpers.

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isValidEmail = (value) => typeof value === 'string' && EMAIL_REGEX.test(value.trim());

// Validates the login request body. Returns an object of field errors (empty when valid).
export const validateLoginInput = ({ email, password } = {}) => {
  const errors = {};

  if (!email || typeof email !== 'string' || !email.trim()) {
    errors.email = 'Email is required';
  } else if (!isValidEmail(email)) {
    errors.email = 'Please enter a valid email address';
  }

  if (!password || typeof password !== 'string') {
    errors.password = 'Password is required';
  }

  return errors;
};

// ---------- Customer registration & profile ----------

const PHONE_REGEX = /^\+?[\d\s-]{7,20}$/;

// Note: any "role" in the request body is ignored — the controller always creates customers.
export const validateRegisterInput = (body = {}) => {
  const errors = {};
  const data = {
    name: typeof body.name === 'string' ? body.name.trim() : '',
    email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
    password: typeof body.password === 'string' ? body.password : '',
    phone: typeof body.phone === 'string' ? body.phone.trim() : '',
  };

  if (!data.name) errors.name = 'Full name is required';
  else if (data.name.length < 2) errors.name = 'Name must be at least 2 characters';
  else if (data.name.length > 80) errors.name = 'Name cannot exceed 80 characters';

  if (!data.email) errors.email = 'Email is required';
  else if (!isValidEmail(data.email)) errors.email = 'Please enter a valid email address';

  if (!data.password) errors.password = 'Password is required';
  else if (data.password.length < 8) errors.password = 'Password must be at least 8 characters';
  else if (data.password.length > 128) errors.password = 'Password cannot exceed 128 characters';
  else if (!/[A-Za-z]/.test(data.password) || !/\d/.test(data.password)) {
    errors.password = 'Password must contain at least one letter and one number';
  }

  if (data.phone && !PHONE_REGEX.test(data.phone)) errors.phone = 'Please enter a valid phone number';

  return { errors, data };
};

// Only these fields can be changed from the account page (never email, role or password here)
export const validateProfileInput = (body = {}) => {
  const errors = {};
  const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const address = body.address && typeof body.address === 'object' ? body.address : {};
  const data = {
    name: str(body.name, 200),
    phone: str(body.phone, 40),
    address: {
      street: str(address.street, 200),
      city: str(address.city, 80),
      province: str(address.province, 80),
      postalCode: str(address.postalCode, 20),
      country: 'Pakistan',
    },
  };

  if (!data.name) errors.name = 'Full name is required';
  else if (data.name.length < 2) errors.name = 'Name must be at least 2 characters';
  else if (data.name.length > 80) errors.name = 'Name cannot exceed 80 characters';

  if (data.phone && !PHONE_REGEX.test(data.phone)) errors.phone = 'Please enter a valid phone number';
  if (data.address.postalCode && !/^\d{4,10}$/.test(data.address.postalCode)) {
    errors.postalCode = 'Postal code should contain digits only';
  }

  return { errors, data };
};

// ---------- Shared helpers for form data ----------
// Multipart forms send everything as strings, so these helpers accept both strings and real values.

export const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const toBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
};

// Accepts an array, a JSON array string ('["S","M"]') or a comma-separated string ('S, M')
export const toStringList = (value) => {
  if (value === undefined || value === null || value === '') return [];
  let list = value;
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value);
    } catch {
      list = value.split(',');
    }
  }
  if (!Array.isArray(list)) list = [list];
  const cleaned = list.map((item) => String(item).trim()).filter(Boolean);
  // remove duplicates, ignoring letter case
  return cleaned.filter((item, i) => cleaned.findIndex((x) => x.toLowerCase() === item.toLowerCase()) === i);
};

const text = (value) => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim());

// ---------- Category ----------
export const validateCategoryInput = (body = {}) => {
  const errors = {};
  const data = {
    name: text(body.name),
    description: text(body.description),
    parentCategory: text(body.parentCategory) || null,
    isActive: toBoolean(body.isActive, true),
  };

  if (!data.name) errors.name = 'Category name is required';
  else if (data.name.length < 2) errors.name = 'Category name must be at least 2 characters';
  else if (data.name.length > 60) errors.name = 'Category name cannot exceed 60 characters';

  if (data.description.length > 500) errors.description = 'Description cannot exceed 500 characters';

  if (data.parentCategory && !/^[a-f\d]{24}$/i.test(data.parentCategory)) {
    errors.parentCategory = 'Parent category is not valid';
  }

  return { errors, data };
};

