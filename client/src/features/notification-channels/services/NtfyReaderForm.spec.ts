import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { NTFY_TOPIC_PATTERN, type ChannelOfferedToReaders } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { HOME_NTFY, personalChannel } from '../testing/channel-fixtures'
import type { ChannelFormContext } from './channel-service'
import { ntfySharing, suggestTopic } from './ntfy-sharing'
import NtfyReaderForm from './NtfyReaderForm.vue'

const PROBLEMS = 'notificationChannels.form.problems'
const contextOf = (shared: ChannelOfferedToReaders | null): ChannelFormContext => ({ kind: 'personal', channelId: null, shared, username: 'maya' })

function mountForm(shared: ChannelOfferedToReaders | null = HOME_NTFY) {
  const saved = personalChannel()
  const wrapper = mount(NtfyReaderForm, {
    props: {
      draft: ntfySharing.reader.draft(saved, contextOf(shared)),
      saved,
      problems: {},
      context: contextOf(shared),
      'onUpdate:draft': (draft) => void wrapper.setProps({ draft }),
    },
  })
  return wrapper
}

describe('the topic of a reader', () => {
  it('is suggested with the name of the reader, and hard to guess', () => {
    const topics = Array.from({ length: 50 }, () => suggestTopic('maya'))

    expect(new Set(topics).size).toBe(50)
    for (const topic of topics) expect(topic).toMatch(/^maya-[2-9a-hjkmnp-z]{8}$/)
  })

  it.each([
    ['José María', /^jose-maria-\w{8}$/],
    ['читатель', /^books-\w{8}$/],
    ['a.very.long.name.that.goes.on.and.on', /^a-very-long-name-tha-\w{8}$/],
    ['..', /^books-\w{8}$/],
  ])('fits an address for the name "%s"', (username, expected) => {
    expect(suggestTopic(username)).toMatch(expected)
    expect(suggestTopic(username)).toMatch(NTFY_TOPIC_PATTERN)
  })

  it('stays the saved one', () => {
    expect(ntfySharing.reader.draft(personalChannel(), contextOf(HOME_NTFY))).toEqual({ topic: 'maya-7f3kq9xd' })
  })

  it('has to be one', () => {
    expect(ntfySharing.reader.check({ topic: ' ' }, null)).toEqual({ topic: `${PROBLEMS}.topicMissing` })
    expect(ntfySharing.reader.check({ topic: 'my books' }, null)).toEqual({ topic: `${PROBLEMS}.topicInvalid` })
    expect(ntfySharing.reader.check({ topic: 'books' }, null)).toEqual({})
  })
})

describe('what an admin says to readers', () => {
  it('is an address a phone can open', () => {
    const field = 'readerConfig.server'
    expect(ntfySharing.checkConfig({})).toEqual({ [field]: `${PROBLEMS}.readerServerMissing` })
    expect(ntfySharing.checkConfig({ server: 'ntfy.home.test' })).toEqual({ [field]: `${PROBLEMS}.addressInvalid` })
    expect(ntfySharing.checkConfig({ server: 'https://ntfy.home.test' })).toEqual({})
  })
})

describe('NtfyReaderForm', () => {
  beforeEach(() => activateI18nLocale('en'))

  it('shows what to enter on the phone, and follows the topic', async () => {
    const wrapper = mountForm()
    expect(wrapper.get('[data-testid="ntfy-app-server"]').text()).toBe('https://ntfy.phone.test')

    await wrapper.get('input').setValue('maya-books')
    expect(wrapper.get('[data-testid="ntfy-app-topic"]').text()).toBe('maya-books')
  })

  it('suggests another topic', async () => {
    const wrapper = mountForm()
    await wrapper.get('button[aria-label="Suggest another topic"]').trigger('click')

    expect(wrapper.props('draft').topic).toMatch(/^maya-\w{8}$/)
    expect(wrapper.props('draft').topic).not.toBe('maya-7f3kq9xd')
  })

  it('changes nothing once the shared channel is gone', () => {
    const wrapper = mountForm(null)

    expect(wrapper.get('input').attributes('readonly')).toBeDefined()
    expect(wrapper.find('button').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('In the ntfy app')
  })
})
