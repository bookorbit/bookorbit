import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import BookComicChaptersCard, { type ComicChapterRow } from '../BookComicChaptersCard.vue'

const push = vi.fn<(to: unknown) => void>()
vi.mock('vue-router', async (importOriginal) => ({ ...(await importOriginal<typeof import('vue-router')>()), useRouter: () => ({ push }) }))

let savedViews: Record<string, string> = {}
const apiMock = vi.fn<(url: string, init?: RequestInit) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>()
vi.mock('@/lib/api', () => ({ api: (url: string, init?: RequestInit) => apiMock(url, init) }))

const row = (fileId: number, number: string | null, percentage = 0, title: string | null = null): ComicChapterRow => ({
  fileId,
  format: fileId === 2 ? 'cbr' : 'cbz',
  number,
  title: number === null ? (title ?? 'Omake') : title,
  filename: `chapter-${fileId}.cbz`,
  percentage,
  release: null,
  slot: number ?? `extra:${fileId}`,
})

const chapters = [row(1, '1', 100), row(2, '1.5', 40), row(3, '2'), row(4, null)]
const longRun = Array.from({ length: 650 }, (_, index) =>
  row(index + 1, String(index + 1), index < 599 ? 100 : index === 599 ? 40 : 0, index % 3 === 2 ? `Arc ${index}` : null),
)

function render(resumeFileId: number | null = 2, rows = chapters, viewKey = 'series:3') {
  return mount(BookComicChaptersCard, {
    props: { bookId: 7, viewKey, chapters: rows, resumeFileId },
    global: { stubs: { RouterLink: RouterLinkStub } },
    attachTo: document.body,
  })
}

function items(wrapper: ReturnType<typeof render>) {
  return wrapper.get('[data-test="chapter-list"]').findAll('li')
}

