import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const VENDOR = /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/;
const SUPABASE = /[\\/]node_modules[\\/]@supabase[\\/]/;

export default defineConfig({
  plugins: [react()],
  envDir: '../..',
  server: { port: 5173 },
  build: {
    rollupOptions: {
      output: {
        // Long-lived vendor chunks: app deploys don't bust the React / Supabase caches.
        manualChunks(id: string) {
          if (VENDOR.test(id)) return 'vendor';
          if (SUPABASE.test(id)) return 'supabase';
          return undefined;
        },
      },
    },
  },
});
