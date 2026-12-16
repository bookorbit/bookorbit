import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import RequesterAssignmentSheet from '../RequesterAssignmentSheet.vue'

const api = vi.hoisted(() => vi.fn<(input: string, init?: RequestInit) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>())
vi.mock('@/lib/api', () => ({ api }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() } }))

function mountSheet(bookIds = [1, 2]) {
  return mount(RequesterAssignmentSheet, {
    props: { open: true, bookIds },
    global: {
      stubs: {
        Sheet: { template: '<div><slot /></div>' },
        SheetContent: { template: '<div><slot /></div>' },
        SheetHeader: { template: '<div><slot /></div>' },
        SheetTitle: { template: '<h2><slot /></h2>' },
      },
    },
  })
}

describe('RequesterAssignmentSheet', () => {
  beforeEach(() => {
    api.mockReset()
    api.mockResolvedValueOnce({ ok: true, json: async () => [{ userId: 7, name: 'Alex', username: 'alex' }] })
  })

  it('assigns the selected user to the selected books', async () => {
    api.mockResolvedValueOnce({ ok: true, json: async () => ({ added: 2 }) })
    const wrapper = mountSheet()
    await flushPromises()
    await wrapper.get('input[type="radio"]').setValue()
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(api).toHaveBeenLastCalledWith(
      '/api/v1/requester-filter/assign',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ bookIds: [1, 2], userId: 7 }),
      }),
    )
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('disables assignment for selections over the server limit', async () => {
    const wrapper = mountSheet(Array.from({ length: 1001 }, (_, index) => index + 1))
    await flushPromises()
    await wrapper.get('input[type="radio"]').setValue()
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  })
})
