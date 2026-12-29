import { describe, expect, it } from 'vitest'

import { orderAt, type BlockRect } from './drop-target'

const rect = (key: string, kind: string, left: number, top: number, width: number, height: number): BlockRect => ({
  key,
  kind,
  left,
  top,
  right: left + width,
  bottom: top + height,
})

/** Two cards, a shelf below them, then a card alone. */
const PAGE = [
  rect('a', 'card', 0, 0, 100, 100),
  rect('b', 'card', 110, 0, 100, 100),
  rect('s', 'shelf', 0, 110, 210, 40),
  rect('c', 'card', 0, 160, 210, 100),
]
const at = (key: string, x: number, y: number, rtl = false) => orderAt(PAGE, key, { x, y }, { gap: 10, rtl }).join('')

describe('orderAt', () => {
  it('leaves the order alone over its own place and outside the page sideways', () => {
    expect(at('a', 50, 50)).toBe('absc')
    expect(at('a', 900, 50)).toBe('absc')
  })

  it('puts a card beside the one under the pointer, on the side the pointer is on', () => {
    expect(at('a', 120, 50)).toBe('absc')
    expect(at('a', 190, 50)).toBe('basc')
    expect(at('c', 20, 50)).toBe('cabs')
    expect(at('c', 190, 50)).toBe('abcs')
  })

  it('takes the other side for a page that runs right to left', () => {
    expect(at('c', 20, 50, true)).toBe('acbs')
  })

  it('puts a card above or below one that stands alone', () => {
    expect(at('a', 20, 170)).toBe('bsac')
    expect(at('a', 20, 250)).toBe('bsca')
  })

  it('moves a shelf past a whole row of cards, never into it', () => {
    expect(at('s', 20, 10)).toBe('sabc')
    expect(at('s', 190, 10)).toBe('sabc')
    expect(at('s', 20, 250)).toBe('abcs')
  })

  it('puts a card above or below a shelf', () => {
    expect(at('a', 190, 115)).toBe('basc')
    expect(at('a', 20, 148)).toBe('bsac')
  })

  it('goes to either end past the first and last block', () => {
    expect(at('c', 50, -40)).toBe('cabs')
    expect(at('a', 50, 900)).toBe('bsca')
  })

  it('keeps a page of one block as it is', () => {
    expect(orderAt([PAGE[0]!], 'a', { x: 900, y: 900 }, { gap: 10 })).toEqual(['a'])
  })
})
