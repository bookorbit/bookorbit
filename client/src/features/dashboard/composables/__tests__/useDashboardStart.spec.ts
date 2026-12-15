import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import type { GetStartedWidgetData } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  user: null as unknown as { value: { id: number } | null },
  fetchGetStarted: vi.fn<() => Promise<unknown>>(),
}))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: mocks.user }) }))
vi.mock('../../api/dashboard-widget.api', () => ({ fetchGetStarted: mocks.fetchGetStarted }))

import { useDashboardStart } from '../useDashboardStart'

const STORAGE_KEY = 'bookorbit:dashboard:start'
const NEW_READER: GetStartedWidgetData = {
  steps: [{ id: 'open-book', done: false }],
  waiting: ['currently-reading'],
  openBooks: { reading: 0, listening: 0 },
}

function start() {
  let result!: ReturnType<typeof useDashboardStart>
  const wrapper = mount({
    setup() {
      result = useDashboardStart()
      return () => null
    },
  })
  return { ...result, unmount: () => wrapper.unmount() }
}

describe('useDashboardStart', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    mocks.user = ref({ id: 7 })
    mocks.fetchGetStarted.mockReset().mockResolvedValue(NEW_READER)
  })
  afterEach(() => vi.useRealTimers())

  it('holds the page back until it hears what is empty', async () => {
    const { isKnown, waiting, steps } = start()
    expect(isKnown.value).toBe(false)

    await flushPromises()

    expect(isKnown.value).toBe(true)
    expect([...waiting.value]).toEqual(['currently-reading'])
    expect(steps.value).toHaveLength(1)
  })

  it('opens in its last shape on the next visit, without waiting', async () => {
    start().unmount()
    await flushPromises()
    start()
    await flushPromises()
    mocks.fetchGetStarted.mockReturnValue(new Promise(() => {}))

    const { isKnown, waiting, steps } = start()

    expect(isKnown.value).toBe(true)
    expect([...waiting.value]).toEqual(['currently-reading'])
    expect(steps.value).toEqual([])
  })

  it('does not take over what another reader left on this device', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userId: 8, waiting: ['your-week'], openBooks: { reading: 1, listening: 1 } }))

    expect(start().isKnown.value).toBe(false)
  })

  it.each(['nonsense', 'null', '{"userId":7}', '{"userId":7,"waiting":["your-week"]}'])('reads past %s in storage', (stored) => {
    localStorage.setItem(STORAGE_KEY, stored)

    expect(start().isKnown.value).toBe(false)
  })

  it('draws everything when the answer is slow, then follows it', async () => {
    let answer!: (data: GetStartedWidgetData) => void
    mocks.fetchGetStarted.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { isKnown, waiting, openBooks } = start()

    await vi.advanceTimersByTimeAsync(1_500)
    expect(isKnown.value).toBe(true)
    expect(waiting.value.size).toBe(0)
    expect(openBooks.value.reading).toBeGreaterThan(3)

    answer(NEW_READER)
    await flushPromises()
    expect([...waiting.value]).toEqual(['currently-reading'])
  })
})
