import { defineConfig } from '@vite-pwa/assets-generator/config'

// The small picture of an alert in the status bar of a phone, which only uses the shape: the bare galaxy.
export default defineConfig({
  preset: {
    transparent: { sizes: [96], padding: 0 },
    maskable: { sizes: [] },
    apple: { sizes: [] },
    assetName: () => 'push-badge-96x96.png',
  },
  images: ['public/favicon.svg'],
})
