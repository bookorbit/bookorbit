import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import NotificationSheet from './NotificationSheet.vue'

const visibleUnreadCount = ref(0)

vi.mock('../composables/useNotifications', () => ({
  useNotifications: () => ({
    visibleUnreadCount,
    fetchNotifications: vi.fn<(reset?: boolean) => Promise<void>>().mockResolvedValue(undefined),
    fetchAttention: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  }),
}))

const stubs = {
  Button: { template: '<button type="button"><slot /></button>' },
  Sheet: { template: '<div><slot /></div>' },
  SheetTrigger: { template: '<div><slot /></div>' },
  SheetContent: { template: '<div><slot /></div>' },
  DialogPortal: { template: '<div><slot /></div>' },
  DialogContent: { template: '<div><slot /></div>' },
  Tooltip: { template: '<div><slot /></div>' },
  TooltipTrigger: { template: '<div><slot /></div>' },
  TooltipContent: { template: '<div data-testid="tooltip-content"><slot /></div>' },
  NotificationPanel: { template: '<div />' },
}

function mountTrigger() {
  return mount(NotificationSheet, { props: { iconRadiusClass: 'rounded-md' }, global: { stubs } })
}

describe('NotificationSheet trigger', () => {
  it('provides an accessible name and matching tooltip', () => {
    const wrapper = mountTrigger()

    expect(wrapper.get('button').attributes('aria-label')).toBe('Notifications')
    expect(wrapper.get('[data-testid="tooltip-content"]').text()).toBe('Notifications')
  })

  it('shows the unread count, capped', () => {
    visibleUnreadCount.value = 120

    expect(mountTrigger().get('button').text()).toBe('99+')
  })
})
