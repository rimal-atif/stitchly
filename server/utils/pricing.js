/*
 * The ONE rule for what a product costs (Phase A).
 * A product is on sale when it has a salePrice that is above 0 and below its regular price;
 * the selling price is then the sale price, otherwise the regular price.
 * Store, wishlist, cart, checkout, order totals and the AI Stylist all use sellingPrice().
 */
export const isOnSale = (p) =>
  Number.isFinite(p?.salePrice) && p.salePrice > 0 && Number.isFinite(p?.price) && p.salePrice < p.price;

export const sellingPrice = (p) => (isOnSale(p) ? p.salePrice : p.price);

// Fields for customer-facing product data: price = what the customer pays
export const publicPriceFields = (p) => ({
  price: sellingPrice(p),
  originalPrice: isOnSale(p) ? p.price : null,
  onSale: isOnSale(p),
});
