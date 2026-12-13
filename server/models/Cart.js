import mongoose from 'mongoose';

/*
 * One cart per customer, saved in MongoDB so it survives refreshes, closing the browser and logging out.
 * Only references and choices are stored — prices are ALWAYS re-read from the Product collection.
 * `priceWhenAdded` is kept only to tell the customer "the price has changed since you added this".
 */
const cartItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    size: { type: String, trim: true, default: '' }, // '' when the product has no sizes
    color: { type: String, trim: true, default: '' }, // '' when the product has no colours
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    priceWhenAdded: { type: Number, min: 0 },
  },
  { timestamps: true } // each item gets its own _id (used as :itemId in the API)
);

const cartSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    items: { type: [cartItemSchema], default: [] },
  },
  // Optimistic concurrency: a save fails (and is retried by services/cartService.js) when the cart was changed
  // in the meantime — website and AI chat can never overwrite each other's changes.
  { timestamps: true, optimisticConcurrency: true }
);

const Cart = mongoose.model('Cart', cartSchema);
export default Cart;
