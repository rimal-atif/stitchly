import mongoose from 'mongoose';

// One document per saved product per customer.
// The unique index makes duplicates impossible, even if two requests arrive at once.
const wishlistItemSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  },
  { timestamps: true } // createdAt = when it was saved
);

wishlistItemSchema.index({ customer: 1, product: 1 }, { unique: true });
wishlistItemSchema.index({ customer: 1, createdAt: -1 });

const WishlistItem = mongoose.model('WishlistItem', wishlistItemSchema);
export default WishlistItem;
