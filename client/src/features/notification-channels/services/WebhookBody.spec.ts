import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { CHANNEL_BODY_EXAMPLE, type SharedChannel } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { SHARED_FORM, webhookChannel } from '../testing/channel-fixtures'
import { button, press } from '../testing/page'
import WebhookBody from './WebhookBody.vue'
import { webhookService } from './webhook'

function mountBody(saved: SharedChannel | null = null, props = {}) {
  const wrapper = mount(WebhookBody, {
    attachTo: document.body,
    props: {
      draft: webhookService.draft(saved, SHARED_FORM),
      problems: {},
      kind: 'shared',
      locale: 'en',
      hideDetails: false,
      linkBase: 'https://books.home.test',
      'onUpdate:draft': (draft) => void wrapper.setProps({ draft }),
      ...props,
    },
  })
  return wrapper
}

const withText = (bodyTemplate: string) => webhookChannel({ webhook: { ...webhookChannel().webhook!, bodyTemplate } })
const editor = () => document.body.querySelector<HTMLTextAreaElement>('#channel-webhook-body')!
const notice = () => document.body.querySelector('[data-testid="channel-body-notice"]')!.textContent!.trim()
const sampleBox = () => document.body.querySelector('[data-testid="channel-body-sample"]')!
const sample = () => JSON.parse(sampleBox().textContent!)
const isSampleShown = () => sampleBox().closest('.invisible') === null
const radio = (name: string) => button(name, document.body.querySelector('[role="radiogroup"]')!)
const asked = () => document.body.querySelector('[role="dialog"]') !== null

