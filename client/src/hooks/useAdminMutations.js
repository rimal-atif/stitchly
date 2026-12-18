import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  createCategory,
  createProduct,
  deleteAdminReview,
  deleteCategory,
  deleteProduct,
  retryOrderRestockRequest,
  setCategoryStatus,
  setProductStatus,
  setReviewStatus,
  updateCategory,
  updateInventoryStockRequest,
  updateOrderShippingRequest,
  updateOrderStatusRequest,
  updateProduct,
  updateProductStock,
  askAssistant,
  pressAssistantButton,
  closeOrderExceptionRequest,
  rerunOrderVerificationRequest,
  updateAutomationSettingsRequest,
  updateSystemAlertRequest,
  changeBusinessReportRequest,
  createBusinessReportRequest,
  verifyPendingOrdersRequest,
} from '../services/api.js';
import { invalidateAdmin, markStoreStale, queryClient } from '../config/queryClient.js';

/*
 * Every admin action that changes data, as a TanStack Query mutation.
 *
 * How the cache is kept correct after an action:
 *  - If the server sends back the updated item, it is written straight into the cache (no extra request).
 *  - Otherwise the affected admin lists are invalidated: the ones on screen reload now,
 *    the others reload when their page is opened (admin pages always re-check the server anyway).
 *  - Deleted items are removed from the cache.
 *  - Storefront data is marked out of date so the shop shows the change next time.
 * Nothing is written to the cache before the server confirms, so a failed action never looks successful.
 *
 * Pages call `mutation.mutate(variables, { onSuccess, onError })` for their own messages and navigation,
 * and use `mutation.isPending` to disable buttons while the request is running.
 */

/**
 * useMutation + a "one at a time" lock. `isPending` reaches the screen a moment after a click,
 * so a fast double-click could otherwise send the same request twice. The lock is set the
 * instant an action starts and released when it finishes; calls in between are ignored.
 */
function useSingleMutation(options) {
  const mutation = useMutation(options);
  const inFlight = useRef(null); // the running request's promise, or null

  const mutateAsync = (variables) => {
    if (!inFlight.current) {
      inFlight.current = mutation.mutateAsync(variables).finally(() => {
        inFlight.current = null;
      });
    }
    return inFlight.current;
  };

  // Same as mutation.mutate(variables, { onSuccess, onError, onSettled }), but ignored while one is running
  const mutate = (variables, { onSuccess, onError, onSettled } = {}) => {
    if (inFlight.current) return;
    mutateAsync(variables).then(
      (data) => {
        onSuccess?.(data, variables);
        onSettled?.(data, null, variables);
      },
      (error) => {
        onError?.(error, variables);
        onSettled?.(undefined, error, variables);
      }
    );
  };

  return { ...mutation, mutate, mutateAsync };
}

// Replaces one product inside every cached admin product list
const patchProductInLists = (queryClient, updated) =>
  queryClient.setQueriesData({ queryKey: ['admin', 'products'] }, (old) =>
    old?.products ? { ...old, products: old.products.map((p) => (p._id === updated._id ? updated : p)) } : old
  );

// If the server answers 404 (the item was deleted elsewhere), reload the lists so it disappears
const reloadIfGone = (areas) => (err) => {
  if (err.response?.status === 404) invalidateAdmin(areas);
};

// ---------- Products ----------

/** Create (no id) or update (with id) a product. Variables: { id?, formData } */
export function useSaveProductMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: ({ id, formData }) => (id ? updateProduct(id, formData) : createProduct(formData)),
    onSuccess: (res, { id }) => {
      // Store the saved product, so the details page shows the new values straight away (it still re-checks
      // once). The server's answer names the category but not its parent, so a cached category with the
      // same id (which includes the parent) is kept.
      if (id) {
        queryClient.setQueryData(['admin', 'product', id], (old) =>
          old ? { ...old, ...res.product, category: old.category?._id === res.product.category?._id ? old.category : res.product.category } : old
        );
      }
      // Cached product lists no page is showing are dropped, so the list loads fresh instead of showing an old copy first
      queryClient.removeQueries({ queryKey: ['admin', 'products'], type: 'inactive' });
      invalidateAdmin(['inventory', 'dashboard-stats']); // the categories page re-checks its counts when opened
      markStoreStale();
    },
  });
}

/** Activate / deactivate a product. Variables: product (the current product) */
export function useProductStatusMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: (product) => setProductStatus(product._id, !product.isActive),
    onError: reloadIfGone(['products', 'product', 'inventory']),
    onSuccess: (res) => {
      queryClient.setQueryData(['admin', 'product', res.product._id], (p) => (p ? { ...p, isActive: res.product.isActive } : p));
      patchProductInLists(queryClient, res.product);
      invalidateAdmin(['inventory']);
      markStoreStale();
    },
  });
}

