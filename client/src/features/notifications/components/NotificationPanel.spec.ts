import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

import { activateI18nLocale } from '@/i18n'
import { NotificationType, Permission, type NotificationItem } from '@bookorbit/types'
import NotificationPanel from './NotificationPanel.vue'
import NotificationSheet from './NotificationSheet.vue'

const push = vi.fn<(to: unknown) => void>()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

const user = ref({ isSuperuser: false, permissions: [] as string[] })
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user }) }))

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api }))
const markAsRead = vi.fn<(id: number) => Promise<void>>().mockResolvedValue(undefined)

const needsYou = ref<NotificationItem[]>([])
const others = ref<NotificationItem[]>([])
const loading = ref(false)
const loadFailed = ref(false)
const pendingClear = ref<{ scope: 'all' | 'read'; committing: boolean } | null>(null)
const fetchNotifications = vi.fn<(reset?: boolean) => Promise<void>>().mockResolvedValue(undefined)
const undoClear = vi.fn<() => void>()

vi.mock('../composables/useNotifications', () => ({
  useNotifications: () => ({
    total: ref(0),
    unreadCount: ref(0),
    loading,
    hasMore: ref(false),
    loadFailed,
    needsYou,
    others,
    visibleUnreadCount: computed(() => needsYou.value.length),
    pendingClear,
    fetchNotifications,
    fetchAttention: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    markAsRead,
    formatRelativeTime: () => 'now',
    markAllAsRead: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    dismiss: vi.fn<(id: number) => Promise<void>>().mockResolvedValue(undefined),
    requestClear: vi.fn<(scope: string) => Promise<void>>().mockResolvedValue(undefined),
    undoClear,
  }),
}))

const passthrough = { template: '<div><slot /></div>' }
const stubs = {
  SheetHeader: passthrough,
  SheetTitle: passthrough,
  SheetDescription: passthrough,
  Tooltip: passthrough,
  TooltipTrigger: passthrough,
  TooltipContent: { template: '<div />' },
  DropdownMenu: passthrough,
  DropdownMenuTrigger: passthrough,
  DropdownMenuContent: passthrough,
  DropdownMenuItem: passthrough,
  NotificationCard: { props: ['notification'], template: '<div data-testid="card">{{ notification.id }}</div>' },
  NotificationItemRow: { props: ['notification'], template: '<div data-testid="row">{{ notification.id }}</div>' },
}

function item(id: number, updatedAt = new Date().toISOString()): NotificationItem {
  return {
    id,
    type: NotificationType.ScanFailed,
    title: `Item ${id}`,
    message: null,
    actionUrl: null,
    meta: null,
    read: false,
    count: 1,
    createdAt: updatedAt,
    updatedAt,
  }
}

function mountPanel() {
  return mount(NotificationPanel, { global: { stubs } })
}

function button(wrapper: ReturnType<typeof mountPanel>, label: string) {
  return wrapper.findAll('button').find((candidate) => candidate.text() === label)
}

enableAutoUnmount(afterEach)

