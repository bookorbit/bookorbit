import { defineConfig } from '@vite-pwa/assets-generator/config'

// The browser tab shows the bare galaxy, not the app icon's dark tile, so favicon.ico has its own source.
export default defineConfig({
  preset: {
    transparent: { sizes: [], favicons: [[48, 'favicon.ico']], padding: 0 },
    maskable: { sizes: [] },
    apple: { sizes: [] },
  },
  images: ['public/favicon.svg'],
})
