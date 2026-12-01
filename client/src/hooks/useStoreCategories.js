import { useQuery } from '@tanstack/react-query';
import { getStoreCategories } from '../services/api.js';

// Same empty list every time, so components using it in useMemo do not recalculate needlessly
const NO_CATEGORIES = [];

// Flattens the category tree into a list with depth info (for sidebars and dropdowns)
export const flattenCategories = (tree, depth = 0) =>
  tree.flatMap((c) => [{ ...c, depth }, ...flattenCategories(c.subcategories || [], depth + 1)]);

// Categories rarely change, so several components (footer, home, shop, categories page)
// share one cached request through TanStack Query instead of each fetching separately.
export default function useStoreCategories() {
  const { data, isPending, isError } = useQuery({
    queryKey: ['store', 'categories'],
    queryFn: getStoreCategories,
    staleTime: 5 * 60 * 1000, // categories change rarely: treat them as fresh for 5 minutes
  });

  return {
    categories: data || NO_CATEGORIES,
    loading: isPending,
    error: isError ? 'Could not load categories.' : '',
  };
}
