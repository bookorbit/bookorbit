import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', () => ({
  api: vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
  getAccessToken: vi.fn<() => string | null>(),
}))

vi.mock('../useFoliateAnnotations', () => ({
  useFoliateAnnotations: () => ({
    annotationStyleMap: new Map(),
    addAnnotation: vi.fn<() => void>(),
    addAnnotations: vi.fn<() => void>(),
    deleteAnnotation: vi.fn<() => void>(),
    redrawAnnotation: vi.fn<() => void>(),
    reAddAll: vi.fn<() => void>(),
    handleDrawAnnotationEvent: vi.fn<() => void>(),
  }),
}))

vi.mock('../useFoliateSelection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useFoliateSelection')>()),
  useFoliateSelection: () => ({
    setHandler: vi.fn<() => void>(),
    setInteractionStartHandler: vi.fn<() => void>(),
    handleSelectionEnd: vi.fn<() => void>(),
    handleSelectionChange: vi.fn<() => void>(),
    handleInteractionStart: vi.fn<() => void>(),
    handleInteractionEnd: vi.fn<() => void>(),
  }),
}))

const inputMock = vi.hoisted(() => ({
  cleanup: vi.fn<() => void>(),
  attachIframeClicks: vi.fn<() => void>(),
  suppressNextTapNavigation: vi.fn<() => void>(),
}))

vi.mock('../useFoliateInput', () => ({
  useFoliateInput: () => inputMock,
}))

const alignmentMock = vi.hoisted(() => ({
  markBookAlignment: vi.fn<(doc: Document) => void>(),
}))

vi.mock('../../lib/book-alignment', () => alignmentMock)

import { api, getAccessToken } from '@/lib/api'
import { useFoliate } from '../useFoliate'
import type { SelectionDetail } from '../useFoliateSelection'

