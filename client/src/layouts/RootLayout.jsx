import { Outlet } from '@tanstack/react-router';
import { AuthProvider } from '../context/AuthContext.jsx';
import { WishlistProvider } from '../context/WishlistContext.jsx';
import { CartProvider } from '../context/CartContext.jsx';
import MainLayout from './MainLayout.jsx';
import NotFound from '../pages/NotFound.jsx';
import ScrollEffects from '../components/ScrollEffects.jsx';

/**
 * The root route (see router.jsx) renders the session, wishlist and bag providers once, for every
 * page (they use router hooks, so they live inside the router). They never remount on navigation.
 */
export function AppProviders() {
  return (
    <AuthProvider>
      <WishlistProvider>
        <CartProvider>
          <Outlet />
          <ScrollEffects />
        </CartProvider>
      </WishlistProvider>
    </AuthProvider>
  );
}

// Unknown URLs (including unknown /admin/… paths) show the storefront "page not found" page
export function NotFoundPage() {
  return (
    <MainLayout>
      <NotFound />
    </MainLayout>
  );
}
