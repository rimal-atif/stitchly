import mongoose from 'mongoose';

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

productSchema.index({ category: 1, isActive: 1 });
productSchema.index({ createdAt: -1 });
productSchema.index({ price: 1 });
productSchema.index({ ratingAverage: -1, ratingCount: -1 });
productSchema.index({ isFeatured: 1, isNewArrival: 1 });
productSchema.index({ name: 'text', description: 'text' });

const Product = mongoose.model('Product', productSchema);
export default Product;
