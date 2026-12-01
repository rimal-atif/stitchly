import { Routes, Route, Navigate } from 'react-router-dom';
// Storefront
import NotFound from './pages/NotFound.jsx';
// Admin

function App() {
  return (
    <Routes>
        <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export default App;
