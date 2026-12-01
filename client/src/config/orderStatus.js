// Order workflow — mirrors server/services/orderFulfilmentService.js (the server always decides)
export const ORDER_STATUSES = ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled'];

// The normal path an order follows (Cancelled is a side exit)
export const ORDER_FLOW = ['Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered'];

// Button text for moving an order to each status
export const STATUS_ACTION = {
  Confirmed: 'Confirm order',
  Preparing: 'Start preparing',
  Shipped: 'Mark as shipped',
  Delivered: 'Mark as delivered',
  Cancelled: 'Cancel order',
};

// Short explanation shown to customers for each status
export const STATUS_HELP = {
  Pending: 'We have received your order and will confirm it shortly.',
  Confirmed: 'Your order is confirmed.',
  Preparing: 'Your items are being prepared and packed.',
  Shipped: 'Your order is on its way.',
  Delivered: 'Your order has been delivered. Thank you for shopping with us!',
  Cancelled: 'This order has been cancelled.',
};
