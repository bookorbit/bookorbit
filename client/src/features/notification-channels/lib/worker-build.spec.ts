// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { VitePWAOptions } from 'vite-plugin-pwa'

const pwa = vi.hoisted(() => vi.fn<(options: Partial<VitePWAOptions>) => null>(() => null))
vi.mock('vite-plugin-pwa', () => ({ VitePWA: pwa }))

describe('the generated service worker', () => {
  it('is another one whenever push-sw.js is, and leaves that file to the browser', async () => {
    await import('../../../../vite.config')
    const { importScripts, globIgnores } = pwa.mock.lastCall![0].workbox!
    const hash = createHash('sha256')
      .update(readFileSync(resolve(process.cwd(), 'public/push-sw.js')))
      .digest('hex')
    const [, version] = importScripts![0]!.split('push-sw.js?v=')
    expect(version!.length).toBeGreaterThanOrEqual(8)
    expect(hash.startsWith(version!)).toBe(true)
    expect(globIgnores).toContain('**/push-sw.js')
  })
})
