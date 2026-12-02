import { Link, useMatchRoute } from '@tanstack/react-router';

const NO_ACTIVE_PROPS = {}; // the className below decides the active style (no extra "active" class)

/**
 * A menu link that knows whether its page is open, using TanStack Router's route matching.
 *   className: a string, or ({ isActive }) => string
 *   end:       only active on exactly this path (otherwise also on its sub-pages, e.g. /admin/products/123)
 * The query string is ignored, like before.
 */
function NavLink({ to, search, end = false, className, ...rest }) {
  const matchRoute = useMatchRoute();
  const isActive = Boolean(matchRoute({ to, fuzzy: !end }));

  return (
    <Link
      to={to}
      search={search}
      activeOptions={{ exact: end, includeSearch: false }}
      activeProps={NO_ACTIVE_PROPS}
      className={typeof className === 'function' ? className({ isActive }) : className}
      {...rest}
    />
  );
}

export default NavLink;
