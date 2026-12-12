import mongoose from 'mongoose';
import { PRODUCT_OCCASIONS, PRODUCT_SEASONS, PRODUCT_STYLES } from '../config/productAttributes.js';
import { sellingPrice } from '../utils/pricing.js';

// Broad product families. The specific category (e.g. "Bridal Lehenga") comes from the Category model.
export const PRODUCT_TYPES = ['Clothing', 'Accessories', 'Bags', 'Footwear', 'Jewelry', 'Other'];

const productSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Product name is required'],
      trim: true,
      maxlength: [120, 'Product name cannot exceed 120 characters'],
    },
    description: { type: String, trim: true, default: '', maxlength: 3000 },
    price: {
      type: Number, // PKR
      required: [true, 'Price is required'],
      validate: { validator: (v) => v > 0, message: 'Price must be greater than 0' },
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
      required: [true, 'Category is required'],
    },
    // Public paths of uploaded images, e.g. /uploads/products/1700000000-ab12.webp (first = cover)
    images: {
      type: [String],
      default: [],
      validate: { validator: (list) => list.length <= 6, message: 'A product can have at most 6 images' },
    },
    // Optional sale price (PKR). Only used when it is above 0 and below the regular price (utils/pricing.js).
    salePrice: {
      type: Number,
      default: null,
      validate: {
        validator(v) {
          return v == null || (Number.isInteger(v) && v > 0 && (this.price == null || v < this.price));
        },
        message: 'Sale price must be a whole number above 0 and below the regular price',
      },
    },
    // What the customer pays right now — kept in step with price/salePrice automatically (see the hook below).
    // Stored so the store can filter and sort by the real selling price.
    sellingPrice: { type: Number, min: 0 },
    // Optional tags (config/productAttributes.js); they help filters, collections and the AI Stylist
    occasions: { type: [{ type: String, enum: PRODUCT_OCCASIONS }], default: [] },
    seasons: { type: [{ type: String, enum: PRODUCT_SEASONS }], default: [] },
    styles: { type: [{ type: String, enum: PRODUCT_STYLES }], default: [] },
    sizes: { type: [String], default: [] }, // e.g. XS, S, M, L / 36, 37 / Free Size
    colors: { type: [String], default: [] },
    fabric: { type: String, trim: true, default: '' }, // optional: not relevant for jewelry etc.
    stock: {
      type: Number,
      default: 0,
      min: [0, 'Stock cannot be negative'],
      validate: { validator: Number.isInteger, message: 'Stock must be a whole number' },
    },
    productType: { type: String, enum: PRODUCT_TYPES, default: 'Clothing' },
    isFeatured: { type: Boolean, default: false },
    isNewArrival: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    // true for products created by `npm run seed:demo` (placeholder demo catalogue).
    // Only visible in the admin panel; real products created by the admin are always false.
    isDemo: { type: Boolean, default: false },
    // Rating summary of APPROVED reviews. Kept up to date automatically by
    // services/reviewService.js whenever a review is added, edited, moderated or deleted.
    ratingAverage: { type: Number, default: 0, min: 0, max: 5 },
    ratingCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

// Every save (admin create/edit, seed scripts) refreshes the stored selling price
productSchema.pre('validate', function setSellingPrice() {
  this.sellingPrice = sellingPrice(this);
});

productSchema.index({ category: 1, isActive: 1 });
productSchema.index({ sellingPrice: 1 });
productSchema.index({ createdAt: -1 });
productSchema.index({ price: 1 });
productSchema.index({ ratingAverage: -1, ratingCount: -1 });
productSchema.index({ isFeatured: 1, isNewArrival: 1 });
productSchema.index({ name: 'text', description: 'text' });

const Product = mongoose.model('Product', productSchema);
export default Product;
