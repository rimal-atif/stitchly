/**
 * Turns a URL such as "/shop?new=true" into TanStack Router <Link> props: { to: '/shop', search: { new: 'true' } }.
 * (A TanStack <Link to> is a path only; the query string goes in `search`.)
 *   <Link {...linkTo(url)} className="…">
 */
const linkTo = (url) => {
  const [path, query = ''] = url.split('?');
  return { to: path, search: Object.fromEntries(new URLSearchParams(query)) };
};

export default linkTo;
