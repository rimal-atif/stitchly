import { createRootRouteWithContext, createRoute, createRouter, redirect } from '@tanstack/react-router';
import { queryClient } from './config/queryClient.js';
import { AppProviders, NotFoundPage } from './layouts/RootLayout.jsx';
import MainLayout from './layouts/MainLayout.jsx';
import AdminLayout from './layouts/AdminLayout.jsx';
import AdminRoute from './components/AdminRoute.jsx';
import CustomerRoute from './components/CustomerRoute.jsx';
// Storefront
import Home from './pages/Home.jsx';
import Shop from './pages/Shop.jsx';
import Categories from './pages/Categories.jsx';
import ProductDetails from './pages/ProductDetails.jsx';
import About from './pages/About.jsx';
import Contact from './pages/Contact.jsx';
import Stylist from './pages/Stylist.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import Account from './pages/Account.jsx';
import Wishlist from './pages/Wishlist.jsx';
import Cart from './pages/Cart.jsx';
import Checkout from './pages/Checkout.jsx';
import OrderSuccess from './pages/OrderSuccess.jsx';
import WhatsAppConnect from './pages/WhatsAppConnect.jsx';
import MyOrders, { MyOrderDetails } from './pages/MyOrders.jsx';
// Admin
import AdminLogin from './pages/admin/AdminLogin.jsx';
import AdminDashboard from './pages/admin/AdminDashboard.jsx';
import AdminProducts from './pages/admin/AdminProducts.jsx';
import AdminProductEditor from './pages/admin/AdminProductEditor.jsx';
import AdminProductDetails from './pages/admin/AdminProductDetails.jsx';
import AdminCategories from './pages/admin/AdminCategories.jsx';
import AdminReviews from './pages/admin/AdminReviews.jsx';
import AdminOrders from './pages/admin/AdminOrders.jsx';
import AdminOrderDetails from './pages/admin/AdminOrderDetails.jsx';
import AdminInventory from './pages/admin/AdminInventory.jsx';
import AdminCustomers from './pages/admin/AdminCustomers.jsx';
import AdminCustomerDetails from './pages/admin/AdminCustomerDetails.jsx';
import AdminAutomation from './pages/admin/AdminAutomation.jsx';
import AdminAssistant from './pages/admin/AdminAssistant.jsx';

/**
 * Search params stay plain strings, exactly as in the address bar (?page=2&category=…).
 * TanStack Router's default would read them as JSON (page → number, "123" → number) and
 * write strings back with quotes, which would change the app's URLs.
 */
const parseSearch = (searchStr) => Object.fromEntries(new URLSearchParams(searchStr));
const stringifySearch = (search) => {
  const params = new URLSearchParams();
  Object.entries(search || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null) params.set(key, String(value));
  });
  const str = params.toString();
  return str ? `?${str}` : '';
};

const rootRoute = createRootRouteWithContext()({
  component: AppProviders,
  notFoundComponent: NotFoundPage,
});

// ---------- Customer storefront ----------
const storeLayout = createRoute({ getParentRoute: () => rootRoute, id: 'store', component: MainLayout });
const page = (path, component) => createRoute({ getParentRoute: () => storeLayout, path, component });

// Customer-only pages: <CustomerRoute> waits for the session check and redirects guests/admins
const customerArea = createRoute({ getParentRoute: () => storeLayout, id: 'customer', component: CustomerRoute });
const customerPage = (path, component) => createRoute({ getParentRoute: () => customerArea, path, component });

// ---------- Admin (separate login and layout) ----------
const adminLogin = createRoute({ getParentRoute: () => rootRoute, path: '/admin/login', component: AdminLogin });
// <AdminRoute> waits for the session check and redirects guests/customers
const adminArea = createRoute({ getParentRoute: () => rootRoute, path: '/admin', component: AdminRoute });
const adminLayout = createRoute({ getParentRoute: () => adminArea, id: 'admin-layout', component: AdminLayout });
const adminPage = (path, component) => createRoute({ getParentRoute: () => adminLayout, path, component });
const adminIndex = createRoute({
  getParentRoute: () => adminLayout,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/admin/dashboard', replace: true });
  },
});

const routeTree = rootRoute.addChildren([
  storeLayout.addChildren([
    page('/', Home),
    page('/shop', Shop),
    page('/categories', Categories),
    page('/products/$id', ProductDetails),
    page('/about', About),
    page('/contact', Contact), // human support: Chatwoot chat + contact form
    page('/stylist', Stylist), // AI Outfit Stylist (guests + customers)
    page('/login', Login),
    page('/register', Register),
    customerArea.addChildren([
      customerPage('/account', Account),
      customerPage('/whatsapp', WhatsAppConnect), // the link the WhatsApp assistant sends
      customerPage('/wishlist', Wishlist),
      customerPage('/cart', Cart),
      customerPage('/checkout', Checkout),
      customerPage('/order-success/$orderId', OrderSuccess),
      customerPage('/my-orders', MyOrders),
      customerPage('/my-orders/$orderId', MyOrderDetails),
    ]),
  ]),
  adminLogin,
  adminArea.addChildren([
    adminLayout.addChildren([
      adminIndex,
      adminPage('dashboard', AdminDashboard),
      adminPage('products', AdminProducts),
      adminPage('products/new', AdminProductEditor), // a fixed path always wins over products/$id
      adminPage('products/$id', AdminProductDetails),
      adminPage('products/$id/edit', AdminProductEditor),
      adminPage('categories', AdminCategories),
      adminPage('reviews', AdminReviews),
      adminPage('orders', AdminOrders),
      adminPage('orders/$id', AdminOrderDetails),
      adminPage('inventory', AdminInventory),
      adminPage('customers', AdminCustomers),
      adminPage('customers/$id', AdminCustomerDetails),
      adminPage('automation', AdminAutomation),
      adminPage('assistant', AdminAssistant), // read-only AI chat over the shop's data
    ]),
  ]),
]);

export const router = createRouter({
  routeTree,
  context: { queryClient }, // available to routes later; pages still load data with useQuery
  parseSearch,
  stringifySearch,
  notFoundMode: 'root',
  // A new page starts at the top; Back/Forward return to where you were.
  // Filter, sort and page changes keep the scroll position (they navigate with resetScroll: false).
  scrollRestoration: true,
  defaultPreload: false, // no extra requests when hovering links
});

// TanStack Router always puts itself on window.__TSR_ROUTER__ (for its developer tools). That is
// handy while developing, but the live site does not need the router (and its cached data) as a
// global, so a production build removes it again. The app itself never reads it.
if (import.meta.env.PROD && typeof window !== 'undefined') delete window.__TSR_ROUTER__;