describe('useFoliate.open', () => {
  let container: HTMLDivElement
  let mockOpen: ReturnType<typeof vi.fn>
  let mockGoTo: ReturnType<typeof vi.fn>
  let mockGoToFraction: ReturnType<typeof vi.fn>
  let includeGoToFraction: boolean
  let viewEl: HTMLElement | null

  beforeEach(() => {
    inputMock.cleanup.mockReset()
    inputMock.attachIframeClicks.mockReset()
    inputMock.suppressNextTapNavigation.mockReset()
    alignmentMock.markBookAlignment.mockReset()

    container = document.createElement('div')
    document.body.appendChild(container)

    mockOpen = vi.fn<(book?: unknown) => Promise<void>>().mockResolvedValue(undefined)
    mockGoTo = vi.fn<(target?: unknown) => Promise<unknown>>().mockResolvedValue({ index: 0 })
    mockGoToFraction = vi.fn<(fraction?: unknown) => Promise<void>>().mockResolvedValue(undefined)
    includeGoToFraction = true
    viewEl = null

    const originalCreateElement = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'foliate-view') {
        const el = originalCreateElement('div')
        viewEl = el
        const view = {
          open: mockOpen,
          goTo: mockGoTo,
          renderer: {
            setAttribute: vi.fn<(name: string, value: string) => void>(),
            removeAttribute: vi.fn<(name: string) => void>(),
          },
          destroy: vi.fn<() => void>(),
        } as Record<string, unknown>
        if (includeGoToFraction) view.goToFraction = mockGoToFraction
        Object.assign(el, view)
        return el
      }
      return originalCreateElement(tag)
    })

    vi.spyOn(customElements, 'get').mockReturnValue(class {} as CustomElementConstructor)

    vi.mocked(api).mockResolvedValue({
      ok: true,
      json: vi.fn<() => Promise<unknown>>().mockResolvedValue({}),
    } as unknown as Response)
    vi.mocked(getAccessToken).mockReturnValue('reader-token')
    ;(window as { makeStreamingBook?: unknown }).makeStreamingBook = vi
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({ type: 'book' })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    container.remove()
    delete (window as { makeStreamingBook?: unknown }).makeStreamingBook
  })

  it('navigates to CFI when cfi is provided', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', 'epubcfi(/6/2!)', undefined)

    expect(mockGoTo).toHaveBeenCalledWith('epubcfi(/6/2!)')
    expect(mockGoToFraction).not.toHaveBeenCalled()
  })

  it('tells whether a place is on the page, and does not mistake another chapter for this one', async () => {
    const foliate = useFoliate(() => container)
    expect(foliate.isShowing('any')).toBe(false)
    await foliate.open(1, 1, 'epub', 'epubcfi(/6/2!)', undefined)

    const text = document.createTextNode('One page. Another page.')
    container.append(text)
    const rangeFrom = (from: number, to: number) => {
      const range = document.createRange()
      range.setStart(text, from)
      range.setEnd(text, to)
      return range
    }
    Object.assign(viewEl!, {
      lastLocation: { range: rangeFrom(0, 9) },
      resolveCFI: (cfi: string) => {
        const [index, offset] = cfi.split(':').map(Number)
        return { index, anchor: () => rangeFrom(offset!, offset! + 1) }
      },
    })
    Object.assign((viewEl as unknown as { renderer: object }).renderer, { getContents: () => [{ index: 3, doc: document }] })

    expect(foliate.isShowing('3:4')).toBe(true)
    expect(foliate.isShowing('3:12')).toBe(false)
    expect(foliate.isShowing('4:4')).toBe(false)
  })

  it('passes the authenticated api fetcher to the streaming book loader', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    const makeStreamingBook = (window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook
    expect(makeStreamingBook).toHaveBeenCalledWith(1, '/api/v1/epub', {}, expect.any(Function), null, 2)
    const fetchFile = makeStreamingBook.mock.calls[0]![3] as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
    await fetchFile('/api/v1/epub/1/file/chapter.xhtml')
    expect(api).toHaveBeenCalledWith('/api/v1/epub/1/file/chapter.xhtml', undefined)
  })

  it('passes a token-stringable fetcher for old cached Foliate assets', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    const makeStreamingBook = (window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook
    const fetchFile = makeStreamingBook.mock.calls[0]![3] as { toString: () => string; [Symbol.toPrimitive]: () => string }
    expect(String(fetchFile)).toBe('reader-token')
    vi.mocked(getAccessToken).mockReturnValue('fresh-reader-token')
    expect(`${fetchFile}`).toBe('fresh-reader-token')
  })

  it('applies the EPUB default media-overlay active class before Foliate opens the book', async () => {
    const book = { media: {}, sections: [{ mediaOverlay: { id: 'overlay' } }] }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    expect(book.media).toEqual({ activeClass: '-epub-media-overlay-active' })
    expect(mockOpen).toHaveBeenCalledWith(book)
  })

  it('preserves a book-defined media-overlay active class', async () => {
    const book = { media: { activeClass: 'book-active' }, sections: [{ mediaOverlay: { id: 'overlay' } }] }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    expect(book.media.activeClass).toBe('book-active')
    expect(mockOpen).toHaveBeenCalledWith(book)
  })

  it('forces fixed-layout EPUB spreads off before opening when requested', async () => {
    const book = { type: 'book', rendition: { layout: 'pre-paginated', spread: 'both' } }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined, { fixedLayoutSpread: 'none' })

    expect(book.rendition).toMatchObject({ layout: 'pre-paginated', spread: 'none' })
    expect(mockOpen).toHaveBeenCalledWith(book)
  })

  it('leaves EPUB spread metadata unchanged when fixed-layout spread mode is auto', async () => {
    const book = { type: 'book', rendition: { layout: 'pre-paginated', spread: 'both' } }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined, { fixedLayoutSpread: 'auto' })

    expect(book.rendition).toMatchObject({ layout: 'pre-paginated', spread: 'both' })
    expect(mockOpen).toHaveBeenCalledWith(book)
  })

  it('does not apply fixed-layout spread options to reflowable EPUBs', async () => {
    const book = { type: 'book', rendition: { layout: 'reflowable', spread: 'auto' } }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined, { fixedLayoutSpread: 'none' })

    expect(book.rendition).toMatchObject({ layout: 'reflowable', spread: 'auto' })
    expect(foliate.isFixedLayout.value).toBe(false)
  })

  it('makes publisher font sizes in a reflowable EPUB follow the reader text size', async () => {
    const book = { type: 'book', rendition: { layout: 'reflowable' }, transformTarget: new EventTarget() }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    const detail = { data: 'body { font-size: medium }' }
    book.transformTarget.dispatchEvent(new CustomEvent('css', { detail }))
    expect(detail.data).toBe('body { font-size: var(--bookorbit-font-medium, medium) }')
  })

  it('leaves publisher font sizes in a fixed-layout EPUB alone', async () => {
    const book = { type: 'book', rendition: { layout: 'pre-paginated' }, transformTarget: new EventTarget() }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    const detail = { data: 'body { font-size: medium }' }
    book.transformTarget.dispatchEvent(new CustomEvent('css', { detail }))
    expect(detail.data).toBe('body { font-size: medium }')
  })

  it.each(['reflowable', 'pre-paginated'])('adds px to unitless publisher lengths in a %s EPUB', async (layout) => {
    const book = { type: 'book', rendition: { layout }, transformTarget: new EventTarget() }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    const detail = { data: '.page { width: 600; height: 770 }' }
    book.transformTarget.dispatchEvent(new CustomEvent('css', { detail }))
    expect(detail.data).toBe('.page { width: 600px; height: 770px }')
  })

  it('marks the book alignment in each loaded chapter of a reflowable EPUB', async () => {
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce({
      type: 'book',
      rendition: { layout: 'reflowable' },
    })
    const foliate = useFoliate(() => container)
    await foliate.open(1, 2, 'epub', null, undefined)
    const doc = document.implementation.createHTMLDocument('chapter')

    viewEl?.dispatchEvent(new CustomEvent('load', { detail: { doc, index: 0 } }))

    expect(alignmentMock.markBookAlignment).toHaveBeenCalledWith(doc)
  })

  it('leaves fixed-layout pages unmarked because they get no reader text styles', async () => {
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce({
      type: 'book',
      rendition: { layout: 'pre-paginated' },
    })
    const foliate = useFoliate(() => container)
    await foliate.open(1, 2, 'epub', null, undefined)

    viewEl?.dispatchEvent(new CustomEvent('load', { detail: { doc: document.implementation.createHTMLDocument('page'), index: 0 } }))

    expect(alignmentMock.markBookAlignment).not.toHaveBeenCalled()
  })

  it('tracks whether the opened EPUB is fixed-layout', async () => {
    const book = { type: 'book', rendition: { layout: 'pre-paginated', spread: 'auto' } }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', null, undefined)

    expect(foliate.isFixedLayout.value).toBe(true)
  })

  it('restores fixed-layout EPUBs by fraction instead of CFI', async () => {
    const book = { type: 'book', rendition: { layout: 'pre-paginated', spread: 'auto' } }
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce(book)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 2, 'epub', 'epubcfi(/6/14)', 0.69)

    expect(mockGoTo).not.toHaveBeenCalledWith('epubcfi(/6/14)')
    expect(mockGoToFraction).toHaveBeenCalledWith(0.69)
  })

  it('navigates to fallback fraction when cfi is null and fraction > 0', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', null, 0.42)

    expect(mockGoTo).not.toHaveBeenCalled()
    expect(mockGoToFraction).toHaveBeenCalledWith(0.42)
  })

  it('falls back to position 0 when fallback fraction navigation is unavailable', async () => {
    includeGoToFraction = false
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', null, 0.42)

    expect(mockGoToFraction).not.toHaveBeenCalled()
    expect(mockGoTo).toHaveBeenCalledWith(0)
  })

  it('navigates to position 0 when cfi is null and fraction is 0', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', null, 0)

    expect(mockGoTo).toHaveBeenCalledWith(0)
    expect(mockGoToFraction).not.toHaveBeenCalled()
  })

  it('navigates to position 0 when cfi is null and fraction is undefined', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', null, undefined)

    expect(mockGoTo).toHaveBeenCalledWith(0)
    expect(mockGoToFraction).not.toHaveBeenCalled()
  })

  it('gracefully handles goTo rejection without propagating', async () => {
    mockGoTo.mockRejectedValue(new Error('invalid CFI'))
    const foliate = useFoliate(() => container)

    await expect(foliate.open(1, 1, 'epub', 'epubcfi(/bad)', undefined)).resolves.toBeUndefined()
  })

  it('falls back to fraction when CFI navigation rejects', async () => {
    mockGoTo.mockRejectedValue(new Error('invalid CFI'))
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', 'epubcfi(/bad)', 0.42)

    expect(mockGoTo).toHaveBeenCalledWith('epubcfi(/bad)')
    expect(mockGoToFraction).toHaveBeenCalledWith(0.42)
  })

  it('falls back to fraction when CFI navigation resolves without opening a target', async () => {
    mockGoTo.mockResolvedValueOnce(undefined)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', 'epubcfi(/bad)', 0.42)

    expect(mockGoTo).toHaveBeenCalledWith('epubcfi(/bad)')
    expect(mockGoToFraction).toHaveBeenCalledWith(0.42)
  })

  it('does not call goTo or goToFraction when container is null', async () => {
    const foliate = useFoliate(() => null)

    await foliate.open(1, 1, 'epub', 'epubcfi(/6/2!)', 0.5)

    expect(mockGoTo).not.toHaveBeenCalled()
    expect(mockGoToFraction).not.toHaveBeenCalled()
  })

  it('prefers cfi over fallback fraction when both are provided', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', 'epubcfi(/6/4!)', 0.75)

    expect(mockGoTo).toHaveBeenCalledWith('epubcfi(/6/4!)')
    expect(mockGoToFraction).not.toHaveBeenCalled()
  })

  it('suppresses tap navigation when an annotation is shown', async () => {
    const foliate = useFoliate(() => container)
    const onAnnotationClick = vi.fn<(cfi: string, getAnchor: SelectionDetail['getAnchor']) => void>()
    foliate.setAnnotationClickHandler(onAnnotationClick)

    await foliate.open(1, 1, 'epub', null, undefined)
    viewEl?.dispatchEvent(new CustomEvent('show-annotation', { detail: { value: 'epubcfi(/6/4)' } }))

    expect(inputMock.suppressNextTapNavigation).toHaveBeenCalledTimes(1)
    expect(onAnnotationClick).toHaveBeenCalledWith('epubcfi(/6/4)', expect.any(Function))
    expect(onAnnotationClick.mock.calls[0]?.[1]()).toEqual({ x: window.innerWidth / 2, top: 0, bottom: 100 })
    expect(inputMock.suppressNextTapNavigation.mock.invocationCallOrder[0]!).toBeLessThan(onAnnotationClick.mock.invocationCallOrder[0]!)
  })

  it('restores the reading CFI before an older narration fragment', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      cfi: 'epubcfi(/6/4!)',
      fallbackFraction: 0.75,
      mediaOverlayFragment: 'OPS/ch1.xhtml#s12',
      mediaOverlaySectionIndex: 2,
    })

    expect(mockGoTo).toHaveBeenCalledExactlyOnceWith('epubcfi(/6/4!)')
    expect(mockGoToFraction).not.toHaveBeenCalled()
  })

  it('restores the reading fraction when its CFI cannot be resolved, retaining narration as a fallback', async () => {
    mockGoTo.mockResolvedValueOnce(undefined)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      cfi: 'epubcfi(/bad)',
      fallbackFraction: 0.75,
      mediaOverlayFragment: 'OPS/ch1.xhtml#s12',
      mediaOverlaySectionIndex: 2,
    })

    expect(mockGoTo).toHaveBeenCalledExactlyOnceWith('epubcfi(/bad)')
    expect(mockGoToFraction).toHaveBeenCalledExactlyOnceWith(0.75)
  })

  it.each([0, 0.75])('opens an explicit reading checkpoint at fraction %s rather than narration', async (fraction) => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      fallbackFraction: fraction,
      mediaOverlayFragment: 'OPS/ch1.xhtml#s12',
      mediaOverlaySectionIndex: 2,
    })

    expect(mockGoTo).not.toHaveBeenCalledWith('OPS/ch1.xhtml#s12')
    expect(mockGoTo.mock.calls).toEqual(fraction === 0 ? [[0]] : [])
    expect(mockGoToFraction.mock.calls).toEqual(fraction === 0 ? [] : [[fraction]])
  })

  it('restores fixed-layout reading progress before a narration fragment', async () => {
    ;(window as unknown as { makeStreamingBook: ReturnType<typeof vi.fn> }).makeStreamingBook.mockResolvedValueOnce({
      rendition: { layout: 'pre-paginated' },
    })
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      cfi: 'epubcfi(/6/4!)',
      fallbackFraction: 0.75,
      mediaOverlayFragment: 'OPS/ch1.xhtml#s12',
    })

    expect(mockGoTo).not.toHaveBeenCalled()
    expect(mockGoToFraction).toHaveBeenCalledExactlyOnceWith(0.75)
  })

  it('falls back to narration when there is no saved reading position', async () => {
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      mediaOverlayFragment: 'OPS/ch1.xhtml#s12',
      mediaOverlaySectionIndex: 2,
    })

    expect(mockGoTo).toHaveBeenCalledExactlyOnceWith('OPS/ch1.xhtml#s12')
  })

  it('falls back to narration when both reading targets fail', async () => {
    mockGoTo.mockRejectedValueOnce(new Error('invalid CFI'))
    mockGoToFraction.mockRejectedValueOnce(new Error('invalid fraction'))
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      cfi: 'epubcfi(/bad)',
      fallbackFraction: 0.75,
      mediaOverlayFragment: 'OPS/ch1.xhtml#s12',
      mediaOverlaySectionIndex: 2,
    })

    expect(mockGoTo.mock.calls).toEqual([['epubcfi(/bad)'], ['OPS/ch1.xhtml#s12']])
    expect(mockGoToFraction).toHaveBeenCalledWith(0.75)
  })

  it('falls back to the narration section when its fragment fails', async () => {
    mockGoTo.mockResolvedValueOnce(undefined)
    const foliate = useFoliate(() => container)

    await foliate.open(1, 1, 'epub', {
      mediaOverlayFragment: 'OPS/ch1.xhtml#missing',
      mediaOverlaySectionIndex: 2,
    })

    expect(mockGoTo.mock.calls).toEqual([['OPS/ch1.xhtml#missing'], [2]])
  })
})
