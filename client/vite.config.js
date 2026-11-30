/**
 * Client build: Preact + Signals, installable PWA (Workbox) that works offline.
 *
 *   npm run client:dev     development server on https://localhost:5173 style URL
 *                          (proxies /api and /health to the API on port 4000)
 *   npm run client:build   production build into client/dist, served by the API server
 *
 * The product name, colours and icons come from shared/brand.config.js only.
 */
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';
import brand from '../shared/brand.config.js';

const API = process.env.HMS_API_URL || 'http://localhost:4000';

export default defineConfig({
  plugins: [
    preact(),
    {
      name: 'hms-brand-html',
      transformIndexHtml: (html) =>
        html
          .replaceAll('%PRODUCT_NAME%', brand.productName)
          .replaceAll('%THEME_COLOR%', brand.colors.primary)
          .replaceAll('%TAGLINE%', brand.tagline.en),
    },
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['brand/favicon.ico', 'brand/favicon.svg', 'brand/apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: brand.productName,
        short_name: brand.shortName,
        description: brand.tagline.en,
        lang: brand.defaultLocale,
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#FFFFFF',
        theme_color: brand.colors.primary,
        categories: ['medical', 'business', 'productivity'],
        icons: [
          { src: brand.assets.icon192, sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: brand.assets.icon512, sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: '/brand/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallback: '/index.html',
        // API answers carry patient data and must always come from the server.
        navigateFallbackDenylist: [/^\/api\//, /^\/health/],
        runtimeCaching: [
          { urlPattern: ({ url }) => url.pathname.startsWith('/api/'), handler: 'NetworkOnly' },
          { urlPattern: ({ url }) => url.pathname.startsWith('/health'), handler: 'NetworkOnly' },
        ],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: API, changeOrigin: false, secure: false },
      '/health': { target: API, changeOrigin: false, secure: false },
    },
  },
  build: { target: 'es2022', sourcemap: true, outDir: 'dist', emptyOutDir: true },
});