describe('NotificationPanel', () => {
  beforeEach(() => {
    activateI18nLocale('en')
    needsYou.value = []
    others.value = []
    loading.value = false
    loadFailed.value = false
    pendingClear.value = null
    vi.clearAllMocks()
  })

  it('says so when a load fails, instead of claiming there is nothing', async () => {
    loadFailed.value = true
    const wrapper = mountPanel()

    expect(wrapper.text()).toContain('Notifications did not load')
    expect(wrapper.text()).not.toContain('You are all caught up')

    await button(wrapper, 'Retry')!.trigger('click')
    expect(fetchNotifications).toHaveBeenCalledWith(true)
  })

  it('offers the preferences when there is nothing to show', async () => {
    const wrapper = mountPanel()

    expect(wrapper.text()).toContain('You are all caught up')

    await button(wrapper, 'Choose what notifies you')!.trigger('click')
    expect(push).toHaveBeenCalledWith({ name: 'settings-notifications' })
    expect(wrapper.emitted('navigate')).toHaveLength(1)
  })

  it('shows five of a long backlog of problems until asked for the rest', async () => {
    needsYou.value = Array.from({ length: 8 }, (_, index) => item(index + 1))
    const wrapper = mountPanel()

    expect(wrapper.findAll('[data-testid="card"]')).toHaveLength(5)

    await button(wrapper, 'Show all 8')!.trigger('click')
    expect(wrapper.findAll('[data-testid="card"]')).toHaveLength(8)
  })

  it('groups everything else by day', () => {
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    others.value = [item(1), item(2, yesterday.toISOString()), item(3, '2020-01-01T00:00:00.000Z')]
    const wrapper = mountPanel()

    expect(wrapper.findAll('h3').map((heading) => heading.text())).toEqual(['Today', 'Yesterday', 'Earlier'])
  })

  it('offers undo only until the clear has been sent', async () => {
    pendingClear.value = { scope: 'all', committing: false }
    const wrapper = mountPanel()

    await button(wrapper, 'Undo')!.trigger('click')
    expect(undoClear).toHaveBeenCalledOnce()

    pendingClear.value = { scope: 'all', committing: true }
    await wrapper.vm.$nextTick()
    expect(button(wrapper, 'Undo')).toBeUndefined()
  })

  it('has a close button on a phone only', () => {
    expect(mountPanel().find('button[aria-label="Close"]').exists()).toBe(false)
    expect(
      mount(NotificationPanel, { props: { isMobile: true }, global: { stubs } })
        .find('button[aria-label="Close"]')
        .exists(),
    ).toBe(true)
  })

  describe('author enrichment failures', () => {
    const failure = { ...item(7), type: NotificationType.AuthorEnrichmentFailed, meta: { sessionTotal: 1, sessionDone: 1, failed: 1 } }

    function reportButton(report: Element, label: string) {
      return [...report.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)!
    }

    function mountWithActions(isMobile = false) {
      return mount(NotificationPanel, {
        attachTo: document.body,
        props: { isMobile },
        global: { stubs: { ...stubs, NotificationCard: false, NotificationItemRow: false } },
      })
    }

    beforeEach(() => {
      api.mockReset()
      user.value.permissions = [Permission.ManageMetadataConfig]
    })

    it('keeps the report open when marking a card read moves it into history, and retries only on request', async () => {
      needsYou.value = [failure]
      markAsRead.mockImplementationOnce(async () => {
        needsYou.value = []
        others.value = [{ ...failure, read: true }]
      })
      api.mockResolvedValueOnce(Response.json({ items: [{ authorId: 4, name: 'Alice', error: 'Timeout' }], total: 1, page: 1, limit: 50 }))
      const wrapper = mountWithActions()
      const action = wrapper.get('button[aria-haspopup="dialog"]')
      expect(action.text()).toBe('View failed authors')
      await action.trigger('click')
      await flushPromises()

      expect(markAsRead).toHaveBeenCalledExactlyOnceWith(7)
      expect(wrapper.emitted('navigate')).toBeUndefined()
      expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/authors/enrichment/failed?page=1&limit=50', expect.anything())
      const report = document.querySelector('[role="dialog"]')!
      expect(report.textContent).toContain('Alice')
      api.mockResolvedValueOnce(Response.json({ requeued: 1 }))
      const retry = reportButton(report, 'Retry all failed')
      retry.click()
      retry.click()
      await flushPromises()
      expect(api).toHaveBeenCalledTimes(2)
      expect(api).toHaveBeenLastCalledWith('/api/v1/authors/enrichment/retry-failed', { method: 'POST' })
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })

    it('opens read failures on mobile and distinguishes load errors from an empty report', async () => {
      others.value = [{ ...failure, read: true }]
      api.mockResolvedValueOnce(new Response(null, { status: 503 }))
      const wrapper = mountWithActions(true)
      await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
      await flushPromises()

      expect(markAsRead).not.toHaveBeenCalled()
      const report = document.querySelector('[role="dialog"]')!
      expect(report.querySelector('[role="alert"]')).toBeTruthy()
      expect(report.textContent).not.toContain('No failed items.')
      api.mockResolvedValueOnce(Response.json({ items: [], total: 0, page: 1, limit: 50 }))
      report.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
      await flushPromises()
      expect(report.textContent).toContain('No failed items.')
      expect(report.textContent).not.toContain('Retry all failed')
      report.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click()
      await flushPromises()
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      await vi.waitFor(() => expect(document.activeElement).toBe(wrapper.get('[role="region"]').element))
    })

    it.each([false, true])('pages in the report and leaves notifications open on Escape (mobile %s)', async (isMobile) => {
      others.value = [{ ...failure, read: true }]
      const page = (number: number) => Response.json({ items: [{ authorId: number, name: `Author ${number}` }], total: 51, page: number, limit: 50 })
      api.mockResolvedValueOnce(page(1)).mockResolvedValueOnce(page(2))
      const wrapper = mount(NotificationSheet, {
        attachTo: document.body,
        props: { iconRadiusClass: 'rounded-md', isMobile },
        global: { stubs: { Tooltip: passthrough, TooltipTrigger: passthrough, TooltipContent: true } },
      })
      await wrapper.get('button[aria-label="Notifications"]').trigger('click')
      await flushPromises()
      const panel = document.querySelector('[role="dialog"]')!
      panel.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click()
      await flushPromises()
      const report = document.querySelectorAll('[role="dialog"]')[1]
      expect(report.textContent).toContain('Author 1')
      reportButton(report, 'Next').click()
      await flushPromises()
      expect(api).toHaveBeenLastCalledWith('/api/v1/authors/enrichment/failed?page=2&limit=50', expect.anything())
      expect(report.textContent).toContain('Author 2')
      expect(reportButton(report, 'Next').disabled).toBe(true)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await flushPromises()
      expect(report.isConnected).toBe(false)
      expect(panel.isConnected).toBe(true)
      await vi.waitFor(() => expect(panel.contains(document.activeElement)).toBe(true))
    })

    it('only offers the report for failures with current metadata permission', async () => {
      user.value.permissions = []
      needsYou.value = [failure]
      others.value = [
        { ...failure, read: true, id: 8 },
        { ...item(9), type: NotificationType.AuthorEnrichmentCompleted },
      ]
      const wrapper = mountWithActions()
      expect(wrapper.find('[aria-haspopup="dialog"]').exists()).toBe(false)
      await button(wrapper, 'Mark as read')!.trigger('click')
      expect(markAsRead).toHaveBeenCalledExactlyOnceWith(7)
      expect(api).not.toHaveBeenCalled()
      user.value.permissions = [Permission.ManageMetadataConfig]
      await wrapper.vm.$nextTick()
      expect(wrapper.findAll('[aria-haspopup="dialog"]')).toHaveLength(2)

      api.mockResolvedValueOnce(Response.json({ items: [], total: 0, page: 1, limit: 50 }))
      await wrapper.get('[aria-haspopup="dialog"]').trigger('click')
      await flushPromises()
      expect(document.querySelector('[role="dialog"]')).toBeTruthy()
      user.value.permissions = []
      await flushPromises()
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })

    it('preserves a server-provided destination', async () => {
      needsYou.value = [{ ...failure, actionUrl: '/jobs/activity' }]
      const wrapper = mountWithActions()
      await button(wrapper, 'View')!.trigger('click')
      expect(push).toHaveBeenCalledExactlyOnceWith('/jobs/activity')
      expect(wrapper.emitted('navigate')).toHaveLength(1)
      expect(api).not.toHaveBeenCalled()
    })
  })
})
