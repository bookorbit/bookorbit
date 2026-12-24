import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import type { StorygraphBookSyncState, StorygraphSettings } from '@bookorbit/types'
import { setClockFormat } from '@/i18n/clock-format'

const LAST_SYNCED_AT = '2026-01-15T14:05:00'

vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }))
vi.mock('../useStorygraphSettings', () => ({
  useStorygraphSettings: () => ({
    settings: ref({ effectiveEnabled: true, bookSyncMode: 'all_eligible' } as StorygraphSettings),
    fetchSettings: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }),
}))
vi.mock('../../api/storygraph.api', () => ({
  fetchStorygraphBookSyncState: vi.fn<() => Promise<Partial<StorygraphBookSyncState>>>(async () => ({
    syncEnabled: true,
    canSyncNow: false,
    lastSyncedAt: LAST_SYNCED_AT,
  })),
  startStorygraphBookSync: vi.fn<() => Promise<void>>(),
  updateStorygraphBookSyncState: vi.fn<() => Promise<void>>(),
}))

import { useStorygraphBookSyncState } from '../useStorygraphBookSyncState'

describe('useStorygraphBookSyncState', () => {
  afterEach(() => setClockFormat(null))

  it('writes the last sync on the clock the account chose', async () => {
    const scope = effectScope()
    const { statusText } = scope.run(() => useStorygraphBookSyncState(ref(1)))!
    await flushPromises()

    setClockFormat('24h')
    expect(statusText.value).toContain('14:05')

    setClockFormat('12h')
    expect(statusText.value).toContain('2:05')
    expect(statusText.value).not.toContain('14:05')
    scope.stop()
  })
})
