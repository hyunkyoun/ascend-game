/**
 * The web app's own Vite config, with a separate dependency cache per e2e server
 * (E2E_VITE_CACHE). Two dev servers on one project share node_modules/.vite by default and
 * race each other (and a developer's server on 5173) while re-optimizing deps.
 * Used by playwright.config.ts as `vite --config <this file>` with cwd apps/web.
 */
import { defineConfig, mergeConfig } from 'vite';
import base from '../../../apps/web/vite.config.ts';

export default mergeConfig(
  base,
  defineConfig({
    cacheDir: process.env.E2E_VITE_CACHE ?? 'node_modules/.vite-e2e',
  }),
);
