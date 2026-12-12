// Suggestions shown in the product form. These are only shortcuts —
// the admin can type any size, colour or fabric.
export const PRODUCT_TYPES = ['Clothing', 'Accessories', 'Bags', 'Footwear', 'Jewelry', 'Other'];

export const SIZE_SUGGESTIONS = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'Free Size'];

export const COLOR_SUGGESTIONS = ['Black', 'White', 'Ivory', 'Beige', 'Maroon', 'Red', 'Pink', 'Mint', 'Navy', 'Gold'];

export const FABRIC_SUGGESTIONS = ['Lawn', 'Cotton', 'Chiffon', 'Silk', 'Khaddar', 'Linen', 'Velvet', 'Organza', 'Net', 'Other'];

export const MAX_PRODUCT_IMAGES = 6;
export const MAX_IMAGE_SIZE_MB = 2;
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const LOW_STOCK_THRESHOLD = 5;

export const PRODUCT_SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
  { value: 'name_asc', label: 'Name: A–Z' },
  { value: 'stock_asc', label: 'Stock: lowest first' },
];

// Optional product tags (Phase A) — same values as the server (server/config/productAttributes.js)
// and the AI Stylist's choices, so tagged products match shoppers exactly.
export const PRODUCT_OCCASIONS = ['Wedding', 'Party', 'University', 'Office', 'Casual', 'Formal Event', 'Festive Occasion'];
export const PRODUCT_SEASONS = ['Summer', 'Winter', 'Monsoon', 'Spring/Autumn', 'All Season'];
export const PRODUCT_STYLES = ['Eastern', 'Western', 'Traditional', 'Modern', 'Casual', 'Formal'];
