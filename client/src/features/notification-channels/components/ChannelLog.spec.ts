import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import { activateI18nLocale } from '@/i18n'
import { channelDelivery, emailChannel, sharedChannel } from '../testing/channel-fixtures'
import { messages } from '../testing/channels-api'
import ChannelLog from './ChannelLog.vue'

function mountLog(props: Partial<InstanceType<typeof ChannelLog>['$props']> = {}) {
  return mount(ChannelLog, {
    attachTo: document.body,
    props: {
      deliveries: [],
      channels: [sharedChannel()],
      filter: 'all',
      counts: { all: 0, problems: 0, waiting: 0 },
      total: 0,
      onlyChannelId: null,
      hasMore: false,
      loading: false,
      loadingMore: false,
      error: null,
      moreError: null,
      resendingIds: new Set<string>(),
      ...props,
    },
  })
}

describe('ChannelLog', () => {
  beforeEach(async () => {
    document.body.innerHTML = ''
    await activateI18nLocale('en')
  })

  it('explains itself before anything was sent, and keeps the filters when only they are empty', () => {
    expect(mountLog().find('[role="group"]').exists()).toBe(false)
    expect(mountLog({ filter: 'problems' }).find('[role="group"]').exists()).toBe(true)
    expect(mountLog({ onlyChannelId: 1 }).find('[role="group"]').exists()).toBe(true)
  })

  it('offers to send again what did not arrive, and nothing of the kind for the rest', async () => {
    const failed = channelDelivery({ id: 'f', status: 'failed', responseStatus: 403, errorCode: 'forbidden' })
    const wrapper = mountLog({ deliveries: [failed, channelDelivery({ id: 'd' })], total: 2 })
    const resend = '[aria-label="Resend: Maya asked for Kidnapped"]'
    expect(wrapper.get('[data-testid="channel-delivery-d"]').find(resend).exists()).toBe(false)

    await wrapper.get('[data-testid="channel-delivery-f"]').get(resend).trigger('click')
    expect(wrapper.emitted('resend')).toEqual([[failed]])
  })

  it('says only that there were new books where they are in a library whoever looks cannot see, and offers nothing', async () => {
    const wrapper = mountLog({
      deliveries: [channelDelivery({ id: 'n', event: 'books_added', facts: [], outOfSight: true, status: 'failed', errorCode: 'forbidden' })],
      total: 1,
    })

    expect(wrapper.text()).toContain('New books in a library that you cannot see')
    expect(wrapper.find('[aria-label^="Resend:"]').exists()).toBe(false)
    await wrapper.get('[data-row-menu]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    const items = [...document.body.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent!.trim())
    expect(items).toEqual(['Edit the channel'])
  })

  it('tells a joined message from a single one, and gives the answer', () => {
    const text = mountLog({ deliveries: [channelDelivery({ event: 'scan_failed' as never, facts: [], count: 3 })], total: 1 }).text()

    expect(text).toContain('3 in one')
    expect(text).toContain('200 OK')
  })

  it('tells the mails to several addresses apart, and shows the number of the mail server as it is', () => {
    const mail = { channelId: 3, status: 'failed', responseStatus: 550, errorCode: 'recipient_refused' } as const
    const wrapper = mountLog({
      channels: [emailChannel()],
      deliveries: ['sam@example.com', 'maya@example.com'].map((recipient, id) => channelDelivery({ ...mail, id: `m${id}`, recipient })),
      total: 2,
    })
    const [first, second] = [0, 1].map((id) => wrapper.get(`[data-testid="channel-delivery-m${id}"]`))

    expect(first!.text()).toContain('sam@example.com')
    expect(second!.text()).toContain('maya@example.com')
    expect(first!.find('[title="Household mail · sam@example.com"]').exists()).toBe(true)
    expect(first!.text()).toMatch(/550(?! )/)
    expect(first!.get('[title="The mail server does not take mail for this address."]').text()).toBe('550')
  })

  it('names the only channel it shows, and leads back to all of them', async () => {
    const wrapper = mountLog({ onlyChannelId: 1 })
    const chip = wrapper.findAll('button').find((button) => button.text().includes('Home ntfy'))!
    await chip.trigger('click')

    expect(wrapper.emitted('showAll')).toHaveLength(1)
  })

  it('still lists a message whose channel is not known', () => {
    const wrapper = mountLog({ deliveries: [channelDelivery({ channelId: 9 })], total: 1 })

    expect(wrapper.text()).toContain('Maya asked for Kidnapped')
  })

  it('says that it loads, and never that there is nothing while it does', () => {
    const text = mountLog({ filter: 'problems', loading: true }).text()

    expect(text).toContain('Loading...')
    expect(text).not.toContain('Nothing here.')
    expect(mountLog({ loading: true }).find('[role="group"]').exists()).toBe(true)
  })

  it('says why there is no list, and offers to try again', async () => {
    const wrapper = mountLog({ error: 'The delivery log could not be loaded.' })
    expect(wrapper.get('[role="alert"]').text()).toContain('The delivery log could not be loaded.')
    expect(wrapper.find('.settings-card').exists()).toBe(false)

    await wrapper.get('[role="alert"] button').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('keeps the list when only the next page failed, and offers it again', async () => {
    const wrapper = mountLog({ deliveries: messages(1, 20), total: 30, hasMore: true, moreError: 'The delivery log could not be loaded.' })
    expect(wrapper.findAll('li')).toHaveLength(20)
    expect(wrapper.get('[role="alert"]').text()).toBe('The delivery log could not be loaded.')

    await wrapper.findAll('button').at(-1)!.trigger('click')
    expect(wrapper.emitted('loadMore')).toHaveLength(1)
  })

  it('asks for the next page once', async () => {
    const wrapper = mountLog({ deliveries: messages(1, 20), total: 30, hasMore: true, loadingMore: true })
    await wrapper.findAll('button').at(-1)!.trigger('click')

    expect(wrapper.emitted('loadMore')).toBeUndefined()
  })

  it('keeps the focus near a button that went away', async () => {
    const wrapper = mountLog({ deliveries: messages(1, 20, { status: 'failed' }), total: 21, hasMore: true })
    wrapper.findAll('button').at(-1)!.element.focus()
    await wrapper.setProps({ deliveries: messages(1, 21, { status: 'failed' }), hasMore: false })
    await flushPromises()
    expect(document.activeElement?.textContent).toBe('Showing 21 of 21')

    const resend = '[data-testid="channel-delivery-m2"] [aria-label="Resend: Maya asked for Kidnapped"]'
    wrapper.get<HTMLElement>(resend).element.focus()
    await wrapper.setProps({ deliveries: messages(1, 21) })
    await flushPromises()
    expect(document.activeElement?.closest('li')?.dataset.testid).toBe('channel-delivery-m2')

    await wrapper.setProps({ deliveries: messages(3, 19) })
    await flushPromises()
    expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true')
  })
})
