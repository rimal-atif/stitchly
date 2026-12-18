import axios from 'axios';

// One session token for both admins and customers (the user's role comes from the server)
export const TOKEN_KEY = 'stitchly_token';

// Carry over a session saved by an earlier version of the app
const LEGACY_TOKEN_KEY = 'boutique_admin_token';
if (!localStorage.getItem(TOKEN_KEY) && localStorage.getItem(LEGACY_TOKEN_KEY)) {
  localStorage.setItem(TOKEN_KEY, localStorage.getItem(LEGACY_TOKEN_KEY));
}
localStorage.removeItem(LEGACY_TOKEN_KEY);

// Base URL comes from a safe, public Vite variable (see client/.env.example): VITE_API_BASE_URL (VITE_API_URL is the
// older name and still works). It is the FULL address of the Azure API, e.g. https://<azure host>/api — the frontend
// may be hosted elsewhere (Vercel), so it never relies on a relative "/api". Production builds refuse to start
// without an https value (vite.config.js); only local development falls back to the local API.
const API_URL = (import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || 'http://localhost:5000/api').trim().replace(/\/+$/, '');

// The backend origin (without /api) — uploaded images are served from here, e.g. http://localhost:5000/uploads/...
export const SERVER_URL = API_URL.replace(/\/api\/?$/, '');

// Note: no default Content-Type — Axios sets JSON for objects and multipart for FormData automatically.
// The hosted API sleeps when idle and needs up to a minute to wake, so production builds set a longer timeout.
const API_TIMEOUT_MS = Number(import.meta.env.VITE_API_TIMEOUT_MS) || 8000;

const api = axios.create({
  baseURL: API_URL,
  timeout: API_TIMEOUT_MS,
});

// Attach the saved JWT (if any) to every request
api.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Turns any Axios error into a readable message for the UI
export const getErrorMessage = (error, fallback = 'Something went wrong. Please try again.') => {
  if (error.response?.data?.message) return error.response.data.message;
  if (error.code === 'ECONNABORTED') return 'The server took too long to respond.';
  if (!error.response) return 'We could not reach the Stitchly server. Please check your connection and try again.';
  return fallback;
};

// Field-level validation errors sent by the backend ({ name: '...', price: '...' })
export const getFieldErrors = (error) => error.response?.data?.errors || {};

