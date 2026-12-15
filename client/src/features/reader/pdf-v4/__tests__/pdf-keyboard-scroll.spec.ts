import { afterEach, describe, expect, it } from 'vitest'
import { pdfSpaceKeyAction, planScreenScroll, type PdfScrollMetrics } from '../pdf-keyboard-scroll'

function metrics(overrides: Partial<PdfScrollMetrics> = {}): PdfScrollMetrics {
  return { scrollTop: 400, scrollHeight: 3000, clientHeight: 900, scrollableY: true, ...overrides }
}

describe('planScreenScroll', () => {
  it('scrolls down by a screen minus the overlap', () => {
    expect(planScreenScroll(metrics(), false)).toEqual({ action: 'scroll', top: 846 })
  })

  it('scrolls up by the same distance', () => {
    expect(planScreenScroll(metrics(), true)).toEqual({ action: 'scroll', top: -846 })
  })

  it.each([
    { clientHeight: 300, overlap: 36 },
    { clientHeight: 900, overlap: 54 },
    { clientHeight: 1200, overlap: 72 },
    { clientHeight: 2000, overlap: 80 },
  ])('keeps $overlap px of a $clientHeight px view in sight, within the 36 to 80 px band', ({ clientHeight, overlap }) => {
    expect(planScreenScroll(metrics({ clientHeight, scrollHeight: 10_000 }), false)).toEqual({ action: 'scroll', top: clientHeight - overlap })
  })

  it('never steps by less than a pixel in a very short view', () => {
    expect(planScreenScroll(metrics({ clientHeight: 20, scrollHeight: 3000 }), false)).toEqual({ action: 'scroll', top: 1 })
  })

  it('scrolls the last stretch even when it is shorter than a screen', () => {
    expect(planScreenScroll(metrics({ scrollTop: 2000 }), false)).toEqual({ action: 'scroll', top: 846 })
  })

  it.each([
    { name: 'exactly on the bottom edge', scrollTop: 2100 },
    { name: 'within half a pixel of the bottom edge', scrollTop: 2099.6 },
    { name: 'past the bottom edge', scrollTop: 2300 },
  ])('turns to the next page when $name', ({ scrollTop }) => {
    expect(planScreenScroll(metrics({ scrollTop }), false)).toEqual({ action: 'turn' })
  })

  it.each([
    { name: 'exactly on the top edge', scrollTop: 0 },
    { name: 'within half a pixel of the top edge', scrollTop: 0.4 },
    { name: 'above the top edge', scrollTop: -20 },
  ])('turns to the previous page when $name', ({ scrollTop }) => {
    expect(planScreenScroll(metrics({ scrollTop }), true)).toEqual({ action: 'turn' })
  })

  it('keeps scrolling just short of an edge', () => {
    expect(planScreenScroll(metrics({ scrollTop: 2099 }), false)).toEqual({ action: 'scroll', top: 846 })
    expect(planScreenScroll(metrics({ scrollTop: 1 }), true)).toEqual({ action: 'scroll', top: -846 })
  })

  it('is not at the top edge while scrolling down, nor at the bottom edge while scrolling up', () => {
    expect(planScreenScroll(metrics({ scrollTop: 0 }), false)).toEqual({ action: 'scroll', top: 846 })
    expect(planScreenScroll(metrics({ scrollTop: 2100 }), true)).toEqual({ action: 'scroll', top: -846 })
  })

  it('turns the page when the view has nothing to scroll', () => {
    const fits = metrics({ scrollableY: false, scrollTop: 0, scrollHeight: 900 })
    expect(planScreenScroll(fits, false)).toEqual({ action: 'turn' })
    expect(planScreenScroll(fits, true)).toEqual({ action: 'turn' })
  })

  it('turns the page while the view has no size yet', () => {
    expect(planScreenScroll(metrics({ clientHeight: 0 }), false)).toEqual({ action: 'turn' })
  })
})

describe('pdfSpaceKeyAction', () => {
  const created: HTMLElement[] = []

  function make(tag: string, attributes: Record<string, string> = {}, parent?: HTMLElement) {
    const element = document.createElement(tag)
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
    ;(parent ?? document.body).append(element)
    if (!parent) created.push(element)
    return element
  }

  afterEach(() => {
    for (const element of created.splice(0)) element.remove()
  })

  it('scrolls from the page itself, however focus got there', () => {
    expect(pdfSpaceKeyAction(document.body, false)).toBe('scroll')
    expect(pdfSpaceKeyAction(document.body, true)).toBe('scroll')
    expect(pdfSpaceKeyAction(make('div'), false)).toBe('scroll')
  })

  it('scrolls when there is no target element', () => {
    expect(pdfSpaceKeyAction(null, false)).toBe('scroll')
    expect(pdfSpaceKeyAction(document, false)).toBe('scroll')
  })

  it.each([
    ['input', {}],
    ['textarea', {}],
    ['select', {}],
    ['div', { contenteditable: 'true' }],
    ['div', { contenteditable: '' }],
    ['div', { contenteditable: 'plaintext-only' }],
  ] as const)('leaves Space to <%s %o>, whoever focused it', (tag, attributes) => {
    const field = make(tag, attributes)
    expect(pdfSpaceKeyAction(field, false)).toBe('ignore')
    expect(pdfSpaceKeyAction(field, true)).toBe('ignore')
  })

  it('does not take contenteditable="false" for editable text', () => {
    expect(pdfSpaceKeyAction(make('div', { contenteditable: 'false' }), false)).toBe('scroll')
  })

  it('leaves Space to whatever sits inside editable text', () => {
    const editor = make('div', { contenteditable: 'true' })
    expect(pdfSpaceKeyAction(make('span', {}, editor), false)).toBe('ignore')
  })

  it.each(['dialog', 'alertdialog', 'menu', 'listbox'])('leaves Space to anything inside a %s, even a clicked button', (role) => {
    const overlay = make('div', { role })
    const button = make('button', {}, make('div', {}, overlay))
    expect(pdfSpaceKeyAction(button, true)).toBe('ignore')
    expect(pdfSpaceKeyAction(button, false)).toBe('ignore')
    expect(pdfSpaceKeyAction(overlay, false)).toBe('ignore')
  })

  it.each([
    ['button', {}],
    ['summary', {}],
    ['div', { role: 'button' }],
    ['div', { role: 'tab' }],
    ['div', { role: 'switch' }],
    ['div', { role: 'checkbox' }],
    ['div', { role: 'radio' }],
  ] as const)('keeps Space as the key of a keyboard-focused <%s %o>', (tag, attributes) => {
    expect(pdfSpaceKeyAction(make(tag, attributes), false)).toBe('ignore')
  })

  it.each([
    ['button', {}],
    ['summary', {}],
    ['div', { role: 'button' }],
    ['div', { role: 'tab' }],
    ['div', { role: 'switch' }],
    ['div', { role: 'checkbox' }],
    ['div', { role: 'radio' }],
  ] as const)('lets go of a pointer-focused <%s %o> and scrolls', (tag, attributes) => {
    expect(pdfSpaceKeyAction(make(tag, attributes), true)).toBe('release-and-scroll')
  })

  it('scrolls from a link, which Space does not activate, with the keyboard or a pointer', () => {
    const link = make('a', { href: '#destination' })
    expect(pdfSpaceKeyAction(link, false)).toBe('scroll')
    expect(pdfSpaceKeyAction(link, true)).toBe('scroll')
  })
})
