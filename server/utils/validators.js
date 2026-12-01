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

