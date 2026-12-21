import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { computed, defineComponent, h, inject, nextTick, provide, reactive, ref } from 'vue'

const links = vi.hoisted(() => [] as { id: string; target: { kind: string; uri?: string } }[])

const layerStub = (name: string) => defineComponent({ name, setup: () => () => h('div', { 'data-testid': name }) })

const visible = ref([0])
const status = reactive(new Map<number, string>())
const capture = vi.hoisted(() => vi.fn<() => boolean>(() => true))
vi.mock('../lib/pdf-page-snapshot', () => ({ capturePdfPages: capture }))

const Surface = defineComponent({
  props: { index: { type: Number, required: true } },
  setup(props, { slots }) {
    provide('page', props.index)
    return () => slots.default?.()
  },
})

vi.mock('@embedpdf/vue/stage', () => ({
  Stage: defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () =>
        h('div', { ...attrs, 'data-testid': 'stage' }, [
          ...visible.value.map((index) => h(Surface, { key: index, index }, { default: slots.page })),
          h('div', { 'data-testid': 'overlay' }, slots.overlay?.()),
        ])
    },
  }),
  Scrollbar: layerStub('Scrollbar'),
}))
vi.mock('@embedpdf/vue/render', () => ({
  RenderLayer: layerStub('RenderLayer'),
  usePictureState: () => {
    const index = inject<number>('page')!
    return computed(() => ({ status: status.get(index) ?? 'loading', slow: false }))
  },
}))
vi.mock('@embedpdf/vue/runtime', () => ({
  usePage: () => ref({ pageIndex: inject<number>('page'), transform: { rotation: 0 } }),
}))
vi.mock('@embedpdf/vue/search', () => ({ SearchLayer: layerStub('SearchLayer') }))
vi.mock('@embedpdf/vue/selection', () => ({
  SelectionClipboard: layerStub('SelectionClipboard'),
  SelectionHandles: layerStub('SelectionHandles'),
  SelectionLayer: layerStub('SelectionLayer'),
}))
vi.mock('@embedpdf/vue/link', () => ({
  LinkLayer: defineComponent({
    name: 'LinkLayer',
    setup(_, { slots }) {
      const native = layerStub('NativeLink')
      return () =>
        h(
          'div',
          { 'data-testid': 'LinkLayer' },
          links.map((link) => slots.link?.({ link, native })),
        )
    },
  }),
}))
vi.mock('../components/PdfHighlightLayer.vue', () => ({ default: layerStub('PdfHighlightLayer') }))
vi.mock('../components/PdfExternalLink.vue', () => ({
  default: defineComponent({
    name: 'PdfExternalLink',
    props: { link: { type: Object, required: true }, url: { type: URL, required: true } },
    emits: ['open'],
    setup:
      (props, { emit }) =>
      () =>
        h('button', { 'data-testid': 'external-link', onClick: () => emit('open', props.url) }, props.url.href),
  }),
}))

const { default: PdfDocumentViewport } = await import('../components/PdfDocumentViewport.vue')

describe('PdfDocumentViewport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    capture.mockClear()
    visible.value = [0]
    status.clear()
    status.set(0, 'ready')
    links.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reveals the reader only after every page of the initial spread has a complete picture', async () => {
    visible.value = [0, 1]
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: true } })
    await nextTick()
    expect(wrapper.emitted('presented')).toBeUndefined()
    expect(wrapper.findAll('[data-pdf-raster]')).toHaveLength(1)
    expect(wrapper.findAll('[inert]')).toHaveLength(1)
    status.set(1, 'ready')
    await nextTick()
    expect(wrapper.findAll('[data-pdf-raster]')).toHaveLength(2)
    expect(wrapper.emitted('presented')).toHaveLength(1)
    wrapper.unmount()
    expect(capture).not.toHaveBeenCalled()
  })

  it('retains a single snapshot through rapid turns until the current page is ready', async () => {
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: true } })
    const canvas = wrapper.get('canvas')
    await nextTick()
    visible.value = [1]
    await nextTick()
    expect(canvas.element.style.display).toBe('')
    visible.value = [2]
    status.set(1, 'ready')
    await nextTick()
    expect(canvas.element.style.display).toBe('')
    expect(capture).toHaveBeenCalledOnce()
    status.set(2, 'ready')
    await nextTick()
    vi.advanceTimersToNextFrame()
    await nextTick()
    expect(canvas.element.style.display).toBe('')
    vi.advanceTimersToNextFrame()
    await nextTick()
    expect(canvas.element.style.display).toBe('none')
    expect(wrapper.emitted('presented')).toHaveLength(1)
    expect(canvas.element.width).toBe(0)
    wrapper.unmount()
  })

  it('cancels a pending release when another turn interrupts the paint', async () => {
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: true } })
    await nextTick()
    visible.value = [1]
    status.set(1, 'ready')
    await nextTick()
    vi.advanceTimersToNextFrame()
    visible.value = [2]
    await nextTick()
    vi.advanceTimersByTime(40)
    await nextTick()
    expect(wrapper.get('canvas').element.style.display).toBe('')
    expect(capture).toHaveBeenCalledOnce()
    await wrapper.setProps({ paged: false })
    expect(wrapper.get('canvas').element.style.display).toBe('none')
    wrapper.unmount()
  })

  it('releases the previous page on a render failure and offers recovery', async () => {
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: true } })
    await nextTick()
    visible.value = [1]
    await nextTick()
    status.set(1, 'error')
    await nextTick()
    vi.advanceTimersByTime(40)
    await nextTick()
    expect(wrapper.get('canvas').element.style.display).toBe('none')
    await wrapper.get('[role="alert"] button').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    wrapper.unmount()
  })

  it('keeps continuous scrolling independent of the previous page', async () => {
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: false } })
    await nextTick()
    visible.value = [1]
    await nextTick()
    expect(capture).not.toHaveBeenCalled()
    expect(wrapper.get('canvas').element.style.display).toBe('none')
    wrapper.unmount()
  })

  it('stacks the page layers with app highlights under search and selection', () => {
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: true } })

    const order = wrapper
      .get('[data-testid="stage"]')
      .findAll('[data-testid]')
      .map((element) => element.attributes('data-testid'))
    expect(order.slice(0, 5)).toEqual(['RenderLayer', 'PdfHighlightLayer', 'SearchLayer', 'SelectionLayer', 'LinkLayer'])
    wrapper.unmount()
  })

  it('routes web links through the confirmation and leaves in-document links to the viewer', async () => {
    links.splice(
      0,
      links.length,
      { id: 'web', target: { kind: 'uri', uri: 'https://example.com/a' } },
      { id: 'script', target: { kind: 'uri', uri: 'javascript:alert(1)' } },
      { id: 'page', target: { kind: 'goto' } },
    )
    const wrapper = mount(PdfDocumentViewport, { props: { annotations: [], paged: true } })

    expect(wrapper.findAll('[data-testid="external-link"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="NativeLink"]')).toHaveLength(2)

    await wrapper.get('[data-testid="external-link"]').trigger('click')
    expect(wrapper.emitted('externalLink')?.[0]?.[0]).toBeInstanceOf(URL)
    wrapper.unmount()
  })

  it('renders the caller overlay above the Stage', () => {
    const wrapper = mount(PdfDocumentViewport, {
      props: { annotations: [], paged: true },
      slots: { overlay: '<div data-testid="caller-overlay" />' },
    })

    expect(wrapper.get('[data-testid="overlay"]').find('[data-testid="caller-overlay"]').exists()).toBe(true)
    wrapper.unmount()
  })
})
