import { Link } from '@tanstack/react-router';
import { SITE } from '../config/site.js';

/**
 * Stitchly wordmark: the name in the display serif with a small "stitched" line
 * and needle beneath it. Pure SVG + text — no image files or logo libraries.
 *   variant: 'dark' (brown on light backgrounds) | 'light' (cream on dark backgrounds)
 */
function Logo({ to = '/', variant = 'dark', size = 'md', onClick }) {
  return (
    <Link to={to} className={`logo logo--${variant} logo--${size}`} onClick={onClick} aria-label={`${SITE.name} home`}>
      <span className="logo__word">{SITE.name}</span>
      <svg className="logo__stitch" viewBox="0 0 120 10" aria-hidden="true" preserveAspectRatio="none">
        <path d="M2 5 H100" strokeDasharray="5 4" />
        <path d="M104 5 L118 5" className="logo__needle" />
        <circle cx="106" cy="5" r="1.4" className="logo__eye" />
      </svg>
    </Link>
  );
}

export default Logo;
