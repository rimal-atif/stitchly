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
      street: str(address.street, 250),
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

// ---------- Reviews ----------
export const validateReviewInput = (body = {}, { min = 10, max = 1000 } = {}) => {
  const errors = {};
  const rating = Number(body.rating);
  const comment = typeof body.comment === 'string' ? body.comment.trim() : '';

  if (body.rating === undefined || body.rating === null || body.rating === '' || !Number.isInteger(rating)) {
    errors.rating = 'Please choose a rating from 1 to 5 stars';
  } else if (rating < 1 || rating > 5) {
    errors.rating = 'Rating must be between 1 and 5';
  }

  if (!comment) errors.comment = 'Please write a short review';
  else if (comment.length < min) errors.comment = `Your review must be at least ${min} characters`;
  else if (comment.length > max) errors.comment = `Your review cannot exceed ${max} characters`;

  return { errors, data: { rating, comment } };
};

// ---------- Checkout ----------
// Pakistani mobile number: 03XXXXXXXXX, +923XXXXXXXXX or 00923XXXXXXXXX (spaces/dashes allowed)
export const normalizePakistaniMobile = (value = '') => {
  const digits = String(value).replace(/[\s-]/g, '');
  const match = digits.match(/^(?:\+92|0092|0)(3\d{9})$/);
  return match ? `0${match[1]}` : null; // stored as 03XXXXXXXXX
};

export const validateCheckoutInput = (body = {}) => {
  const errors = {};
  const a = body.deliveryAddress && typeof body.deliveryAddress === 'object' ? body.deliveryAddress : {};
  const str = (v) => (typeof v === 'string' ? v.trim() : '');

  const data = {
    deliveryAddress: {
      fullName: str(a.fullName),
      phone: str(a.phone),
      email: str(a.email).toLowerCase(),
      street: str(a.street),
      city: str(a.city),
      province: str(a.province),
      postalCode: str(a.postalCode),
    },
    customerNotes: str(body.customerNotes),
    paymentMethod: str(body.paymentMethod) || 'Cash on Delivery',
  };
  const d = data.deliveryAddress;

  if (!d.fullName) errors.fullName = 'Full name is required';
  else if (d.fullName.length < 2 || d.fullName.length > 80) errors.fullName = 'Name must be 2–80 characters';

  if (!d.phone) errors.phone = 'Phone number is required';
  else {
    const phone = normalizePakistaniMobile(d.phone);
    if (!phone) errors.phone = 'Enter a valid Pakistani mobile number, e.g. 0300 1234567';
    else d.phone = phone;
  }

  if (!d.email) errors.email = 'Email is required';
  else if (!isValidEmail(d.email)) errors.email = 'Please enter a valid email address';

  if (!d.street) errors.street = 'Delivery address is required';
  else if (d.street.length < 5) errors.street = 'Please enter your complete address (house, street, area)';
  else if (d.street.length > 250) errors.street = 'Address cannot exceed 250 characters';

  if (!d.city) errors.city = 'City is required';
  else if (d.city.length > 60) errors.city = 'City cannot exceed 60 characters';

  if (d.province.length > 60) errors.province = 'Province cannot exceed 60 characters';
  if (d.postalCode && !/^\d{4,10}$/.test(d.postalCode)) errors.postalCode = 'Postal code should contain digits only';
  if (data.customerNotes.length > 500) errors.customerNotes = 'Instructions cannot exceed 500 characters';

  if (data.paymentMethod !== 'Cash on Delivery') errors.paymentMethod = 'Only Cash on Delivery is available';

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

// ---------- Product ----------
export const MAX_PRICE = 10000000;
/** Regular and sale price (PKR, whole rupees). Empty sale price = no sale. Returns { errors, data: { price, salePrice } }. */
export const validatePriceInput = (body = {}) => {
  const errors = {};
  const priceText = text(body.price);
  const salePriceText = text(body.salePrice);
  const data = { price: Number(priceText), salePrice: Number(salePriceText) };

  if (priceText === '' || !Number.isFinite(data.price)) errors.price = 'Price must be a valid number';
  else if (data.price <= 0) errors.price = 'Price must be greater than 0';
  else if (data.price > MAX_PRICE) errors.price = 'Price is unrealistically high';
  else data.price = Math.round(data.price); // PKR prices are whole rupees

  // Optional sale price: empty = no sale. Must be a whole number below the regular price.
  if (salePriceText === '') data.salePrice = null;
  else if (!Number.isFinite(data.salePrice)) errors.salePrice = 'Sale price must be a valid number';
  else {
    data.salePrice = Math.round(data.salePrice);
    if (data.salePrice <= 0) errors.salePrice = 'Sale price must be greater than 0';
    else if (!errors.price && data.salePrice >= data.price) errors.salePrice = 'Sale price must be lower than the regular price';
  }
  return { errors, data };
};

// attributeOptions = { occasions, seasons, styles } — allowed tag values (config/productAttributes.js)
export const validateProductInput = (body = {}, productTypes = [], attributeOptions = {}) => {
  const prices = validatePriceInput(body);
  const errors = { ...prices.errors };
  const stockText = text(body.stock);

  const data = {
    name: text(body.name),
    description: text(body.description),
    category: text(body.category),
    productType: text(body.productType) || 'Clothing',
    ...prices.data,
    sizes: toStringList(body.sizes),
    colors: toStringList(body.colors),
    fabric: text(body.fabric),
    stock: stockText === '' ? 0 : Number(stockText),
    isFeatured: toBoolean(body.isFeatured),
    isNewArrival: toBoolean(body.isNewArrival),
    isActive: toBoolean(body.isActive, true),
  };

  if (!data.name) errors.name = 'Product name is required';
  else if (data.name.length < 2) errors.name = 'Product name must be at least 2 characters';
  else if (data.name.length > 120) errors.name = 'Product name cannot exceed 120 characters';

  if (data.description.length > 3000) errors.description = 'Description cannot exceed 3000 characters';

  if (!data.category) errors.category = 'Please choose a category';
  else if (!/^[a-f\d]{24}$/i.test(data.category)) errors.category = 'Category is not valid';

  if (!productTypes.includes(data.productType)) {
    errors.productType = `Product type must be one of: ${productTypes.join(', ')}`;
  }

  if (!Number.isInteger(data.stock)) errors.stock = 'Stock must be a whole number';
  else if (data.stock < 0) errors.stock = 'Stock cannot be negative';

  if (data.sizes.length > 20) errors.sizes = 'You can add up to 20 sizes';
  else if (data.sizes.some((s) => s.length > 30)) errors.sizes = 'Each size must be 30 characters or fewer';

  if (data.colors.length > 20) errors.colors = 'You can add up to 20 colours';
  else if (data.colors.some((c) => c.length > 30)) errors.colors = 'Each colour must be 30 characters or fewer';

  if (data.fabric.length > 60) errors.fabric = 'Fabric cannot exceed 60 characters';

  // Optional tags: only known values, each once (case-insensitive input is matched to the official spelling)
  for (const [field, label] of [['occasions', 'occasion'], ['seasons', 'season'], ['styles', 'style']]) {
    const allowed = attributeOptions[field] || [];
    const picked = [];
    const unknown = [];
    for (const value of toStringList(body[field])) {
      const match = allowed.find((a) => a.toLowerCase() === value.toLowerCase());
      if (!match) unknown.push(value);
      else if (!picked.includes(match)) picked.push(match);
    }
    data[field] = picked;
    if (unknown.length) errors[field] = `Unknown ${label}: ${unknown.slice(0, 3).join(', ')}. Choose from: ${allowed.join(', ')}`;
  }

  return { errors, data };
};

export const validateStockInput = (value) => {
  const stock = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isInteger(stock)) {
    return { error: 'Stock must be a whole number' };
  }
  if (stock < 0) return { error: 'Stock cannot be negative' };
  return { stock };
};

