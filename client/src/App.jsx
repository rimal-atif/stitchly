import { Routes, Route, Navigate } from 'react-router-dom';
// Storefront
import NotFound from './pages/NotFound.jsx';
// Admin
import AdminLogin from './pages/admin/AdminLogin.jsx';

function App() {
  return (
    <Routes>
        <Route path="*" element={<NotFound />} />

      {/* ---------- Admin (separate login and layout) ---------- */}
      <Route path="/admin/login" element={<AdminLogin />} />
    </Routes>
  );
}

export default App;
