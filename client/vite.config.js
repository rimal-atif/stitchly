import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Bind the IPv4 loopback: on Windows Node may otherwise bind "localhost" to IPv6 [::1] only, which makes
    // http://127.0.0.1:5173 refuse connections. Browsers opening http://localhost:5173 fall back to
    // 127.0.0.1, so both addresses work and the dev server stays local-only.
    host: '127.0.0.1',
  },
});
