import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IndexerAccountStatus } from '@bookorbit/types'

const api = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>()
vi.mock('@/lib/api', () => ({ api: (...args: [string, RequestInit?]) => api(...args) }))

import IndexerAccountSection from './IndexerAccountSection.vue'

const NOW = new Date('2026-12-01T12:00:00Z')

function account(overrides: Partial<IndexerAccountStatus> = {}): IndexerAccountStatus {
  return {
    className: 'Power User',
    vipUntil: null,
    ratio: 3.14159,
    bonusPoints: 52_340,
    freeleechTokens: 4,
    unsatisfied: { count: 12, limit: 50 },
    checkedAt: '2026-12-01T11:58:00Z',
    ...overrides,
  }
}

function respond(body: unknown) {
  return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response)
}

function refuse(body: unknown) {
  return Promise.resolve({ ok: false, status: 502, json: () => Promise.resolve(body) } as Response)
}

async function render(indexerId = 61) {
  const wrapper = mount(IndexerAccountSection, { props: { indexerId } })
  await flushPromises()
  return wrapper
}

function refreshButton(wrapper: Awaited<ReturnType<typeof render>>) {
  return wrapper.findAll('button').find((button) => button.text().includes('Read the account again'))!
}

describe('IndexerAccountSection', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    api.mockReset()
  })

  afterEach(() => vi.useRealTimers())

  it('reads the account of the indexer it is given and states what the source said', async () => {
    api.mockImplementation(() => respond(account()))
    const wrapper = await render()

    expect(api).toHaveBeenCalledWith('/api/v1/admin/request-indexers/61/account')
    expect(wrapper.text()).toContain('Power User')
    expect(wrapper.get('[data-unsatisfied]').text()).toContain('12 of 50')
    expect(wrapper.get('[role="meter"]').attributes('aria-valuenow')).toBe('12')
    expect(wrapper.get('[role="meter"]').attributes('aria-valuemax')).toBe('50')
    const facts = wrapper.findAll('dl > div').map((fact) => [fact.get('dt').text(), fact.get('dd').text()])
    expect(facts).toEqual([
      ['Freeleech wedges', '4'],
      ['Bonus points', '52,340'],
      ['Ratio', '3.14'],
    ])
    expect(wrapper.text()).toContain('Read 2 minutes ago')
    expect(wrapper.text()).not.toContain('limit')
  })

  /** The source stops taking downloads at the limit, which is the one thing here worth a warning. */
  it('warns close to the limit, and says the source refuses downloads at it', async () => {
    api.mockImplementation(() => respond(account({ unsatisfied: { count: 40, limit: 50 } })))
    const near = await render()
    expect(near.text()).toContain('Close to the limit.')

    api.mockImplementation(() => respond(account({ unsatisfied: { count: 50, limit: 50 } })))
    const at = await render()
    expect(at.text()).toContain('At the limit. The source refuses new downloads')
    expect(at.text()).not.toContain('Close to the limit.')
  })

  it('states a count with no meter where the source gave no limit', async () => {
    api.mockImplementation(() => respond(account({ unsatisfied: { count: 7, limit: null } })))
    const wrapper = await render()

    expect(wrapper.get('[data-unsatisfied]').text()).toContain('7')
    expect(wrapper.get('[data-unsatisfied]').text()).not.toContain(' of ')
    expect(wrapper.find('[role="meter"]').exists()).toBe(false)
  })

  it('leaves out every figure the source did not state', async () => {
    api.mockImplementation(() => respond(account({ className: null, ratio: null, bonusPoints: null, freeleechTokens: null, unsatisfied: null })))
    const wrapper = await render()

    expect(wrapper.find('[data-unsatisfied]').exists()).toBe(false)
    expect(wrapper.find('dl').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Class')
  })

  it('names a VIP membership while it lasts, and not once it has lapsed', async () => {
    api.mockImplementation(() => respond(account({ vipUntil: '2027-03-01T12:00:00Z' })))
    expect((await render()).text()).toContain('VIP until Mar 1, 2027')

    api.mockImplementation(() => respond(account({ vipUntil: '2026-01-01T00:00:00Z' })))
    expect((await render()).text()).not.toContain('VIP until')
  })

  it("says why the source would not describe the account, in the source's words where it gave some", async () => {
    api.mockImplementation(() => refuse({ message: 'MyAnonaMouse: you are not signed in' }))
    const worded = await render()
    expect(worded.text()).toContain('The source did not describe the account: MyAnonaMouse: you are not signed in')

    api.mockImplementation(() => refuse({}))
    const silent = await render()
    expect(silent.text()).toContain('The source did not describe the account.')
    expect(silent.text()).not.toContain('account: ')
  })

  it('reads the account again on request, recovering from a failure', async () => {
    api.mockImplementationOnce(() => refuse({ message: 'throttled' }))
    const wrapper = await render()
    expect(wrapper.text()).toContain('throttled')

    api.mockImplementation(() => respond(account()))
    await refreshButton(wrapper).trigger('click')
    await flushPromises()

    expect(api).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('throttled')
    expect(wrapper.text()).toContain('12 of 50')
  })

  /** An editor switched to another indexer must not show the first one's account when its read lands late. */
  it("never shows the last indexer's account once it has moved to another", async () => {
    let answerFirst: (response: Response) => void = () => {}
    api.mockImplementationOnce(() => new Promise<Response>((resolve) => (answerFirst = resolve)))
    api.mockImplementationOnce(() => respond(account({ className: 'VIP' })))
    const wrapper = mount(IndexerAccountSection, { props: { indexerId: 61 } })

    await wrapper.setProps({ indexerId: 62 })
    await flushPromises()
    answerFirst({ ok: true, json: () => Promise.resolve(account({ className: 'Mouse' })) } as Response)
    await flushPromises()

    expect(api).toHaveBeenLastCalledWith('/api/v1/admin/request-indexers/62/account')
    expect(wrapper.text()).toContain('VIP')
    expect(wrapper.text()).not.toContain('Mouse')
  })
})
