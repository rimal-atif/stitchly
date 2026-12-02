import { Outlet } from '@tanstack/react-router';
import Navbar from '../components/Navbar.jsx';
import Footer from '../components/Footer.jsx';
import CartToast from '../components/store/CartToast.jsx';

// children: used by the "page not found" page, which is shown outside the normal route tree
function MainLayout({ children }) {
  return (
    <div className="app-shell">
      <Navbar />
      <main className="app-main">
        {children ?? <Outlet />}
      </main>
      <Footer />
      <CartToast />
    </div>
  );
}

export default MainLayout;
