import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { Permission, channelLevel, channelPresetEvents } from '@bookorbit/types'

import { activateI18nLocale } from '@/i18n'
import { resetLibraries } from '@/features/library/composables/useLibraries'
import { SHARED_EVENT_SCOPE, personalEventScope, presetEvents, requestLevel, withNewBooks } from '../lib/channel-events'
import ChannelEventsPicker from './ChannelEventsPicker.vue'

const mocks = vi.hoisted(() => ({ api: vi.fn<() => Promise<Response>>() }))
vi.mock('@/lib/api', () => ({ api: mocks.api }))

function mountPicker(scope = SHARED_EVENT_SCOPE, events = presetEvents('requests_and_problems', scope)) {
  const wrapper = mount(ChannelEventsPicker, {
    attachTo: document.body,
    props: {
      modelValue: events,
      scope,
      'onUpdate:modelValue': (modelValue) => void wrapper.setProps({ modelValue }),
    },
  })
  return wrapper
}

const radios = (wrapper: ReturnType<typeof mountPicker>, group: number) => wrapper.findAll('[role="radiogroup"]')[group]!.findAll('[role="radio"]')
const requests = (wrapper: ReturnType<typeof mountPicker>) => wrapper.get('button[aria-label^="Book requests"]')
const groupNamed = (wrapper: VueWrapper, name: string) =>
  wrapper
    .findAll('[role="radiogroup"]')
    .find((group) => document.getElementById(group.attributes('aria-labelledby') ?? '')?.textContent?.includes(name))!
    .findAll('[role="radio"]')

