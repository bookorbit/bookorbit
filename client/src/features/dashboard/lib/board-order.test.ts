import { describe, expect, it } from 'vitest'
import type { ScrollerConfig } from '@bookorbit/types'

import {
  cardItem,
  endOfRow,
  layOutBoard,
  orderBoard,
  rowsOf,
  shelfItem,
  splitOrder,
  stepOrder,
  type BoardItem,
  type DashboardCardType,
} from './board-order'

const SEVEN: DashboardCardType[] = ['currently-reading', 'reading-goal', 'time-to-read', 'pick-for-me', 'your-week', 'reading-streak', 'your-series']

const shelf = (id: string, after?: number): ScrollerConfig => ({
  id,
  type: 'recently-added',
  label: id,
  enabled: true,
  order: 1,
  limit: 20,
  rows: 1,
  ...(after === undefined ? {} : { after }),
})
const names = (items: readonly BoardItem[]) => items.map((item) => (item.kind === 'card' ? item.type : item.shelf.id))

describe('orderBoard', () => {
  it('leads with two rows of cards, then takes turns between shelves and the remaining rows', () => {
    const order = orderBoard(SEVEN, [shelf('a'), shelf('b'), shelf('c')], { columns: 3 })

    expect(names(order)).toEqual([
      'currently-reading',
      'reading-goal',
      'time-to-read',
      'pick-for-me',
      'your-week',
      'a',
      'reading-streak',
      'your-series',
      'b',
      'c',
    ])
  })

  it('counts a pair of shelves as one turn when two share a row', () => {
    expect(names(orderBoard(['reading-goal'], [shelf('a'), shelf('b'), shelf('c')], { columns: 3, shelvesPerRow: 2 }))).toEqual([
      'reading-goal',
      'a',
      'b',
      'c',
    ])
  })

  it('evens the rows out over the cards that are shown', () => {
    const hidden = new Set<DashboardCardType>(['reading-goal'])

    expect(names(orderBoard(SEVEN.slice(0, 4), [shelf('a')], { columns: 3, hidden }))).toEqual([
      'currently-reading',
      'time-to-read',
      'pick-for-me',
      'a',
    ])
  })

  it('puts shelves where the reader put them, whatever is hidden in between', () => {
    const shelves = [shelf('top', 0), shelf('mid', 2), shelf('end', 4)]
    const hidden = new Set<DashboardCardType>(['reading-goal'])

    expect(names(orderBoard(SEVEN.slice(0, 4), shelves, { columns: 3 }))).toEqual([
      'top',
      'currently-reading',
      'reading-goal',
      'mid',
      'time-to-read',
      'pick-for-me',
      'end',
    ])
    expect(names(orderBoard(SEVEN.slice(0, 4), shelves, { columns: 3, hidden }))).toEqual([
      'top',
      'currently-reading',
      'mid',
      'time-to-read',
      'pick-for-me',
      'end',
    ])
  })

  it('puts a shelf without a place, or past the last card, at the end', () => {
    expect(names(orderBoard(SEVEN.slice(0, 2), [shelf('far', 9), shelf('new'), shelf('top', 0)], { columns: 3 }))).toEqual([
      'top',
      'currently-reading',
      'reading-goal',
      'far',
      'new',
    ])
  })

  it('brings back what splitOrder took apart', () => {
    const items = [shelfItem(shelf('a')), cardItem('reading-goal'), shelfItem(shelf('b')), shelfItem(shelf('c')), cardItem('your-week')]
    const { cards, shelves } = splitOrder(items)

    expect(shelves.map(({ id, order, after }) => [id, order, after])).toEqual([
      ['a', 1, 0],
      ['b', 2, 1],
      ['c', 3, 1],
    ])
    expect(names(orderBoard(cards, shelves, { columns: 3 }))).toEqual(names(items))
  })
})