// ---------- Phase 7: admin order fulfilment ----------

// Courier details (all optional). Returns { errors, data }.
export const validateShippingInput = (body = {}) => {
  const errors = {};
  const s = body && typeof body === 'object' ? body : {};
  const data = { courier: text(s.courier), trackingNumber: text(s.trackingNumber), notes: text(s.notes) };
  if (data.courier.length > 80) errors.courier = 'Courier name cannot exceed 80 characters';
  if (data.trackingNumber.length > 80) errors.trackingNumber = 'Tracking number cannot exceed 80 characters';
  else if (data.trackingNumber && !/^[A-Za-z0-9 _/-]+$/.test(data.trackingNumber)) {
    errors.trackingNumber = 'Tracking number can only contain letters, numbers, spaces, - _ and /';
  }
  if (data.notes.length > 500) errors.notes = 'Shipping notes cannot exceed 500 characters';
  return { errors, data };
};

// body: { status, note?, cancelReason?, shipping? } — the status must be one of the real statuses
export const validateOrderStatusInput = (body = {}, statuses = []) => {
  const errors = {};
  const status = text(body.status);
  const data = { status, note: text(body.note), cancelReason: text(body.cancelReason) };

  if (!status) errors.status = 'Please choose a status';
  else if (!statuses.includes(status)) errors.status = `Status must be one of: ${statuses.join(', ')}`;
  if (data.note.length > 300) errors.note = 'Note cannot exceed 300 characters';
  if (data.cancelReason.length > 300) errors.cancelReason = 'Reason cannot exceed 300 characters';

  if (body.shipping !== undefined && body.shipping !== null) {
    const shipping = validateShippingInput(body.shipping);
    Object.assign(errors, shipping.errors);
    if (shipping.data.courier || shipping.data.trackingNumber || shipping.data.notes) data.shipping = shipping.data;
  }
  return { errors, data };
};
