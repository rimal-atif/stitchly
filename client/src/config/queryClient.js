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
