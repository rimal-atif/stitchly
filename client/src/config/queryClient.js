import { QueryClient } from '@tanstack/react-query';

// Only retry when the server could not be reached or had a temporary problem (5xx).
// A 404 ("product not found") or 400 will not change on a second try, so it is shown straight away.
const shouldRetry = (failureCount, error) => {
  const status = error?.response?.status;
  if (status && status < 500) return false;
  return failureCount < 1; // one extra attempt
};

// One shared cache for all server data loaded with TanStack Query (useQuery)
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60 * 1000, // data counts as fresh for 1 minute — revisiting a page within that time makes no new request
      gcTime: 5 * 60 * 1000, // unused data is kept in memory for 5 minutes
      retry: shouldRetry,
      refetchOnWindowFocus: false, // do not reload lists just because the browser tab was focused again
      refetchOnReconnect: true, // do reload after the internet connection comes back
    },
  },
});

// Admin data changes often (orders, stock, reviews), so every admin page re-checks the server
// when it opens. The cached copy is still shown instantly while that happens.
queryClient.setQueryDefaults(['admin'], { staleTime: 0 });

// Removes every cached admin list/detail (used when the admin session ends)
export const clearAdminQueries = () => queryClient.removeQueries({ queryKey: ['admin'] });

/**
 * Marks some admin data as out of date after an action changed it (used by hooks/useAdminMutations.js).
 * `areas` are the second part of the admin query keys, e.g. ['products', 'inventory'] for
 * ['admin', 'products', …] and ['admin', 'inventory', …]. Lists currently on screen reload now;
 * the others reload when their page is opened.
 */
export const invalidateAdmin = (areas) => {
  areas.forEach((area) => queryClient.invalidateQueries({ queryKey: ['admin', area] }));
};

// Storefront data (shop, product pages) reloads the next time a customer page needs it
export const markStoreStale = () => queryClient.invalidateQueries({ queryKey: ['store'], refetchType: 'none' });

// ---------- Customer data (cart, wishlist) ----------
// Keys look like ['customer', userId, 'cart'], so each account has its own cache entries.
// It is always re-checked when a page that shows it opens.
queryClient.setQueryDefaults(['customer'], { staleTime: 0 });

/**
 * Removes cached customer data that does not belong to `currentUserId`
 * (pass null after logout to remove all of it). Another account's bag or wishlist can then never be shown.
 */
export const clearOtherCustomerData = (currentUserId) =>
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] === 'customer' && q.queryKey[1] !== currentUserId });

// ---------- Session ----------
/**
 * Removes everything that belongs to the signed-in person: the session check (['auth']),
 * their bag and wishlist (['customer']) and admin data (['admin']). Public shop data (['store'])
 * is kept. Called on logout, automatic logout (401), and before switching to another account.
 * Safe to call more than once.
 */
export const clearSessionData = () => {
  queryClient.removeQueries({ queryKey: ['auth'] });
  queryClient.removeQueries({ queryKey: ['customer'] });
  queryClient.removeQueries({ queryKey: ['admin'] });
};
