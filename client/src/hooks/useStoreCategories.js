import { useEffect, useState } from 'react';
import { getStoreCategories } from '../services/api.js';

// Categories rarely change, so several components (navbar, footer, home, shop)
// share one request per page load instead of each fetching separately.
let cachedRequest = null;

export const loadStoreCategories = (force = false) => {
  if (!cachedRequest || force) {
    cachedRequest = getStoreCategories().catch((error) => {
      cachedRequest = null; // allow a retry next time
      throw error;
    });
  }
  return cachedRequest;
};

// Flattens the category tree into a list with depth info (for sidebars and dropdowns)
export const flattenCategories = (tree, depth = 0) =>
  tree.flatMap((c) => [{ ...c, depth }, ...flattenCategories(c.subcategories || [], depth + 1)]);

export default function useStoreCategories() {
  const [state, setState] = useState({ categories: [], loading: true, error: '' });

  useEffect(() => {
    let cancelled = false;
    loadStoreCategories()
      .then((categories) => !cancelled && setState({ categories, loading: false, error: '' }))
      .catch(() => !cancelled && setState({ categories: [], loading: false, error: 'Could not load categories.' }));
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
