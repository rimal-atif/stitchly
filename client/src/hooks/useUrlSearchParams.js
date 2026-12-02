import { useCallback, useMemo } from 'react';
import { useMatch, useNavigate, useSearch } from '@tanstack/react-router';

/**
 * The page's query string as URLSearchParams, read from TanStack Router (the only copy).
 *
 *   const [params, setParams] = useUrlSearchParams();
 *   params.get('page')                         → '2' (always a string, like the address bar)
 *   setParams(next)                            → adds a history entry (Back returns to the old filters)
 *   setParams(next, { replace: true })         → replaces the current entry
 *   setParams((current) => next)               → `current` is the live address bar, so quick
 *                                                consecutive changes never overwrite each other
 *
 * Filter, sort and page changes keep the scroll position (resetScroll: false).
 *
 * The values come from this page's own route match, not from the newest URL: while the next page is
 * loading, the router already reports the new URL but this page is still on screen. Reading the new
 * URL here would make the page think its filters were cleared (and e.g. re-apply its search box).
 */
function useUrlSearchParams() {
  const search = useSearch({ strict: false });
  const pathname = useMatch({ strict: false, select: (match) => match.pathname });
  const navigate = useNavigate();

  const searchStr = new URLSearchParams(search).toString();
  const params = useMemo(() => new URLSearchParams(searchStr), [searchStr]);

  const setParams = useCallback(
    (next, { replace = false } = {}) => {
      // The visitor is already on their way to another page: this page must not change the URL any more
      if (window.location.pathname !== pathname) return;
      const value = typeof next === 'function' ? next(new URLSearchParams(window.location.search)) : next;
      navigate({
        to: pathname,
        search: Object.fromEntries(new URLSearchParams(value)),
        replace,
        resetScroll: false,
      });
    },
    [navigate, pathname]
  );

  return [params, setParams];
}

export default useUrlSearchParams;
