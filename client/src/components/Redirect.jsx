import { useEffect, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';

/**
 * Sends the visitor to another page as soon as it is shown (used by the route guards and login pages).
 *   <Redirect to="/login" state={{ from }} />     a route path
 *   <Redirect href="/shop?new=true#top" />       a full URL saved earlier (path + query + hash)
 *
 * It navigates exactly ONCE, to the destination it was first shown with. While the new page loads,
 * the old page stays on screen but the router already reports the new URL, so the page re-renders
 * with different values (e.g. the "come back to" address is gone). TanStack Router's own <Navigate>
 * would start a new navigation on every such render; this one ignores them.
 */
function Redirect({ to, href, replace = true, state }) {
  const navigate = useNavigate();
  const target = useRef({ to, href, replace, state }); // the first destination wins
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return; // also keeps React's development double-run from navigating twice
    sent.current = true;
    const { to: path, href: url, replace: rep, state: st } = target.current;
    navigate(url ? { href: url, replace: rep, state: st } : { to: path, replace: rep, state: st });
  }, [navigate]);

  return null;
}

export default Redirect;