describe('ChannelEventsPicker', () => {
  beforeEach(async () => {
    document.body.innerHTML = ''
    await activateI18nLocale('en')
    resetLibraries()
    mocks.api.mockResolvedValue(Response.json([]))
  })

  it('starts every group again from a preset', async () => {
    const wrapper = mountPicker()
    await radios(wrapper, 0)[2]!.trigger('click')

    expect(wrapper.props('modelValue')).toEqual(channelPresetEvents('everything', 'shared'))
    expect(radios(wrapper, 0)[2]!.attributes('aria-checked')).toBe('true')
  })

  it('leaves no preset chosen, and one place to tab to, after a change by hand', async () => {
    const wrapper = mountPicker()
    const scanning = groupNamed(wrapper, 'Library scanning')
    await scanning.at(-1)!.trigger('click')

    expect(channelLevel(wrapper.props('modelValue'), 'scanning')).toBe('all')
    expect(radios(wrapper, 0).map((radio) => radio.attributes('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(radios(wrapper, 0).map((radio) => radio.attributes('tabindex'))).toEqual(['0', '-1', '-1'])
  })

  it('has one tab stop in each group', () => {
    const wrapper = mountPicker()

    for (const group of wrapper.findAll('[role="radiogroup"]')) {
      expect(group.findAll('[role="radio"][tabindex="0"]')).toHaveLength(1)
    }
  })

  it('opens the single request events and counts the chosen ones', async () => {
    const wrapper = mountPicker()
    expect(requests(wrapper).text()).toBe('7 of 8 events')
    await requests(wrapper).trigger('click')
    const boxes = wrapper.findAll<HTMLInputElement>('input[type="checkbox"]')
    expect(boxes).toHaveLength(8)
    expect(boxes.map((box) => box.element.checked)).toEqual([true, true, true, true, true, true, true, false])

    await boxes[0]!.setValue(false)
    expect(requests(wrapper).text()).toBe('6 of 8 events')
    expect(requests(wrapper).attributes('aria-label')).toBe('Book requests: 6 of 8 events')
  })

  describe('new books', () => {
    const LIBRARIES = [
      { id: 3, name: 'Novels' },
      { id: 5, name: 'Comics' },
    ]
    const libraryButton = (wrapper: VueWrapper) => wrapper.find('[data-testid="channel-libraries"]')
    const boxes = () => [...document.body.querySelectorAll<HTMLLabelElement>('[data-slot="popover-content"] label:has(input[type="checkbox"])')]
    const ticked = () =>
      boxes()
        .filter((label) => label.querySelector('input')!.checked)
        .map((label) => label.textContent!.trim())
    const tick = async (name: string) => {
      boxes()
        .find((label) => label.textContent!.trim() === name)!
        .querySelector('input')!
        .click()
      await flushPromises()
    }

    async function openLibraries(newBooks: 'all' | number[] = 'all', libraries: object[] = LIBRARIES, scope = SHARED_EVENT_SCOPE) {
      mocks.api.mockResolvedValue(Response.json(libraries))
      const wrapper = mountPicker(scope, withNewBooks(presetEvents('requests_and_problems', scope), scope, newBooks))
      await flushPromises()
      await libraryButton(wrapper).trigger('click')
      await flushPromises()
      return wrapper
    }

    it('starts with all libraries, and takes single ones instead', async () => {
      const wrapper = await openLibraries()
      expect(libraryButton(wrapper).attributes('aria-label')).toBe('New books added: All libraries')
      expect(boxes().map((label) => label.textContent!.trim())).toEqual(['All libraries', 'Comics', 'Novels'])
      expect(ticked()).toEqual(['All libraries'])

      await tick('Novels')
      expect(wrapper.props('modelValue')).toMatchObject({ preset: 'custom', newBooks: [3] })
      expect(libraryButton(wrapper).text()).toBe('Novels')
      expect(ticked()).toEqual(['Novels'])

      await tick('Comics')
      expect(wrapper.props('modelValue').newBooks).toEqual([3, 5])
      expect(libraryButton(wrapper).text()).toBe('2 libraries')
    })

    it.each([
      [[3], 'Novels'],
      [[77, 78], '2 libraries that you cannot see'],
    ])('keeps the last library of %j checked, and is all of them only when somebody says so', async (chosen, last) => {
      const wrapper = await openLibraries(chosen)
      await tick(last)
      expect(wrapper.props('modelValue').newBooks).toEqual(chosen)
      expect(ticked()).toEqual([last])

      await tick('All libraries')
      expect(wrapper.props('modelValue')).toEqual(presetEvents('requests_and_problems', SHARED_EVENT_SCOPE))
      expect(ticked()).toEqual(['All libraries'])
      await tick('All libraries')
      expect(ticked()).toEqual(['All libraries'])
    })

    it('draws the ring of the button inside it, where it cannot cover the name above', async () => {
      const wrapper = await openLibraries()
      expect(libraryButton(wrapper).classes()).toContain('focus-visible:ring-inset')
    })

    it('starts with an empty search each time it is opened', async () => {
      const wrapper = await openLibraries(
        'all',
        Array.from({ length: 12 }, (_, index) => ({ id: index + 1, name: `Shelf ${index + 1}` })),
      )
      const search = () => document.body.querySelector<HTMLInputElement>('input[type="search"]')
      search()!.value = 'Shelf 12'
      search()!.dispatchEvent(new Event('input'))
      await flushPromises()
      expect(boxes()).toHaveLength(2)
      await libraryButton(wrapper).trigger('click')
      await vi.waitFor(() => expect(search()).toBeNull())
      await libraryButton(wrapper).trigger('click')
      await flushPromises()
      expect(search()!.value).toBe('')
      expect(boxes()).toHaveLength(13)
    })

    it('keeps libraries it cannot name until somebody leaves them out, which can be taken back', async () => {
      const wrapper = await openLibraries([3, 77, 78])
      expect(ticked()).toEqual(['Novels', '2 libraries that you cannot see'])

      await tick('Comics')
      expect(wrapper.props('modelValue').newBooks).toEqual([3, 77, 78, 5])
      await tick('2 libraries that you cannot see')
      expect(wrapper.props('modelValue').newBooks).toEqual([3, 5])
      await tick('2 libraries that you cannot see')
      expect(wrapper.props('modelValue').newBooks).toEqual([3, 5, 77, 78])
    })

    it('has a search once there are many libraries', async () => {
      await openLibraries()
      expect(document.body.querySelector('input[type="search"]')).toBeNull()

      document.body.innerHTML = ''
      resetLibraries()
      await openLibraries(
        'all',
        Array.from({ length: 12 }, (_, index) => ({ id: index + 1, name: `Shelf ${index + 1}` })),
      )
      expect(boxes().map((label) => label.textContent!.trim())).toEqual(['All libraries', ...Array.from({ length: 12 }, (_, i) => `Shelf ${i + 1}`)])
      const search = document.body.querySelector<HTMLInputElement>('input[type="search"]')!
      search.value = 'SHELF 12'
      search.dispatchEvent(new Event('input'))
      await flushPromises()
      expect(boxes().map((label) => label.textContent!.trim())).toEqual(['All libraries', 'Shelf 12'])

      search.value = 'nowhere'
      search.dispatchEvent(new Event('input'))
      await flushPromises()
      expect(document.body.querySelector('[data-slot="popover-content"] [role="status"]')!.textContent!.trim()).toBe('No library has this name.')
    })

    it('says so when the libraries cannot be loaded, and still knows how many were chosen', async () => {
      mocks.api.mockResolvedValue(new Response(null, { status: 500 }))
      const wrapper = mountPicker(
        SHARED_EVENT_SCOPE,
        withNewBooks(presetEvents('requests_and_problems', SHARED_EVENT_SCOPE), SHARED_EVENT_SCOPE, [3, 5]),
      )
      await flushPromises()
      expect(libraryButton(wrapper).text()).toBe('2 libraries')
      await libraryButton(wrapper).trigger('click')
      await flushPromises()
      expect(document.body.querySelector('[data-slot="popover-content"] [role="status"]')!.textContent!.trim()).toBe(
        'The libraries could not be loaded.',
      )
    })

    it('finds the chosen libraries again after "Off"', async () => {
      const wrapper = await openLibraries([3])
      const [off, all] = groupNamed(wrapper, 'New books added')
      await off!.trigger('click')
      expect(wrapper.props('modelValue').newBooks).toBe('off')
      expect(libraryButton(wrapper).exists()).toBe(false)

      await all!.trigger('click')
      expect(wrapper.props('modelValue').newBooks).toEqual([3])
      await all!.trigger('click')
      expect(wrapper.props('modelValue').newBooks).toEqual([3])

      await radios(wrapper, 0)[2]!.trigger('click')
      await off!.trigger('click')
      await all!.trigger('click')
      expect(wrapper.props('modelValue').newBooks).toBe('all')
    })

    describe('for somebody who sees two libraries', () => {
      const limited = { ...SHARED_EVENT_SCOPE, libraryIds: [3, 5] }
      const locked = () =>
        boxes()
          .filter((label) => label.querySelector('input')!.disabled)
          .map((label) => label.textContent!.trim())

      it('offers those two, and never all libraries', async () => {
        const wrapper = await openLibraries([3, 5], LIBRARIES, limited)
        expect(boxes().map((label) => label.textContent!.trim())).toEqual(['Comics', 'Novels'])
        expect(radios(wrapper, 0).map((radio) => radio.attributes('aria-checked'))).toEqual(['true', 'false', 'false'])

        await radios(wrapper, 0)[1]!.trigger('click')
        await groupNamed(wrapper, 'New books added')[1]!.trigger('click')
        expect(wrapper.props('modelValue').newBooks).toEqual([3, 5])
      })

      it('turns new books on with those two where they were off', async () => {
        const wrapper = mountPicker(limited, presetEvents('problems', limited))
        await groupNamed(wrapper, 'New books added')[1]!.trigger('click')

        expect(wrapper.props('modelValue')).toMatchObject({ preset: 'custom', newBooks: [3, 5] })
      })

      it('only leaves libraries out while one they cannot see is chosen', async () => {
        const wrapper = await openLibraries([3, 77], LIBRARIES, limited)
        const popover = () => document.body.querySelector('[data-slot="popover-content"]')!.textContent
        expect(locked()).toEqual(['Comics'])
        expect(popover()).toContain('While it is checked, no other library can be added.')

        await tick('Novels')
        expect(wrapper.props('modelValue').newBooks).toEqual([77])
        await tick('Novels')
        await tick('1 library that you cannot see')
        expect(wrapper.props('modelValue').newBooks).toEqual([3])
        expect(locked()).toEqual([])

        await tick('Comics')
        expect(wrapper.props('modelValue').newBooks).toEqual([3, 5])
        expect(locked()).toEqual(['1 library that you cannot see'])
      })

      it('leaves a superuser free to add one beside those they cannot name', async () => {
        await openLibraries([3, 77])
        expect(locked()).toEqual([])
      })
    })
  })

  describe('for a reader', () => {
    const reader = personalEventScope({
      isSuperuser: false,
      permissions: [Permission.BookRequestAccess, Permission.EmailSend],
      showBookRequests: true,
    })

    const ownRequests = (wrapper: VueWrapper) => groupNamed(wrapper, 'My book requests')

    it('asks once about their own requests, not about each event', async () => {
      const wrapper = mountPicker(reader)
      expect(wrapper.find('button[aria-expanded]').exists()).toBe(false)
      const own = ownRequests(wrapper)
      expect(own.map((radio) => radio.attributes('aria-checked'))).toEqual(['false', 'false', 'true'])

      await own[1]!.trigger('click')
      expect(requestLevel(wrapper.props('modelValue'), reader)).toBe('problems')
      await groupNamed(wrapper, 'New books added')[0]!.trigger('click')
      expect(wrapper.props('modelValue').preset).toBe('problems')
    })

    it('switches new books on and off, without a choice of libraries', async () => {
      const wrapper = mountPicker(reader)
      const levels = groupNamed(wrapper, 'New books added')
      expect(levels.map((radio) => radio.attributes('aria-label'))).toEqual(['Off', 'All'])
      expect(wrapper.find('[data-testid="channel-libraries"]').exists()).toBe(false)

      await levels[0]!.trigger('click')
      expect(wrapper.props('modelValue').newBooks).toBe('off')
    })

    it('names the first preset after what it sends', () => {
      expect(radios(mountPicker(reader), 0)[0]!.text()).toContain('My requests and problems')
      expect(radios(mountPicker(), 0)[0]!.text()).toContain('Requests and problems')
    })

    it('keeps a place to tab to when single events were picked that no level stands for', () => {
      const modelValue = { ...presetEvents('problems', reader), preset: 'custom' as const, requestEvents: ['book_request_approved' as const] }
      const wrapper = mount(ChannelEventsPicker, { attachTo: document.body, props: { scope: reader, modelValue } })
      const own = ownRequests(wrapper)

      expect(own.map((radio) => radio.attributes('aria-checked'))).toEqual(['false', 'false', 'false'])
      expect(own.map((radio) => radio.attributes('tabindex'))).toEqual(['0', '-1', '-1'])
    })
  })
})