// Full URL for an uploaded image path stored in MongoDB
export const imageUrl = (path) => {
  if (!path) return '';
  if (/^https?:\/\//.test(path)) return path;
  return `${SERVER_URL}${path}`;
};

const UPLOAD_TIMEOUT = 60000;

// ---- Health ----
export const getHealth = async () => {
  const { data } = await api.get('/health');
  return data;
};

// ---- Auth ----
export const loginRequest = async (email, password) => {
  const { data } = await api.post('/auth/login', { email, password });
  return data; // { success, token, user }
};

// "Continue with Google" (customers): { enabled, clientId, nonce }
export const getGoogleSettings = async () => {
  const { data } = await api.get('/auth/google');
  return data;
};

// `password` is only sent once, to connect Google to an account that already exists
export const googleLoginRequest = async (credential, password) => {
  const { data } = password ? await api.post('/auth/google/link', { credential, password }) : await api.post('/auth/google', { credential });
  return data; // { success, token, user }
};

export const getCurrentUser = async () => {
  const { data } = await api.get('/auth/me');
  return data.user;
};

// Customer registration — the server always assigns the "customer" role
export const registerRequest = async ({ name, email, password, phone }) => {
  const { data } = await api.post('/auth/register', { name, email, password, phone });
  return data; // { success, token, user }
};

// Update own name / phone / address
export const updateProfileRequest = async (profile) => {
  const { data } = await api.put('/auth/me', profile);
  return data.user;
};

// ---- Public storefront (no login needed) ----
export const getStoreCategories = async () => {
  const { data } = await api.get('/store/categories');
  return data.categories; // tree: [{ ..., subcategories: [...] }]
};

export const getStoreProducts = async (params = {}) => {
  const { data } = await api.get('/store/products', { params });
  return data; // { products, pagination }
};

export const getStoreProduct = async (id) => {
  const { data } = await api.get(`/store/products/${id}`);
  return data.product;
};

export const getRelatedProducts = async (id, limit = 4) => {
  const { data } = await api.get(`/store/products/${id}/related`, { params: { limit } });
  return data.products;
};

// ---- Reviews ----
export const getProductReviews = async (productId, params = {}) => {
  const { data } = await api.get(`/store/products/${productId}/reviews`, { params });
  return data; // { summary, reviews, pagination, myReview, requiresApproval }
};

export const createReview = async (productId, review) => {
  const { data } = await api.post(`/store/products/${productId}/reviews`, review);
  return data;
};

export const updateReview = async (reviewId, review) => {
  const { data } = await api.put(`/reviews/${reviewId}`, review);
  return data;
};

export const deleteReview = async (reviewId) => {
  const { data } = await api.delete(`/reviews/${reviewId}`);
  return data;
};

// ---- AI Outfit Stylist (public) ----
// Form choices + whether the stylist is switched on (the server never sends its provider key)
export const getStylistOptions = async () => (await api.get('/stylist/options')).data;
// The AI can take a while: the server gives up after about a minute (plus one retry)
export const getStylistRecommendations = async (request) =>
  (await api.post('/stylist/recommendations', request, { timeout: 150000 })).data;

// Support chat (the same "Ask Stitchly" panel): AI first, then the Stitchly team through Chatwoot.
// The conversation is identified by a random token kept in this browser (X-Support-Session header).
const supportHeaders = (sessionToken) => (sessionToken ? { 'X-Support-Session': sessionToken } : {});
export const getSupportSession = async ({ sessionToken, after = 0, seen = false }) =>
  (await api.get('/support/session', { params: { ...(after ? { after } : {}), ...(seen ? { seen: 1 } : {}) }, headers: supportHeaders(sessionToken), timeout: 15000 })).data;
export const sendSupportMessage = async ({ sessionToken, ...body }) =>
  (await api.post('/support/messages', body, { headers: supportHeaders(sessionToken), timeout: 90000 })).data;
export const requestSupportHandover = async ({ sessionToken, ...body }) =>
  (await api.post('/support/handover', body, { headers: supportHeaders(sessionToken), timeout: 45000 })).data;
// Contact Us: the visitor's own Chatwoot token (services/supportChat.js) goes along, so a form message joins the
// conversation they already have. sendContactForm resolves only after the message has reached the support inbox.
const chatHeaders = (chatToken) => (chatToken ? { 'X-Chat-Token': chatToken } : {});
export const sendContactForm = async (form, chatToken) =>
  (await api.post('/support/contact', form, { headers: chatHeaders(chatToken), timeout: 60000 })).data;
export const getSupportInbox = async (chatToken) =>
  (await api.get('/support/inbox', { headers: chatHeaders(chatToken), timeout: 15000 })).data; // { conversation, unread }
export const createWhatsAppCode = async () => (await api.post('/support/whatsapp-code', {}, { timeout: 15000 })).data; // { code, expiresAt }
export const getChatIdentity = async () => (await api.get('/support/chat-identity', { timeout: 15000 })).data.identity;

// ---- Wishlist (customers only) ----
export const getWishlist = async () => {
  const { data } = await api.get('/wishlist');
  return data.items; // [{ product, available, addedAt }]
};

export const getWishlistIds = async () => {
  const { data } = await api.get('/wishlist/ids');
  return data.productIds;
};

export const addToWishlist = async (productId) => {
  const { data } = await api.post('/wishlist', { productId });
  return data;
};

export const removeFromWishlist = async (productId) => {
  const { data } = await api.delete(`/wishlist/${productId}`);
  return data;
};

export const clearWishlist = async () => {
  const { data } = await api.delete('/wishlist');
  return data;
};

// ---- Cart (customers only) ----
// Every cart call returns the full, server-validated cart: { items, summary, delivery }
export const getCart = async () => (await api.get('/cart')).data;
export const addToCartRequest = async ({ productId, size, color, quantity }) =>
  (await api.post('/cart', { productId, size, color, quantity })).data;
export const updateCartItemRequest = async (itemId, quantity) => (await api.patch(`/cart/${itemId}`, { quantity })).data;
export const removeCartItemRequest = async (itemId) => (await api.delete(`/cart/${itemId}`)).data;
export const clearCartRequest = async () => (await api.delete('/cart')).data;

// ---- Orders (customers only) ----
export const placeOrderRequest = async (checkout) => (await api.post('/orders', checkout, { timeout: 20000 })).data;
export const getMyOrders = async (params = {}) => (await api.get('/orders/my-orders', { params })).data;
export const getMyOrder = async (orderId) => (await api.get(`/orders/${orderId}`)).data.order;

// ---- Admin: reviews ----
export const getAdminReviews = async (params = {}) => {
  const { data } = await api.get('/admin/reviews', { params });
  return data; // { reviews, pagination, counts }
};

export const getReviewedProducts = async () => {
  const { data } = await api.get('/admin/reviews/products');
  return data.products;
};

export const setReviewStatus = async (id, isApproved) => {
  const { data } = await api.patch(`/admin/reviews/${id}/status`, { isApproved });
  return data;
};

export const deleteAdminReview = async (id) => {
  const { data } = await api.delete(`/admin/reviews/${id}`);
  return data;
};

// ---- Admin: orders (Phase 7) ----
export const getAdminOrders = async (params = {}) => (await api.get('/admin/orders', { params })).data; // { orders, pagination }
export const getAdminOrderStats = async () => (await api.get('/admin/orders/stats')).data.stats;
export const getAdminOrder = async (id) => (await api.get(`/admin/orders/${id}`)).data.order;
// body: { status, note?, cancelReason?, shipping? } → { message, order }
export const updateOrderStatusRequest = async (id, body) => (await api.patch(`/admin/orders/${id}/status`, body)).data;
export const updateOrderShippingRequest = async (id, shipping) => (await api.patch(`/admin/orders/${id}/shipping`, shipping)).data;
export const retryOrderRestockRequest = async (id) => (await api.post(`/admin/orders/${id}/restock`)).data;

// ---- Admin: inventory ----
export const getInventory = async (params = {}) => (await api.get('/admin/inventory', { params })).data; // { products, pagination, summary }
// expectedStock = the number the admin saw (the server refuses if it changed meanwhile)
export const updateInventoryStockRequest = async (id, stock, expectedStock) =>
  (await api.patch(`/admin/inventory/${id}/stock`, { stock, expectedStock })).data;

// ---- Admin: customers ----
// Admin smart automation (Milestone 5)
export const getAutomationOverview = async (params = {}) => (await api.get('/admin/automation/overview', { params })).data;
export const getAutomationSettings = async () => (await api.get('/admin/automation/settings')).data.settings;
export const updateAutomationSettingsRequest = async (body) => (await api.patch('/admin/automation/settings', body)).data;
export const getOrderExceptions = async (params = {}) => (await api.get('/admin/automation/exceptions', { params })).data;
export const closeOrderExceptionRequest = async (id, body) => (await api.patch(`/admin/automation/exceptions/${id}`, body)).data;
export const explainOrderExceptionRequest = async (id) => (await api.post(`/admin/automation/exceptions/${id}/explain`, null, { timeout: 30000 })).data;
// Failures and automation health (server/docs/MONITORING.md)
export const getSystemAlerts = async (params = {}) => (await api.get('/admin/automation/system-alerts', { params })).data; // { alerts, pagination, monitoring }
export const updateSystemAlertRequest = async (id, body) => (await api.patch(`/admin/automation/system-alerts/${id}`, body)).data;
// Daily and weekly business reports (server/docs/BUSINESS-REPORTS.md)
export const getBusinessReports = async (params = {}) => (await api.get('/admin/automation/reports', { params })).data; // { reports, pagination, schedule }
export const getBusinessReport = async (type, period, version) => (await api.get(`/admin/automation/reports/${type}/${period}`, { params: { version } })).data.report;
export const createBusinessReportRequest = async (body) => (await api.post('/admin/automation/reports', body, { timeout: 60000 })).data;
export const changeBusinessReportRequest = async (action, type, period, body) => (await api.post(`/admin/automation/reports/${type}/${period}/${action}`, body, { timeout: 60000 })).data; // action: regenerate | send
export const getOrderVerification = async (id) => (await api.get(`/admin/automation/orders/${id}/verification`)).data;
export const rerunOrderVerificationRequest = async (id) => (await api.post(`/admin/automation/orders/${id}/verify`)).data;
export const verifyPendingOrdersRequest = async () => (await api.post('/admin/automation/verify-pending', null, { timeout: 60000 })).data;
export const getInventoryInsights = async (params = {}) => (await api.get('/admin/automation/inventory', { params })).data;
export const getAutomationAudit = async (params = {}) => (await api.get('/admin/automation/audit', { params })).data;

export const getAdminCustomers = async (params = {}) => (await api.get('/admin/customers', { params })).data; // { customers, pagination }
export const getAdminCustomerStats = async () => (await api.get('/admin/customers/stats')).data.stats;
export const getAdminCustomer = async (id) => (await api.get(`/admin/customers/${id}`)).data; // { customer, summary, orders }

// ---- Admin: dashboard ----
export const getDashboardStats = async () => {
  const { data } = await api.get('/admin/dashboard/stats');
  return data.stats;
};

// ---- Admin: categories ----
export const getCategories = async (params = {}) => {
  const { data } = await api.get('/admin/categories', { params });
  return data.categories;
};

export const getCategory = async (id) => {
  const { data } = await api.get(`/admin/categories/${id}`);
  return data.category;
};

export const createCategory = async (formData) => {
  const { data } = await api.post('/admin/categories', formData, { timeout: UPLOAD_TIMEOUT });
  return data;
};

export const updateCategory = async (id, formData) => {
  const { data } = await api.put(`/admin/categories/${id}`, formData, { timeout: UPLOAD_TIMEOUT });
  return data;
};

export const setCategoryStatus = async (id, isActive) => {
  const { data } = await api.patch(`/admin/categories/${id}/status`, { isActive });
  return data;
};

export const deleteCategory = async (id) => {
  const { data } = await api.delete(`/admin/categories/${id}`);
  return data;
};

// ---- Admin: products ----
export const getProducts = async (params = {}) => {
  const { data } = await api.get('/admin/products', { params });
  return data; // { products, pagination }
};

export const getProduct = async (id) => {
  const { data } = await api.get(`/admin/products/${id}`);
  return data.product;
};

export const createProduct = async (formData) => {
  const { data } = await api.post('/admin/products', formData, { timeout: UPLOAD_TIMEOUT });
  return data;
};

export const updateProduct = async (id, formData) => {
  const { data } = await api.put(`/admin/products/${id}`, formData, { timeout: UPLOAD_TIMEOUT });
  return data;
};

export const setProductStatus = async (id, isActive) => {
  const { data } = await api.patch(`/admin/products/${id}/status`, { isActive });
  return data;
};

export const updateProductStock = async (id, stock, expectedStock) => {
  const { data } = await api.patch(`/admin/products/${id}/stock`, { stock, expectedStock });
  return data;
};

export const deleteProduct = async (id) => {
  const { data } = await api.delete(`/admin/products/${id}`);
  return data;
};

export default api;

// ---- Admin Assistant (questions about the shop, and changes the admin confirms with a button) ----
// The time left is counted by the server; here it becomes a moment on this device's clock
const withDeadline = (c) => c && { ...c, deadline: Date.now() + c.expiresIn };
const withDeadlines = (data) => ({
  ...data,
  ...(data.confirmation ? { confirmation: withDeadline(data.confirmation) } : {}),
  messages: data.messages.map((m) => ({ ...m, blocks: m.blocks.map((b) => (b.type === 'action' ? { ...b, confirmation: withDeadline(b.confirmation) } : b)) })),
});
export const getAssistantInfo = async () => (await api.get('/admin/assistant')).data; // { aiConfigured, suggestions, maxLength }
export const getAssistantSessions = async () => (await api.get('/admin/assistant/sessions')).data.sessions;
export const getAssistantSession = async (id) => withDeadlines((await api.get(`/admin/assistant/sessions/${id}`)).data); // { session, messages }
// No sessionId starts a new conversation. The AI may take a while to understand an unusual question.
export const askAssistant = async ({ message, sessionId }) =>
  withDeadlines((await api.post('/admin/assistant/messages', { message, ...(sessionId ? { sessionId } : {}) }, { timeout: 90000 })).data);
// operation: confirm | cancel | renew. Only names the prepared change; what it does is stored on the server. 409 = not
// carried out, with the reason in `confirmation`. Sending the same request again never carries anything out twice.
export const pressAssistantButton = async ({ operation, id, sessionId }) => {
  const { data } = await api.post(`/admin/assistant/confirmations/${id}/${operation}`, { sessionId }, { timeout: 60000, validateStatus: (s) => (s >= 200 && s < 300) || s === 409 });
  if (!data.messages) throw Object.assign(new Error(data.message), { response: { status: 409, data } });
  return withDeadlines(data);
};

// ---- AI product descriptions (admin) ----
// Returns a suggestion only ({ description, removedClaims }); nothing is saved until the product form is saved
export const generateProductDescription = async (facts) =>
  (await api.post('/admin/ai/product-description', facts, { timeout: 90000 })).data;