describe('WebhookBody', () => {
  beforeEach(async () => {
    document.body.innerHTML = ''
    await activateI18nLocale('en')
  })

  it('leaves the link of the sample empty when the server does not know its address', async () => {
    const template = '{ "link": "{{url}}" }'
    mountBody(withText(template))
    expect(sample().link).toMatch(/^https:\/\/books\.home\.test\//)

    document.body.innerHTML = ''
    mountBody(withText(template), { linkBase: null })
    expect(sample()).toEqual({ link: '' })
  })

  it('shows the standard body first, and starts a text of its own with an example that fits', async () => {
    const wrapper = mountBody()
    expect(sample()).toMatchObject({ type: 'book_request.submitted' })
    expect(editor()).toBeNull()

    await press('My own')
    expect(wrapper.props('draft').body).toEqual({ own: true, text: CHANNEL_BODY_EXAMPLE })
    expect(notice()).toBe('Valid JSON. The sample message fits.')
    expect(sample()).toEqual({
      text: 'Maya asked for a book\nThe Moonstone, Wilkie Collins\nE-book · waiting for approval',
      link: 'https://books.home.test/requests/214?tab=all',
    })
    expect(isSampleShown()).toBe(true)
  })

  it('warns at the box that the text is no place for a password', async () => {
    mountBody(withText('{}'))
    const described = editor()
      .getAttribute('aria-describedby')!
      .split(' ')
      .map((id) => document.getElementById(id)!.textContent!.trim())
    expect(described).toContain('Do not put a password or key into this text, because it is not stored as a secret. Use a header for that.')
  })

  it('hides the details of the book in the sample as in the message', async () => {
    mountBody(withText('{"a": "{{title}}", "b": "{{message}}", "c": "{{book.title}}{{book.author}}{{user.name}}", "d": "{{request.id}}"}'), {
      hideDetails: true,
    })

    expect(sample()).toMatchObject({ b: 'Open BookOrbit to see which one.', c: '', d: '214' })
    expect(JSON.stringify(sample())).not.toMatch(/Moonstone|Collins|Maya/)
  })

  it.each([
    ['{"text": "{{titel}}"}', 'Line 1, column 11: there is no {{titel}} to put in.'],
    ['{\n  "text": {{title}}\n}', 'Line 2, column 11: {{title}} has to stand inside quotation marks.'],
    ['{\n  "text": "a"\n  "b": 1\n}', 'Line 3, column 3: from here on, this is not valid JSON.'],
    ['  ', 'Write what the address receives, or go back to the standard text.'],
    [`"${'a'.repeat(8200)}"`, 'Use at most 8,192 characters.'],
  ])('says what is wrong and where, at the box itself', async (text, words) => {
    mountBody(withText('{}'))
    editor().value = text
    editor().dispatchEvent(new Event('input'))
    await flushPromises()

    expect(notice()).toBe(words)
    expect(editor().getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(editor().getAttribute('aria-describedby')!.split(' ')[0]!)!.textContent!.trim()).toBe(words)
    // Nothing is sent like this.
    expect(isSampleShown()).toBe(false)
  })

  it('shows what only the server does not take', () => {
    mountBody(withText('{}'), { problems: { bodyTemplate: 'notificationChannels.form.problems.bodyInvalid' } })
    expect(isSampleShown()).toBe(false)

    expect(notice()).toBe('Your own text for the message is not valid yet.')
    expect(editor().getAttribute('aria-invalid')).toBe('true')
  })

  it('puts a variable where it fits when nobody was in the box, and at the cursor after that', async () => {
    const wrapper = mountBody(withText('{"text": "New: "}'))
    await press('Put in book.title')
    expect(wrapper.props('draft').body.text).toBe('{"text": "New: {{book.title}}"}')
    expect(notice()).toBe('Valid JSON. The sample message fits.')
    expect(document.activeElement).toBe(editor())

    editor().setSelectionRange('{"text": "'.length, '{"text": "New'.length)
    await press('Put in title')
    expect(wrapper.props('draft').body.text).toBe('{"text": "{{title}}: {{book.title}}"}')
    expect(editor().selectionStart).toBe('{"text": "{{title}}'.length)
  })

  it('has the browser type a variable, so that undo takes it back', async () => {
    const typed = vi.fn<(command: string, ui: boolean, text: string) => boolean>((_command, _ui, text) => {
      const box = document.activeElement as HTMLTextAreaElement
      box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end')
      box.dispatchEvent(new InputEvent('input', { bubbles: true }))
      return true
    })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: typed })
    try {
      const wrapper = mountBody(withText('{"text": "New: "}'))
      await press('Put in book.title')
      expect(typed).toHaveBeenCalledExactlyOnceWith('insertText', false, '{{book.title}}')
      expect(wrapper.props('draft').body.text).toBe('{"text": "New: {{book.title}}"}')
      expect(wrapper.emitted('update:draft')).toHaveLength(1)

      typed.mockReturnValueOnce(false)
      editor().setSelectionRange('{"text": "'.length, '{"text": "New'.length)
      await press('Put in title')
      expect(wrapper.props('draft').body.text).toBe('{"text": "{{title}}: {{book.title}}"}')
    } finally {
      Reflect.deleteProperty(document, 'execCommand')
    }
  })

  it('asks before it leaves a text that was written, and brings it back', async () => {
    const wrapper = mountBody(withText('{"text": "{{title}}"}'))
    await press('Standard')
    expect(asked()).toBe(true)
    expect(wrapper.props('draft').body.own).toBe(true)
    await press('Cancel')
    expect(wrapper.props('draft').body.own).toBe(true)

    await press('Standard')
    await press('Use the standard text')
    expect(wrapper.props('draft').body.own).toBe(false)
    expect(sample()).toHaveProperty('data')

    await press('My own')
    expect(wrapper.props('draft').body).toEqual({ own: true, text: '{"text": "{{title}}"}' })
  })

  it('has the focus on the text that stays chosen when the question is closed, and after it on the standard one', async () => {
    mountBody(withText('{"text": "{{title}}"}'))
    const askWithKeys = async () => {
      radio('My own').focus()
      radio('My own').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      await flushPromises()
      expect(asked()).toBe(true)
    }
    await askWithKeys()
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => expect(document.activeElement).toBe(radio('My own')))
    expect(asked()).toBe(false)

    await askWithKeys()
    await press('Use the standard text')
    await vi.waitFor(() => expect(document.activeElement).toBe(radio('Standard')))
    expect(asked()).toBe(false)
  })

  it('leaves the example without a question, and as if nothing had been touched', async () => {
    const wrapper = mountBody()
    const before = JSON.stringify(wrapper.props('draft'))
    await press('My own')
    button('Standard').click()
    await flushPromises()

    expect(asked()).toBe(false)
    expect(JSON.stringify(wrapper.props('draft'))).toBe(before)
  })
})