describe('layOutBoard', () => {
  const desktop = { grid: { columns: 3, swipes: false }, shelvesPerRow: 1 }

  it('evens out each run of cards between two shelves, one key to a card', () => {
    const blocks = layOutBoard(orderBoard(SEVEN, [shelf('a', 4)], { columns: 3 }), desktop)

    expect(rowsOf(blocks)).toEqual([
      ['card-currently-reading', 'card-reading-goal'],
      ['card-time-to-read', 'card-pick-for-me'],
      ['card-your-week', 'card-reading-streak', 'card-your-series'],
    ])
    expect(new Set(blocks.map((block) => block.key)).size).toBe(8)
  })

  it('sets two shelves side by side, and the odd one over the whole width', () => {
    const items = [shelf('a'), shelf('b'), shelf('c')].map(shelfItem)

    expect(layOutBoard(items, { ...desktop, shelvesPerRow: 2 }).map((block) => block.kind === 'shelf' && block.shared)).toEqual([true, true, false])
  })

  it('pairs discovery by the covers its sites give', () => {
    const discovery = { ...shelf('b'), type: 'discovery' as const }
    const listening = { ...shelf('c'), type: 'continue-listening' as const }
    const shared = (discoveryShape?: 'square' | 'portrait') =>
      layOutBoard([shelf('a'), discovery, listening].map(shelfItem), { ...desktop, shelvesPerRow: 2, discoveryShape }).map(
        (block) => block.kind === 'shelf' && block.shared,
      )

    expect(shared()).toEqual([false, true, true])
    expect(shared('square')).toEqual([false, true, true])
    expect(shared('portrait')).toEqual([true, true, false])
  })

  it('never sets square audiobook covers beside book covers', () => {
    const listening = { ...shelf('b'), type: 'continue-listening' as const }
    const items = [shelf('a'), listening, shelf('c'), shelf('d')].map(shelfItem)

    expect(layOutBoard(items, { ...desktop, shelvesPerRow: 2 }).map((block) => block.kind === 'shelf' && block.shared)).toEqual([
      false,
      false,
      true,
      true,
    ])
    expect(names(orderBoard(['reading-goal'], [shelf('a'), listening, shelf('c')], { columns: 3, shelvesPerRow: 2 }))).toEqual([
      'reading-goal',
      'a',
      'b',
      'c',
    ])
  })

  it('swipes a row on a phone, with the book being read above it', () => {
    const blocks = layOutBoard(SEVEN.slice(0, 3).map(cardItem), { grid: { columns: 3, swipes: true }, shelvesPerRow: 1 })

    expect(blocks.map((block) => block.kind)).toEqual(['card', 'swipe'])
    expect(blocks[1]).toMatchObject({ types: ['reading-goal', 'time-to-read'] })
  })
})

describe('stepOrder', () => {
  const items = [...SEVEN.slice(0, 3).map(cardItem), shelfItem(shelf('a')), cardItem('your-week')]
  const rows = [['card-currently-reading', 'card-reading-goal', 'card-time-to-read'], ['card-your-week']]

  it('moves a card past its neighbour', () => {
    expect(stepOrder(items, 'card-reading-goal', -1, rows).slice(0, 2)).toEqual(['card-reading-goal', 'card-currently-reading'])
    expect(stepOrder(items, 'card-your-week', -1, rows).slice(3)).toEqual(['card-your-week', 'shelf-a'])
  })

  it('moves a shelf past a whole row of cards', () => {
    expect(stepOrder(items, 'shelf-a', -1, rows)[0]).toBe('shelf-a')
    expect(stepOrder(items, 'shelf-a', 1, rows).at(-1)).toBe('shelf-a')
  })

  it('stops at either end', () => {
    const order = items.map((item) => item.key)

    expect(stepOrder(items, 'card-currently-reading', -1, rows)).toEqual(order)
    expect(stepOrder(items, 'card-your-week', 1, rows)).toEqual(order)
    expect(stepOrder(items, 'card-gone', 1, rows)).toEqual(order)
  })
})

describe('endOfRow', () => {
  const items = SEVEN.slice(0, 4).map(cardItem)

  it('is the place after every card beside the one asked for', () => {
    expect(
      endOfRow(items, 0, [
        ['card-currently-reading', 'card-reading-goal'],
        ['card-time-to-read', 'card-pick-for-me'],
      ]),
    ).toBe(2)
    expect(endOfRow(items, 1, [])).toBe(2)
  })
})