describe('BookComicChaptersCard', () => {
  beforeEach(() => {
    push.mockClear()
    savedViews = {}
    apiMock.mockReset()
    apiMock.mockImplementation(async (_url, init) => {
      if (init?.method === 'PUT') Object.assign(savedViews, (JSON.parse(String(init.body)) as { settings: { views: Record<string, string> } }).settings.views)
      return { ok: true, json: async () => ({ settings: { views: savedViews } }) }
    })
  })

  it('shows how many chapters the volume has and how many are read', () => {
    const wrapper = render()

    expect(wrapper.get('[data-test="chapter-count"]').text()).toBe('4')
    expect(wrapper.text()).toContain('1 of 4 read')
  })

  it('shows only numbers in the grid, with a special as an extra', () => {
    const wrapper = render(null, [row(1, '1', 100, 'Arrival'), row(2, '1.5', 40), row(3, '2'), row(4, null, 0, 'Omake')])

    expect(wrapper.get('[data-test="chapter-list"]').attributes('data-layout')).toBe('tiles')
    expect(items(wrapper).map((tile) => tile.text())).toEqual(['1', '1.5', '2', 'Extra'])
    expect(items(wrapper)[0]!.getComponent(RouterLinkStub).attributes('aria-label')).toBe('Open Chapter 1: Arrival')
  })

  it('widens the tile of a long chapter number and of a special', () => {
    const wrapper = render(null, [row(1, '1045'), row(2, '1045.5'), row(3, null, 0, 'Extra - After Story')])

    expect(items(wrapper)[0]!.classes()).not.toContain('col-span-2')
    expect(items(wrapper)[1]!.classes()).toContain('col-span-2')
    expect(items(wrapper)[2]!.classes()).toContain('col-span-2')
  })

  it('lists numbers with titles in the list view', async () => {
    const wrapper = render(null, [row(1, '224', 0, 'Side Story 18'), row(2, '225'), row(3, null, 0, 'Afterword')])

    await wrapper.get('[data-test="chapter-view-list"]').trigger('click')
    const rows = items(wrapper)

    expect(wrapper.get('[data-test="chapter-list"]').attributes('data-layout')).toBe('list')
    expect(rows[0]!.text()).toContain('224')
    expect(rows[0]!.text()).toContain('Side Story 18')
    expect(rows[1]!.text()).toBe('225')
    expect(rows[2]!.text()).toContain('Extra')
    expect(rows[2]!.text()).toContain('Afterword')

    await wrapper.get('[data-test="chapter-view-grid"]').trigger('click')
    expect(wrapper.get('[data-test="chapter-list"]').attributes('data-layout')).toBe('tiles')
  })

  it('saves the view on the account for the series and opens other volumes of it the same way', async () => {
    const wrapper = render()
    await flushPromises()
    await wrapper.get('[data-test="chapter-view-list"]').trigger('click')

    expect(apiMock).toHaveBeenCalledWith('/api/v1/user-preferences/comic-chapter-views', expect.objectContaining({ method: 'PUT' }))
    expect(savedViews).toEqual({ 'series:3': 'list' })

    const sameSeries = render(null, chapters, 'series:3')
    const otherSeries = render(null, chapters, 'series:4')
    await flushPromises()
    expect(sameSeries.get('[data-test="chapter-list"]').attributes('data-layout')).toBe('list')
    expect(otherSeries.get('[data-test="chapter-list"]').attributes('data-layout')).toBe('tiles')
  })

  it('saves quick switches one after another so the last choice is the one kept', async () => {
    const wrapper = render()
    await flushPromises()
    const answers: Array<() => void> = []
    apiMock.mockImplementation((_url, init) => {
      if (init?.method !== 'PUT') return Promise.resolve({ ok: true, json: async () => ({ settings: { views: savedViews } }) })
      return new Promise((resolve) =>
        answers.push(() => {
          Object.assign(savedViews, (JSON.parse(String(init.body)) as { settings: { views: Record<string, string> } }).settings.views)
          resolve({ ok: true, json: async () => ({}) })
        }),
      )
    })

    await wrapper.get('[data-test="chapter-view-list"]').trigger('click')
    await wrapper.get('[data-test="chapter-view-grid"]').trigger('click')
    await flushPromises()
    expect(answers).toHaveLength(1)

    answers[0]!()
    await flushPromises()
    expect(answers).toHaveLength(2)
    answers[1]!()
    await flushPromises()

    expect(savedViews).toEqual({ 'series:3': 'grid' })
  })

  it('keeps a view picked before the saved one arrives', async () => {
    let answer: (value: { ok: boolean; json: () => Promise<unknown> }) => void = () => {}
    apiMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    const wrapper = render()
    await wrapper.get('[data-test="chapter-view-list"]').trigger('click')
    await wrapper.get('[data-test="chapter-view-grid"]').trigger('click')
    answer({ ok: true, json: async () => ({ settings: { views: { 'series:3': 'list' } } }) })
    await flushPromises()

    expect(wrapper.get('[data-test="chapter-list"]').attributes('data-layout')).toBe('tiles')
  })

  it('shows the copy of every group with the group named', async () => {
    const copies = [
      { ...row(1, '3', 100, 'Arrival'), release: 'Art Lapsa' },
      { ...row(2, '3', 0, 'Arrival'), release: 'Tootsie Scanlation' },
      row(3, '4'),
    ]
    const wrapper = render(null, copies)

    expect(wrapper.get('[data-test="chapter-count"]').text()).toBe('2')
    expect(wrapper.text()).toContain('1 of 2 read')

    expect(items(wrapper).map((tile) => tile.text())).toEqual(['3', '3', '4'])
    expect(items(wrapper)[1]!.getComponent(RouterLinkStub).attributes('aria-label')).toBe('Open Chapter 3: Arrival (Tootsie Scanlation)')

    await wrapper.get('[data-test="chapter-view-list"]').trigger('click')
    expect(wrapper.findAll('[data-test="chapter-release"]').map((pill) => pill.text())).toEqual(['Art Lapsa', 'Tootsie Scanlation'])

    await wrapper.get('[data-test="chapter-view-grid"]').trigger('click')
  })

  it('moves the visible chapters from tile to row when switching views', async () => {
    const animate = vi.fn<(frames: Keyframe[], options?: KeyframeAnimationOptions) => void>()
    const original = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate
    let call = 0
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
      call += 1
      return { left: call, top: 0, width: 50, height: 36 + call, right: 50, bottom: 36, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    try {
      const wrapper = render()
      await wrapper.get('[data-test="chapter-view-list"]').trigger('click')
      await wrapper.vm.$nextTick()

      const moves = animate.mock.calls.filter(([frames]) => String(frames[0]?.transform ?? '').startsWith('translate('))
      expect(moves).toHaveLength(chapters.length)
      expect(animate.mock.calls.some(([frames]) => frames[0]?.height !== undefined)).toBe(true)
    } finally {
      rect.mockRestore()
      HTMLElement.prototype.animate = original
    }
  })

  it('offers the chapter to continue and opens it in the reader', () => {
    const wrapper = render()

    expect(wrapper.get('[data-test="chapter-resume"]').text()).toContain('Continue: Chapter 1.5')
    expect(wrapper.getComponent<typeof RouterLinkStub>('[data-test="chapter-resume"]').props('to')).toEqual({
      name: 'reader',
      params: { bookId: 7, fileId: 2 },
      query: { format: 'cbr' },
    })
  })

  it('offers no continue link before the first chapter is read', () => {
    const unread = chapters.map((chapter) => ({ ...chapter, percentage: 0 }))

    expect(render(1, unread).find('[data-test="chapter-resume"]').exists()).toBe(false)
  })

  it('scrolls a long run to the chapter to continue without expanding it', () => {
    const scrollTo = vi.fn<(options?: ScrollToOptions) => void>()
    const original = HTMLElement.prototype.scrollTo
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.fileId === '600' ? 6000 : 0
    })
    try {
      const wrapper = render(600, longRun)

      expect(wrapper.get('[data-test="chapter-resume"]').text()).toContain('Continue: Chapter 600')
      expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 6000 }))
      expect(wrapper.get('[data-test="chapter-list"]').classes()).toContain('max-h-[7.5rem]')
    } finally {
      offset.mockRestore()
      HTMLElement.prototype.scrollTo = original
    }
  })

  it('finds a chapter of a long run by number or title and opens the first match on enter', async () => {
    const wrapper = render(600, longRun)
    const find = wrapper.get('[data-test="chapter-find"]')

    await find.setValue('60')
    expect(items(wrapper).map((item) => item.text())).toEqual(['60', ...Array.from({ length: 10 }, (_, index) => String(600 + index))])

    await find.setValue('arc 59')
    expect(items(wrapper).length).toBeGreaterThan(0)
    expect(items(wrapper).every((item) => item.getComponent(RouterLinkStub).attributes('aria-label')?.includes('Arc 59'))).toBe(true)

    await find.setValue('605')
    await find.trigger('keydown', { key: 'Enter' })
    expect(push).toHaveBeenCalledWith({ name: 'reader', params: { bookId: 7, fileId: 605 }, query: { format: 'cbz' } })

    await find.setValue('9999')
    expect(wrapper.find('[data-test="chapter-find-empty"]').exists()).toBe(true)
  })

  it('keeps short volumes free of the find field', () => {
    expect(render().find('[data-test="chapter-find"]').exists()).toBe(false)
  })

  it('expands to show all chapters and collapses back', async () => {
    const wrapper = render()
    const list = wrapper.get('[data-test="chapter-list"]')
    expect(list.classes()).toContain('max-h-[7.5rem]')

    ;(wrapper.vm.$ as unknown as { setupState: { overflowing: boolean } }).setupState.overflowing = true
    await wrapper.vm.$nextTick()
    await wrapper.get('[data-test="chapter-toggle"]').trigger('click')

    expect(list.classes()).toContain('max-h-[28rem]')
    expect(wrapper.get('[data-test="chapter-toggle"]').text()).toBe('Show less')
  })
})
