import React from 'react';
import ReactDOM from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './config/queryClient.js';
import { router } from './router.jsx';
import './styles/global.css';
import './styles/admin.css';
import './styles/admin-catalog.css';
import './styles/store.css';
import './styles/store-product.css';
import './styles/store-cart.css';
import './styles/orders.css';
import './styles/admin-manage.css';
import './styles/admin-automation.css';
import './styles/admin-assistant.css';
import './styles/stylist.css';
import './styles/assistant.css';
import './styles/contact.css';
import './styles/motion.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {/* TanStack Query: caches server data (store categories and products) for the whole app */}
    <QueryClientProvider client={queryClient}>
      {/* TanStack Router: the pages and their URLs (see router.jsx) */}
      <RouterProvider router={router} />
    </QueryClientProvider>
  </React.StrictMode>
);
