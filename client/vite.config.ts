import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { Agent } from 'node:http'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { lucideIconsPlugin } from './build/vite-plugin-lucide-icons.ts'

const apiAgent = new Agent({ keepAlive: true })
/** Lets a second dev client point at a throwaway API instance, so restart testing leaves the main stack alone. */
const apiTarget = process.env.BOOKORBIT_API_TARGET ?? 'http://localhost:6262'
const offlineShellUrl = '__bookorbit_offline_shell'
/** Alerts from the server. The hash changes the worker whenever this file does, so browsers that have an old one update. */
const pushWorker = 'push-sw.js'
const pushWorkerHash = createHash('sha256')
  .update(readFileSync(new URL(`./public/${pushWorker}`, import.meta.url)))
  .digest('hex')
  .slice(0, 12)
const localeCatalogModule = /[\\/]src[\\/]locales[\\/]([A-Za-z-]+)\.json(?:\?.*)?$/

// https://vite.dev/config/
export default defineConfig({
  define: {
    __INTLIFY_PROD_DEVTOOLS__: false,
    __VUE_I18N_FULL_INSTALL__: true,
    __VUE_I18N_LEGACY_API__: false,
  },
  plugins: [
    vue(),
    vueDevTools(),
    tailwindcss(),
    lucideIconsPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: [
        'favicon.ico',
        'favicon.svg',
        'apple-touch-icon-180x180.png',
        'pwa-64x64.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'maskable-icon-512x512.png',
      ],
      manifest: {
        name: 'BookOrbit',
        short_name: 'BookOrbit',
        description: 'Your personal book library and reading space',
        theme_color: '#1e1e18',
        background_color: '#fafaf8',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'pwa-64x64.png',
            sizes: '64x64',
            type: 'image/png',
          },
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          {
            name: 'Dashboard',
            short_name: 'Dashboard',
            url: '/dashboard',
            icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }],
          },
          {
            name: 'Libraries',
            short_name: 'Libraries',
            url: '/libraries',
            icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }],
          },
          {
            name: 'Settings',
            short_name: 'Settings',
            url: '/settings',
            icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }],
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        importScripts: [`${pushWorker}?v=${pushWorkerHash}`],
        // The browser keeps an imported script with the worker, so the precache would only add a second copy.
        // Lucide icon files and non-English catalogs are fetched on demand and cached at runtime
        // below; precaching them would download every icon and every language on install.
        globIgnores: [`**/${pushWorker}`, '**/assets/foliate/**', '**/assets/lucide/**', '**/assets/locale-catalog-*.js'],
        // Keep the offline shell at a separate path. Workbox maps '/' and its query variants to
        // precached index.html before the NetworkFirst route can contact the auth proxy.
        manifestTransforms: [
          (entries) => ({
            manifest: entries.map((entry) => (entry.url === 'index.html' ? { ...entry, url: offlineShellUrl } : entry)),
          }),
        ],
        navigateFallback: null,
        runtimeCaching: [
          {
            // Page loads must hit the network first: an edge auth proxy (e.g. Cloudflare Access) needs to
            // see every navigation to redirect an expired session to its login page. Serving the precached
            // shell unconditionally (the old `navigateFallback` behavior) hid the request from the proxy
            // entirely and left the app stuck logged out with no way back in short of clearing site data.
            urlPattern: ({ request, url }) => request.mode === 'navigate' && !url.pathname.startsWith('/api/'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'app-shell',
              // No networkTimeoutSeconds: a slow proxy redirect must win over the cached page.
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
              precacheFallback: {
                fallbackURL: offlineShellUrl,
              },
              // Status 0 here would include an auth proxy's opaqueredirect and cache it as the page.
              cacheableResponse: {
                statuses: [200],
              },
            },
          },
          {
            urlPattern: /^.*\/api\/v1\/books\/\d+\/cover\?(?:[^#]*&)?t=[^#]*$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'book-covers',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^.*\/api\/v1\/books\/\d+\/thumbnail\?(?:[^#]*&)?t=[^#]*$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'book-thumbnails',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^.*\/api\/v1\/books\/\d+\/cover(\?.*)?$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'book-covers',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^.*\/api\/v1\/books\/\d+\/thumbnail(\?.*)?$/,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'book-thumbnails',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            // Content-hashed names, so a cached catalog is never stale.
            urlPattern: /\/assets\/locale-catalog-[^/]+\.js$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'locale-catalogs',
              expiration: { maxEntries: 4 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // The folder is named after the Lucide version, so a cached icon is never stale.
            urlPattern: /\/assets\/lucide\/[^/]+\/[a-z0-9-]+\.svg$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'lucide-icons',
              expiration: { maxEntries: 300 },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
        type: 'module',
      },
    }),
  ],
  build: {
    rolldownOptions: {
      output: {
        // Without a group, every icon shared between two chunks becomes its own sub-kilobyte file,
        // and the first page preloads well over a hundred of them.
        codeSplitting: {
          groups: [{ name: 'lucide-icons', test: /[\\/]@lucide[\\/]vue[\\/]/ }],
        },
        // A distinct prefix lets the service worker skip languages the user never opens.
        chunkFileNames: (chunk) => {
          const locale = chunk.facadeModuleId?.match(localeCatalogModule)?.[1]
          return locale && locale !== 'en' ? 'assets/locale-catalog-[name]-[hash].js' : 'assets/[name]-[hash].js'
        },
      },
    },
  },
  resolve: {
    dedupe: ['vue'],
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@bookorbit/types': fileURLToPath(new URL('../packages/types/src/index.ts', import.meta.url)),
    },
  },
  optimizeDeps: {
    include: ['@tanstack/vue-virtual'],
  },
  server: {
    port: 6263,
    strictPort: true,
    host: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: apiTarget,
        agent: apiAgent,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            if (req.headers.host) proxyReq.setHeader('x-forwarded-host', req.headers.host)
            const localPort = (req.socket as { localPort?: number })?.localPort
            if (localPort) proxyReq.setHeader('x-forwarded-port', String(localPort))
            proxyReq.setHeader('x-forwarded-proto', 'http')
          })
        },
      },
      '/socket.io': {
        target: apiTarget,
        ws: true,
        changeOrigin: true,
      },
    },
  },
})