/** Set a product's stock from its details page. Variables: { id, stock, expectedStock = the stock the admin saw } */
export function useProductStockMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: ({ id, stock, expectedStock }) => updateProductStock(id, stock, expectedStock),
    onError: (err, ...rest) => {
      // The stock changed meanwhile: reload it so the admin sees the real number
      if (err.response?.data?.errors?.code === 'STOCK_CHANGED') invalidateAdmin(['product', 'products', 'inventory']);
      return reloadIfGone(['products', 'product', 'inventory'])(err, ...rest);
    },
    onSuccess: (res, { id }) => {
      queryClient.setQueryData(['admin', 'product', id], (p) => (p ? { ...p, stock: res.product.stock } : p));
      invalidateAdmin(['products', 'inventory', 'dashboard-stats']);
      markStoreStale();
    },
  });
}

/** Permanently delete a product. Variables: product */
export function useDeleteProductMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: (product) => deleteProduct(product._id),
    onError: reloadIfGone(['products', 'inventory']),
    onSuccess: (res, product) => {
      // Removed only if no page is showing it (the details page removes its own copy when it closes)
      queryClient.removeQueries({ queryKey: ['admin', 'product', product._id], type: 'inactive' });
      invalidateAdmin(['products', 'inventory', 'dashboard-stats', 'reviews', 'reviewed-products']);
      markStoreStale();
    },
  });
}

// ---------- Categories ----------

/** Create (no id) or update (with id) a category. Variables: { id?, formData } */
export function useSaveCategoryMutation() {
  return useSingleMutation({
    mutationFn: ({ id, formData }) => (id ? updateCategory(id, formData) : createCategory(formData)),
    onError: reloadIfGone(['categories']),
    onSuccess: () => {
      invalidateAdmin(['categories', 'category', 'dashboard-stats']);
      markStoreStale();
    },
  });
}

/** Activate / deactivate a category. Variables: category */
export function useCategoryStatusMutation() {
  return useSingleMutation({
    mutationFn: (category) => setCategoryStatus(category._id, !category.isActive),
    onError: reloadIfGone(['categories']),
    onSuccess: () => {
      invalidateAdmin(['categories', 'category']);
      markStoreStale();
    },
  });
}

/** Permanently delete a category. Variables: category */
export function useDeleteCategoryMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: (category) => deleteCategory(category._id),
    onError: reloadIfGone(['categories']),
    onSuccess: (res, category) => {
      queryClient.removeQueries({ queryKey: ['admin', 'category', category._id] });
      invalidateAdmin(['categories', 'dashboard-stats']);
      markStoreStale();
    },
  });
}

// ---------- Inventory ----------

/**
 * Save a new stock number from the inventory page. Variables: { id, stock, expectedStock }
 * expectedStock = the number the admin saw; the server refuses if it changed meanwhile (STOCK_CHANGED).
 */
export function useInventoryStockMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: ({ id, stock, expectedStock }) => updateInventoryStockRequest(id, stock, expectedStock),
    onSuccess: (res) => {
      // Update the row and the summary cards in every cached inventory list (the summary covers all products)
      queryClient.setQueriesData({ queryKey: ['admin', 'inventory'] }, (old) =>
        old?.products
          ? { ...old, summary: res.summary, products: old.products.map((p) => (p._id === res.product._id ? res.product : p)) }
          : old
      );
      queryClient.setQueryData(['admin', 'product', res.product._id], (p) => (p ? { ...p, stock: res.product.stock } : p));
      invalidateAdmin(['products', 'dashboard-stats']);
      markStoreStale();
    },
    onError: (err) => {
      // Someone else changed the stock: reload the list so the admin sees the real number
      if (err.response?.data?.errors?.code === 'STOCK_CHANGED') invalidateAdmin(['inventory']);
    },
  });
}

// ---------- Orders ----------

// All order actions return the updated order: store it, and refresh everything that summarises orders
const useOrderMutation = (mutationFn) => {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn,
    onSuccess: (res) => {
      queryClient.setQueryData(['admin', 'order', res.order._id], res.order);
      invalidateAdmin(['orders', 'order-stats', 'customers', 'customer-stats', 'customer', 'dashboard-stats', 'inventory', 'products']);
      markStoreStale(); // a cancellation returns items to stock
    },
    onError: (err, { id }) => {
      // 409 = the order was changed by someone else meanwhile: show its latest state
      if (err.response?.status === 409) queryClient.invalidateQueries({ queryKey: ['admin', 'order', id] });
    },
  });
};

/** Move an order to a new status. Variables: { id, body: { status, note?, cancelReason?, shipping? } } */
export const useOrderStatusMutation = () => useOrderMutation(({ id, body }) => updateOrderStatusRequest(id, body));

/** Save courier / tracking / notes. Variables: { id, shipping } */
export const useOrderShippingMutation = () => useOrderMutation(({ id, shipping }) => updateOrderShippingRequest(id, shipping));

/** Retry returning a cancelled order's items to stock. Variables: { id } */
export const useOrderRestockMutation = () => useOrderMutation(({ id }) => retryOrderRestockRequest(id));

// ---------- Reviews ----------

/** Show / hide a review. Variables: review */
export function useReviewStatusMutation() {
  return useSingleMutation({
    mutationFn: (review) => setReviewStatus(review._id, !review.isApproved),
    onError: reloadIfGone(['reviews', 'reviewed-products']),
    onSuccess: () => {
      invalidateAdmin(['reviews', 'products', 'product', 'dashboard-stats']); // ratings shown on products change
      markStoreStale();
    },
  });
}

