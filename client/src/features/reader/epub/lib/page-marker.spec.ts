import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPageMarker } from './page-marker'
import { Overlayer } from '../../../../../public/assets/foliate/overlayer'

const BOX = { left: 10, top: 10, right: 60, bottom: 30, width: 50, height: 20 } as DOMRect

function rangeOver(text: string): Range {
  const node = document.createTextNode(text)
  document.body.append(node)
  const range = document.createRange()
  range.selectNodeContents(node)
  range.getClientRects = () => [BOX] as unknown as DOMRectList
  return range
}

type Hittable = Omit<Overlayer, 'add'> & {
  add(key: string, range: Range, draw: typeof Overlayer.highlight, options: unknown): void
  element: Element
  hitTest: (at: { x: number; y: number }) => [string?, Range?]
}

describe('createPageMarker', () => {
  let overlayer: Hittable
  beforeEach(() => {
    overlayer = new Overlayer() as Hittable
  })

  it('keeps one mark, moves it, and takes it away', () => {
    const { mark, clear } = createPageMarker('voice', () => [{ index: 0, doc: document, overlayer }])
    mark(rangeOver('one'))
    mark(rangeOver('two'))
    expect(overlayer.element.querySelectorAll('g')).toHaveLength(1)
    clear()
    expect(overlayer.element.querySelectorAll('g')).toHaveLength(0)
  })

  it('lets a click through to the highlight under it', () => {
    const note = rangeOver('a note')
    overlayer.add('note', note, Overlayer.highlight, { color: 'yellow' })
    createPageMarker('voice', () => [{ index: 0, doc: document, overlayer }]).mark(rangeOver('spoken'))
    expect(overlayer.hitTest({ x: 20, y: 20 })).toEqual(['note', note])
  })

  it('survives a page that is not drawn yet, or no longer', () => {
    const gone = vi.fn<() => never>(() => {
      throw new Error('torn down')
    })
    const { mark, clear } = createPageMarker('voice', gone)
    expect(() => {
      mark(rangeOver('one'))
      clear()
    }).not.toThrow()
  })
})
