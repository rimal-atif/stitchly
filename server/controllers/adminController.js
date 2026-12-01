import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import Review from '../models/Review.js';

// GET /api/admin/dashboard/stats  (admin only)
// Real counts straight from MongoDB.
export const getDashboardStats = async (req, res) => {
  const [products, categories, orders, customers, reviews] = await Promise.all([
    Product.countDocuments(),
    Category.countDocuments(),
    Order.countDocuments(),
    User.countDocuments({ role: 'customer' }),
    Review.countDocuments(),
  ]);

  res.status(200).json({
    success: true,
    stats: { products, categories, orders, customers, reviews },
  });
};
