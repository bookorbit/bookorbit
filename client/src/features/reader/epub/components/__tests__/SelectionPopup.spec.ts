import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { i18n } from '@/i18n'
import SelectionPopup from '../SelectionPopup.vue'

const globalStubs = {
  stubs: {
    teleport: true,
    Tooltip: { template: '<div><slot /></div>' },
    TooltipTrigger: { template: '<div><slot /></div>' },
    TooltipContent: { template: '<div><slot /></div>' },
  },
}

function accessibleName(button: DOMWrapper<Element>) {
  return (button.attributes('aria-label') ?? button.text()).trim()
}

function getButtonByName(wrapper: VueWrapper, name: string) {
  const matches = wrapper.findAll('button').filter((button) => accessibleName(button) === name)
  expect(matches, `button named "${name}"`).toHaveLength(1)
  return matches[0]!
}

function mountPopup(props: Partial<InstanceType<typeof SelectionPopup>['$props']> = {}) {
  return mount(SelectionPopup, {
    props: {
      visible: true,
      getAnchor: () => ({ x: 100, top: 200, bottom: 220 }),
      selectedText: 'Text',
      overlappingAnnotationId: null,
      isTtsAvailable: false,
      ...props,
    },
    global: globalStubs,
  })
}

function mockPopupLayout() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = Math.min(288, parseFloat(this.style.maxWidth))
    const contentHeight = this.textContent?.includes('Apply') ? 120 : 44
    return new DOMRect(0, 0, width, Math.min(contentHeight, parseFloat(this.style.maxHeight)))
  })
}

function getPopupStyle(wrapper: VueWrapper) {
  return getButtonByName(wrapper, 'Highlight').element.closest<HTMLElement>('.fixed')!.style
}

