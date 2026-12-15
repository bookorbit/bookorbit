import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

import { NotificationType, type NotificationItem } from '@bookorbit/types'
import NotificationPanel from './NotificationPanel.vue'

const push = vi.fn<(to: unknown) => void>()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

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
    markAsRead: vi.fn<(id: number) => Promise<void>>().mockResolvedValue(undefined),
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

describe('NotificationPanel', () => {
  beforeEach(() => {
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
})
