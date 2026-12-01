import mongoose from 'mongoose';

// Categories are dynamic: they will be created and managed from the Admin panel.
const categorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Category name is required'],
      trim: true,
      unique: true,
      maxlength: [60, 'Category name cannot exceed 60 characters'],
    },
    description: { type: String, trim: true, default: '', maxlength: 500 },
    image: { type: String, trim: true, default: '' },
    // Optional parent for subcategories (e.g. "Bridal" under "Clothing")
    parentCategory: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

categorySchema.index({ parentCategory: 1, isActive: 1 });

const Category = mongoose.model('Category', categorySchema);
export default Category;