describe('SelectionPopup', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    { anchor: { x: 1, top: 1, bottom: 21 }, left: '8px', top: '31px' },
    { anchor: { x: 399, top: 227, bottom: 249 }, left: '104px', top: '173px' },
  ])('keeps a menu anchored near the corner at $left, $top', async ({ anchor, left, top }) => {
    vi.stubGlobal('innerWidth', 400)
    vi.stubGlobal('innerHeight', 250)
    mockPopupLayout()
    const wrapper = mountPopup({ getAnchor: () => anchor, overlappingAnnotationId: 7, isTtsAvailable: true })
    await nextTick()

    expect(getPopupStyle(wrapper)).toMatchObject({ left, top })
    wrapper.unmount()
  })

  it('moves below the selection when only the expanded picker needs more room above', async () => {
    vi.stubGlobal('innerWidth', 400)
    vi.stubGlobal('innerHeight', 250)
    mockPopupLayout()
    const wrapper = mountPopup({ getAnchor: () => ({ x: 200, top: 82, bottom: 112 }) })
    await nextTick()
    expect(getPopupStyle(wrapper).top).toBe('28px')

    await getButtonByName(wrapper, 'Highlight').trigger('click')

    expect(getPopupStyle(wrapper).top).toBe('122px')
    getButtonByName(wrapper, 'Apply')
    wrapper.unmount()
  })

  it('clamps the expanded picker inside the viewport when a selection fills both columns', async () => {
    vi.stubGlobal('innerWidth', 1440)
    vi.stubGlobal('innerHeight', 853)
    mockPopupLayout()
    const wrapper = mountPopup({ getAnchor: () => ({ x: 720, top: 40, bottom: 788 }) })
    await nextTick()
    expect(getPopupStyle(wrapper).top).toBe('798px')

    await getButtonByName(wrapper, 'Highlight').trigger('click')

    expect(getPopupStyle(wrapper).top).toBe('725px')
    await getButtonByName(wrapper, 'Apply').trigger('click')
    expect(wrapper.emitted('highlight')).toEqual([['#FACC15', 'highlight']])
    wrapper.unmount()
  })

  it('sizes and repositions the open picker when the visual viewport resizes or pans', async () => {
    const visualViewport = Object.assign(new EventTarget(), { width: 180, height: 80, offsetLeft: 60, offsetTop: 100 })
    vi.stubGlobal('visualViewport', visualViewport)
    mockPopupLayout()
    const wrapper = mountPopup({ getAnchor: () => ({ x: 60, top: 40, bottom: 90 }) })
    await getButtonByName(wrapper, 'Highlight').trigger('click')

    expect(getPopupStyle(wrapper)).toMatchObject({ left: '68px', top: '108px', maxWidth: '164px', maxHeight: '64px' })

    visualViewport.height = 300
    visualViewport.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(getPopupStyle(wrapper).maxHeight).toBe('284px')

    visualViewport.offsetLeft = 170
    visualViewport.offsetTop = 140
    visualViewport.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(getPopupStyle(wrapper)).toMatchObject({ left: '178px', top: '148px' })
    wrapper.unmount()
  })

  it('opens a fresh selection with its picker closed and preserves the selected color', async () => {
    const wrapper = mountPopup()
    await getButtonByName(wrapper, 'Highlight').trigger('click')
    await getButtonByName(wrapper, 'Highlight color: Red').trigger('click')
    expect(getButtonByName(wrapper, 'Highlight color: Red').attributes('aria-pressed')).toBe('true')

    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    expect(wrapper.text()).not.toContain('Apply')

    await getButtonByName(wrapper, 'Highlight').trigger('click')
    expect(getButtonByName(wrapper, 'Highlight color: Red').attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })

  it('gives every icon-only action a localized accessible name', () => {
    const wrapper = mountPopup({ overlappingAnnotationId: 7, isTtsAvailable: true })

    for (const name of ['Copy', 'Highlight', 'Search', 'Translate', 'Define', 'Add note', 'Delete annotation', 'Read from here']) {
      getButtonByName(wrapper, name)
    }
    for (const button of wrapper.findAll('button')) {
      expect(accessibleName(button)).not.toBe('')
    }
  })

  it('names the highlight style buttons and exposes the selected style', async () => {
    const wrapper = mountPopup()

    await getButtonByName(wrapper, 'Highlight').trigger('click')

    const highlight = getButtonByName(wrapper, 'Highlight style: Highlight')
    const underline = getButtonByName(wrapper, 'Highlight style: Underline')
    const strikethrough = getButtonByName(wrapper, 'Highlight style: Strikethrough')
    const squiggly = getButtonByName(wrapper, 'Highlight style: Squiggly underline')

    expect([highlight, underline, strikethrough, squiggly].map((button) => button.text())).toEqual(['H', 'U', 'S', '~'])
    expect(highlight.attributes('aria-pressed')).toBe('true')
    expect(underline.attributes('aria-pressed')).toBe('false')

    await underline.trigger('click')
    expect(getButtonByName(wrapper, 'Highlight style: Underline').attributes('aria-pressed')).toBe('true')
    expect(getButtonByName(wrapper, 'Highlight style: Highlight').attributes('aria-pressed')).toBe('false')

    for (const button of wrapper.findAll('button')) {
      expect(accessibleName(button)).not.toBe('')
    }
  })

  it('copies selected text to clipboard and emits copy after feedback delay', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    const wrapper = mountPopup({ selectedText: 'Important quote', isTtsAvailable: true })

    await wrapper.findAll('button')[0]!.trigger('click')
    await vi.runAllTicks()

    expect(writeText).toHaveBeenCalledWith('Important quote')
    // copy is not emitted yet — waiting for the 1500ms feedback window
    expect(wrapper.emitted('copy')).toBeUndefined()

    await vi.runAllTimersAsync()

    expect(wrapper.emitted('copy')?.length).toBe(1)
    vi.useRealTimers()
  })

  it('emits highlight from picker apply and from second highlight click', async () => {
    const wrapper = mountPopup({ isTtsAvailable: true })

    const highlightButton = wrapper.findAll('button')[1]!
    await highlightButton.trigger('click')

    expect(wrapper.text()).toContain('Apply')

    await getButtonByName(wrapper, 'Apply').trigger('click')
    expect(wrapper.emitted('highlight')?.[0]).toEqual(['#FACC15', 'highlight'])

    await highlightButton.trigger('click')
    await highlightButton.trigger('click')
    expect(wrapper.emitted('highlight')?.[1]).toEqual(['#FACC15', 'highlight'])
  })

  it('shows KOReader-equivalent highlight colors in the picker', async () => {
    const wrapper = mountPopup()

    const highlightButton = wrapper.findAll('button')[1]!
    await highlightButton.trigger('click')

    expect(wrapper.text()).toContain('Red')
    expect(wrapper.text()).toContain('Olive')
    expect(wrapper.text()).toContain('Cyan')
    expect(wrapper.text()).toContain('Purple')
    expect(wrapper.text()).toContain('Gray')
  })

  it('shows delete action only when overlapping annotation exists', async () => {
    const withDelete = mountPopup({ overlappingAnnotationId: 55 })

    const withoutDelete = mountPopup()

    expect(withDelete.findAll('button').length).toBeGreaterThan(withoutDelete.findAll('button').length)

    const deleteButtons = withDelete.findAll('button')
    const deleteButton = deleteButtons[deleteButtons.length - 1]
    await deleteButton?.trigger('click')

    expect(withDelete.emitted('deleteAnnotation')?.[0]).toEqual([55])
  })
})
