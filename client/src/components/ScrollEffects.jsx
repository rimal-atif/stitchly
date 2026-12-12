import { useEffect } from 'react';
import { useRouter } from '@tanstack/react-router';

/**
 * Elegant motion for the whole app — no animation library, only CSS transitions (styles/motion.css)
 * started by an IntersectionObserver:
 *   - sections, headings, cards and images fade up as they scroll into view; cards in the same
 *     row get a short staggered delay;
 *   - content that appears later (product lists after loading, a new page) is picked up by a
 *     MutationObserver and animated the same way;
 *   - after each page change the page content fades in briefly (Web Animations API). This starts
 *     once the new page is shown, so navigation is never delayed.
 * Only opacity and transform are animated (no layout shifts). With "reduce motion" switched on in
 * the operating system nothing is hidden or moved.
 */

// What fades in on scroll. Elements that share a parent are staggered.
const REVEAL_SELECTORS = [
  '.section-head',
  '.shop-banner .container > *',
  '.category-tile',
  '.product-card',
  '.value-card',
  '.brand-band__copy',
  '.brand-band__art',
  '.store-footer__top',
  '.store-footer__grid > *',
  '.pd-gallery',
  '.pd-info',
  '.reviews__summary',
  '.review-card',
  '.account-card',
  '.cart-item',
  '.checkout-card',
  '.order-row',
  '.about-copy > *',
  '.store-empty--panel',
  '.stat-card',
  '.panel',
  '.outfit-card',
  '.stylist-cta__inner > *',
].join(',');

const STAGGER_MS = 70;
const REVEAL_MS = 750; // keep in step with --reveal-duration in styles/motion.css
const MAX_STAGGER_STEPS = 6;

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function ScrollEffects() {
  const router = useRouter();

  // Scroll-triggered reveals
  useEffect(() => {
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          el.dataset.reveal = 'shown';
          observer.unobserve(el);
          // Once the fade has finished, drop the reveal styles so the element's own hover
          // transitions apply again without any delay
          const delay = parseInt(el.style.getPropertyValue('--reveal-delay'), 10) || 0;
          setTimeout(() => {
            if (el.dataset.reveal === 'shown') el.dataset.reveal = 'done';
          }, REVEAL_MS + delay + 60);
        });
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0.08 }
    );

    // Marks new elements as "waiting to be shown" and watches them. Elements left "pending" by an
    // earlier run of this effect (React's development double-run, hot reload) are watched again.
    const watched = new WeakSet();
    const scan = () => {
      document.querySelectorAll(REVEAL_SELECTORS).forEach((el) => {
        if (watched.has(el)) return;
        // A <form> with a field named "style" or "dataset" hides those properties: leave such elements alone
        if (typeof el.style?.setProperty !== 'function' || !el.dataset) return;
        const state = el.dataset.reveal;
        if (state && state !== 'pending') return; // already shown
        if (!state) {
          // Stagger siblings of the same kind (e.g. the cards of one grid)
          const siblings = el.parentElement ? [...el.parentElement.children].filter((c) => c.matches(REVEAL_SELECTORS)) : [];
          const step = Math.min(Math.max(siblings.indexOf(el), 0), MAX_STAGGER_STEPS);
          el.style.setProperty('--reveal-delay', `${step * STAGGER_MS}ms`);
          el.dataset.reveal = 'pending';
        }
        watched.add(el);
        observer.observe(el);
      });
    };

    let frame = 0;
    const scheduleScan = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        scan();
      });
    };

    // Fail-safe: content must never stay invisible. If the observer has not revealed an element that is on
    // (or above) the screen — e.g. the tab was in the background, or the browser paused the observer —
    // show it anyway. Runs shortly after each scan and whenever the tab becomes visible again.
    const revealStragglers = () => {
      document.querySelectorAll('[data-reveal="pending"]').forEach((el) => {
        if (el.getBoundingClientRect().top < window.innerHeight) {
          el.dataset.reveal = 'done';
          observer.unobserve(el);
        }
      });
    };
    let safety = 0;
    const scheduleSafety = () => {
      if (safety) return; // one pending check at a time, so frequent DOM changes cannot postpone it
      safety = setTimeout(() => { safety = 0; revealStragglers(); }, 1500);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') { scan(); scheduleSafety(); }
    };

    scan();
    scheduleSafety();
    const mutations = new MutationObserver(() => { scheduleScan(); scheduleSafety(); });
    mutations.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('scroll', scheduleSafety, { passive: true });

    return () => {
      window.removeEventListener('scroll', scheduleSafety);
      cancelAnimationFrame(frame);
      clearTimeout(safety);
      mutations.disconnect();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // A short fade of the page content after each page change (not for filter / sort changes)
  useEffect(() => {
    if (prefersReducedMotion()) return undefined;
    return router.subscribe('onResolved', ({ fromLocation, toLocation, pathChanged }) => {
      if (!fromLocation || !pathChanged || fromLocation.pathname === toLocation.pathname) return;
      const main = document.querySelector('.admin-content, .app-main');
      main?.animate?.(
        [
          { opacity: 0, transform: 'translateY(8px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 320, easing: 'cubic-bezier(0.22, 0.65, 0.25, 1)' }
      );
    });
  }, [router]);

  return null;
}

export default ScrollEffects;
