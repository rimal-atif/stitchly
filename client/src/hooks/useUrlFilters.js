import { useCallback } from 'react';
import useUrlSearchParams from './useUrlSearchParams.js';

/**
 * List filters stored in the URL (?search=…&sort=…&page=2), so they survive a refresh
 * and the browser Back button returns to the same filtered list.
 *
 *   const { get, page, setFilters, clear } = useUrlFilters({ sort: 'newest' });
 *   setFilters({ status: 'low' })        → also goes back to page 1
 *   setFilters({ page: '3' }, true)      → keeps the other filters
 */
function useUrlFilters(defaults = {}) {
  const [params, setParams] = useUrlSearchParams();

  const get = useCallback((key) => params.get(key) || defaults[key] || '', [params, defaults]);
  const page = Math.max(1, Number(params.get('page')) || 1);

  const setFilters = useCallback(
    (changes, keepPage = false) => {
      setParams(
        () => {
          // Start from the URL as it is right now (React Router's "prev" can be one render old
          // when two filters change quickly, which would undo the first change)
          const next = new URLSearchParams(window.location.search);
          Object.entries(changes).forEach(([key, value]) => {
            // Empty values and default values are left out of the URL to keep it short
            if (!value || value === defaults[key]) next.delete(key);
            else next.set(key, value);
          });
          if (!keepPage) next.delete('page');
          return next;
        },
        { replace: true }
      );
    },
    [setParams, defaults]
  );

  const clear = useCallback(() => setParams({}, { replace: true }), [setParams]);

  return { params, get, page, setFilters, clear };
}

export default useUrlFilters;