/** Permanently delete a review. Variables: review */
export function useDeleteReviewMutation() {
  return useSingleMutation({
    mutationFn: (review) => deleteAdminReview(review._id),
    onError: reloadIfGone(['reviews', 'reviewed-products']),
    onSuccess: () => {
      invalidateAdmin(['reviews', 'reviewed-products', 'products', 'product', 'dashboard-stats']);
      markStoreStale();
    },
  });
}

// ---------- Milestone 5: admin smart automation ----------
// Every automation action reloads the automation views and the orders (an order may have been confirmed).

/** Save automation settings. Variables: { autoConfirm?, risk?, inventory?, expectedVersion } */
export function useAutomationSettingsMutation() {
  const queryClient = useQueryClient();
  return useSingleMutation({
    mutationFn: (body) => updateAutomationSettingsRequest(body),
    onSuccess: (res) => {
      queryClient.setQueryData(['admin', 'automation', 'settings'], res.settings);
      invalidateAdmin(['automation']);
    },
  });
}

/** Resolve or dismiss an alert. Variables: { id, action: 'resolve'|'dismiss', note } */
export function useCloseExceptionMutation() {
  return useSingleMutation({
    mutationFn: ({ id, action, note }) => closeOrderExceptionRequest(id, { action, note }),
    onSettled: () => invalidateAdmin(['automation']),
  });
}

/** Acknowledge, resolve or dismiss a system alert. Variables: { id, action, note } */
export function useSystemAlertMutation() {
  return useSingleMutation({
    mutationFn: ({ id, action, note }) => updateSystemAlertRequest(id, { action, note }),
    onSettled: () => invalidateAdmin(['automation']),
  });
}

/** Business reports. Variables: { action: 'create'|'regenerate'|'send', type, period, body } */
export function useReportMutation() {
  return useSingleMutation({
    mutationFn: ({ action, type, period, body }) => (action === 'create' ? createBusinessReportRequest(body) : changeBusinessReportRequest(action, type, period, body)),
    onSettled: () => invalidateAdmin(['automation']),
  });
}

/** Re-run the automatic checks for one Pending order. Variables: orderId */
export function useRerunVerificationMutation() {
  return useSingleMutation({
    mutationFn: (orderId) => rerunOrderVerificationRequest(orderId),
    onSettled: (_res, _err, orderId) => {
      invalidateAdmin(['automation', 'orders', 'order-stats', 'dashboard-stats']);
      queryClient.invalidateQueries({ queryKey: ['admin', 'order', orderId] });
    },
  });
}

/** Verify Pending orders that were never checked (max 25 per click). */
export function useVerifyPendingMutation() {
  return useSingleMutation({
    mutationFn: () => verifyPendingOrdersRequest(),
    onSettled: () => invalidateAdmin(['automation', 'orders', 'order', 'order-stats']),
  });
}

// ---------- Admin Assistant ----------
/**
 * One message to the assistant: { message, sessionId? } → { session, messages: [question, answer] }.
 * The two messages are added to the cached conversation, whichever one is on screen by then.
 */
export const useAskAssistantMutation = () =>
  useSingleMutation({
    mutationFn: askAssistant,
    onSuccess: ({ session, messages }) => {
      queryClient.setQueryData(['admin', 'assistant', 'session', session.id], (old) => ({ session, messages: [...(old?.messages || []), ...messages] }));
      queryClient.setQueryData(['admin', 'assistant', 'sessions'], (old) => [session, ...(old || []).filter((s) => s.id !== session.id)]);
    },
  });

/**
 * A button on a change the assistant prepared: { operation: confirm | cancel | renew, id, sessionId }. Its new state goes
 * into the conversation, and a new preview (the record had changed) to the end of it. When the result never arrived, the
 * conversation is loaded again: the server knows whether it was carried out.
 */
export const useAssistantButtonMutation = () =>
  useSingleMutation({
    mutationFn: pressAssistantButton,
    onSuccess: ({ session, confirmation, messages }, { operation }) => {
      const state = (b) => (confirmation && b.confirmationId === confirmation.id ? { ...b, confirmation } : b);
      queryClient.setQueryData(['admin', 'assistant', 'session', session.id], (old) => old && { session, messages: [...old.messages.map((m) => ({ ...m, blocks: m.blocks.map(state) })), ...messages] });
      if (messages.length) queryClient.setQueryData(['admin', 'assistant', 'sessions'], (old) => [session, ...(old || []).filter((s) => s.id !== session.id)]);
      if (operation !== 'confirm') return;
      invalidateAdmin(['orders', 'order', 'order-stats', 'customers', 'customer', 'customer-stats', 'dashboard-stats', 'reviews', 'products', 'product', 'categories', 'category', 'inventory', 'automation']);
      markStoreStale(); // ratings, stock, visibility and order states the shop shows
    },
    onError: (_err, { sessionId }) => queryClient.invalidateQueries({ queryKey: ['admin', 'assistant', 'session', sessionId] }),
  });
