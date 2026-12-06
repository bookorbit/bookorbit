import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'

const { apiMock, toastSuccess, toastError } = vi.hoisted(() => ({
  apiMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  toastSuccess: vi.fn<(message: string) => void>(),
  toastError: vi.fn<(message: string) => void>(),
}))

vi.mock('@/lib/api', () => ({ api: apiMock }))
vi.mock('vue-sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

import AchievementResetSetting from '../components/AchievementResetSetting.vue'

const ConfirmDialogStub = defineComponent({
  props: { open: Boolean, confirmDisabled: Boolean, busy: Boolean },
  emits: ['confirm', 'cancel'],
  setup(props, { emit, slots }) {
    return () =>
      props.open
        ? h('div', { 'data-testid': 'confirm-dialog' }, [
            slots.default?.(),
            h('button', { 'data-testid': 'confirm-ok', disabled: props.confirmDisabled, onClick: () => emit('confirm') }),
            h('button', { 'data-testid': 'confirm-cancel', onClick: () => emit('cancel') }),
          ])
        : null
  },
})

function catalogue(countingFrom: string) {
  return { ok: true, json: () => Promise.resolve({ categories: [], totalEarned: 3, totalAvailable: 49, countingFrom }) } as Response
}

function mountSetting(disabled = false) {
  return mount(AchievementResetSetting, {
    props: { timeZone: 'America/New_York', disabled },
    global: { stubs: { ConfirmDialog: ConfirmDialogStub } },
  })
}

function resetBodies(): unknown[] {
  return apiMock.mock.calls
    .filter(([url, init]) => url === '/api/v1/achievements/reset' && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)))
}

describe('AchievementResetSetting', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // 22:00 on 30 November in New York, already 1 December in UTC.
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'))
    apiMock.mockReset()
    toastSuccess.mockReset()
    toastError.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('leaves the default start day to the server and reports the day it chose', async () => {
    apiMock.mockResolvedValue(catalogue('2026-12-01'))
    const wrapper = mountSetting()

    await wrapper.get('button').trigger('click')
    expect(wrapper.get<HTMLInputElement>('input[value="tomorrow"]').element.checked).toBe(true)
    await wrapper.get('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(resetBodies()).toEqual([{}])
    expect(toastSuccess).toHaveBeenCalledWith('Achievements reset. Counting from Dec 1, 2026.')
    expect(wrapper.find('[data-testid="confirm-dialog"]').exists()).toBe(false)
  })

  it('sends a chosen day, capped at today in the account timezone', async () => {
    apiMock.mockResolvedValue(catalogue('2026-11-02'))
    const wrapper = mountSetting()

    await wrapper.get('button').trigger('click')
    await wrapper.get('input[value="date"]').setValue(true)
    const dateInput = wrapper.get<HTMLInputElement>('#achievement-reset-date')
    expect(dateInput.attributes('max')).toBe('2026-11-30')
    expect(dateInput.element.value).toBe('2026-11-30')

    await dateInput.setValue('2026-12-01')
    expect(wrapper.get('[data-testid="confirm-ok"]').attributes('disabled')).toBeDefined()

    await dateInput.setValue('2026-11-02')
    expect(wrapper.get('[data-testid="confirm-ok"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(resetBodies()).toEqual([{ countFrom: '2026-11-02' }])
  })

  it('starts each opening from tomorrow again', async () => {
    const wrapper = mountSetting()

    await wrapper.get('button').trigger('click')
    await wrapper.get('input[value="date"]').setValue(true)
    await wrapper.get('[data-testid="confirm-cancel"]').trigger('click')
    await wrapper.get('button').trigger('click')

    expect(wrapper.get<HTMLInputElement>('input[value="tomorrow"]').element.checked).toBe(true)
    expect(wrapper.find('#achievement-reset-date').exists()).toBe(false)
    expect(apiMock).not.toHaveBeenCalled()
  })

  it('keeps the dialog open and says so when the reset fails', async () => {
    apiMock.mockResolvedValue({ ok: false, json: () => Promise.resolve({}) } as Response)
    const wrapper = mountSetting()

    await wrapper.get('button').trigger('click')
    await wrapper.get('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledWith('Failed to reset achievements')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="confirm-dialog"]').exists()).toBe(true)
  })

  it('cannot be opened from an account that may not change its settings', async () => {
    const wrapper = mountSetting(true)

    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
    await wrapper.get('button').trigger('click')
    expect(wrapper.find('[data-testid="confirm-dialog"]').exists()).toBe(false)
  })
})
