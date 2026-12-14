import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command, mode }) => {
  // A production build talks to the Azure API by its FULL https address (the site itself may be hosted on Vercel or
  // on the Azure VM). Stop the build instead of shipping a site that calls localhost or a relative /api.
  if (command === 'build') {
    const env = loadEnv(mode, process.cwd(), 'VITE_');
    const api = (env.VITE_API_BASE_URL || env.VITE_API_URL || '').trim();
    if (!/^https:\/\/[^/]+\/api\/?$/i.test(api) || /localhost|127\.0\.0\.1/i.test(api)) {
      throw new Error('VITE_API_BASE_URL must be the https address of the Stitchly API ending in /api (e.g. https://<azure host>/api).');
    }
  }
  return {
    plugins: [react()],
    server: {
      port: 5173,
      // Bind the IPv4 loopback: on Windows Node may otherwise bind "localhost" to IPv6 [::1] only, which makes
      // http://127.0.0.1:5173 refuse connections. Browsers opening http://localhost:5173 fall back to
      // 127.0.0.1, so both addresses work and the dev server stays local-only.
      host: '127.0.0.1',
    },
  };
});
