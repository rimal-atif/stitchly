// Delivery charges in PKR (can be changed in server/.env)
export const DELIVERY_FEE = Number(process.env.DELIVERY_FEE ?? 250);
// Orders with a subtotal at or above this amount get free delivery (0 = never free)
export const FREE_DELIVERY_THRESHOLD = Number(process.env.FREE_DELIVERY_THRESHOLD ?? 10000);

// Maximum quantity of one variant in a single cart line (stock is still the main limit)
export const MAX_QTY_PER_ITEM = 10;

export const deliveryFeeFor = (subtotal) => {
  if (subtotal <= 0) return 0;
  if (FREE_DELIVERY_THRESHOLD > 0 && subtotal >= FREE_DELIVERY_THRESHOLD) return 0;
  return DELIVERY_FEE;
};
