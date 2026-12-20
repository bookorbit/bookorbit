import { describe, expect, it } from 'vitest'
import type { GroupRule, Rule } from '@bookorbit/types'
import {
  FILTER_FIELD_GROUPS,
  OPTION_VALUES,
  cawpileValueCheck,
  defaultRule,
  filterKindOf,
  isRuleComplete,
  operatorsFor,
  pruneIncomplete,
  withOperator,
} from '../filter-fields'
import { SORT_FIELD_GROUPS, SORT_FIELD_KINDS, directionKey, naturalDirection, withLeadField } from '../sort-fields'

describe('natural sort direction', () => {
  it('reads text, series order and status from the start, and dates and numbers from the top', () => {
    expect(naturalDirection(SORT_FIELD_KINDS.title)).toBe('asc')
    expect(naturalDirection(SORT_FIELD_KINDS.seriesIndex)).toBe('asc')
    expect(naturalDirection(SORT_FIELD_KINDS.readStatus)).toBe('asc')
    expect(naturalDirection(SORT_FIELD_KINDS.addedAt)).toBe('desc')
    expect(naturalDirection(SORT_FIELD_KINDS.publishedYear)).toBe('desc')
    expect(naturalDirection(SORT_FIELD_KINDS.rating)).toBe('desc')
    expect(naturalDirection(SORT_FIELD_KINDS.fileSize)).toBe('desc')
  })

  it('puts a new lead first in its own order and drops a later level that repeats it', () => {
    const sort = [
      { field: 'title', dir: 'desc' },
      { field: 'addedAt', dir: 'asc' },
      { field: 'author', dir: 'asc' },
    ] as const

    expect(withLeadField([...sort], 'addedAt', 'date')).toEqual([
      { field: 'addedAt', dir: 'desc' },
      { field: 'author', dir: 'asc' },
    ])
  })

  it('lets a random sort stand alone', () => {
    expect(
      withLeadField(
        [
          { field: 'title', dir: 'asc' },
          { field: 'author', dir: 'asc' },
        ],
        'random',
        'random',
      ),
    ).toEqual([{ field: 'random', dir: 'asc' }])
  })
})

describe('filter rules', () => {
  it('starts each kind of field ready to pick a value', () => {
    expect(defaultRule('author', null)).toEqual({ type: 'rule', field: 'author', operator: 'includesAny', value: [] })
    expect(defaultRule('rating', null)).toEqual({ type: 'rule', field: 'rating', operator: 'gte', value: 4 })
    expect(defaultRule('addedAt', null)).toMatchObject({ field: 'addedAt', operator: 'withinLast', value: 30 })
    expect(defaultRule('communityRating', null)).toMatchObject({ field: 'communityRating', provider: 'any' })
  })

  it('carries a value across operators where it still fits', () => {
    const one: Rule = { type: 'rule', field: 'author', operator: 'eq', value: 'Le Guin' }
    expect(withOperator(one, 'includesAny', 'list')).toMatchObject({ operator: 'includesAny', value: ['Le Guin'] })

    const many: Rule = { type: 'rule', field: 'author', operator: 'includesAny', value: ['Le Guin', 'Banks'] }
    expect(withOperator(many, 'eq', 'list')).toMatchObject({ operator: 'eq', value: 'Le Guin' })
    expect(withOperator(many, 'isEmpty', 'list')).not.toHaveProperty('value')

    const range: Rule = { type: 'rule', field: 'pageCount', operator: 'between', value: 100, valueTo: 300 }
    expect(withOperator(range, 'gte', 'number')).toEqual({ type: 'rule', field: 'pageCount', operator: 'gte', value: 100 })
  })

  it('knows a rule is ready only once it has every value its operator needs', () => {
    expect(isRuleComplete({ type: 'rule', field: 'author', operator: 'includesAny', value: [] })).toBe(false)
    expect(isRuleComplete({ type: 'rule', field: 'pageCount', operator: 'between', value: 100 })).toBe(false)
    expect(isRuleComplete({ type: 'rule', field: 'title', operator: 'isEmpty' })).toBe(true)
    expect(isRuleComplete({ type: 'rule', field: 'title', operator: 'contains', value: '' })).toBe(false)
  })

  it('starts CAWPILE rules at at least 8 for a slot, at least 7.0 for the score and Fiction for the kind', () => {
    expect(defaultRule('cawpileC', null)).toEqual({ type: 'rule', field: 'cawpileC', operator: 'gte', value: 8 })
    expect(defaultRule('cawpileE', null)).toEqual({ type: 'rule', field: 'cawpileE', operator: 'gte', value: 8 })
    expect(defaultRule('cawpileScore', null)).toEqual({ type: 'rule', field: 'cawpileScore', operator: 'gte', value: 7 })
    expect(defaultRule('cawpileKind', null)).toEqual({ type: 'rule', field: 'cawpileKind', operator: 'eq', value: 'fiction' })
    expect(filterKindOf('cawpileW')).toBe('number')
    expect(filterKindOf('cawpileScore')).toBe('number')
    expect(filterKindOf('cawpileKind')).toBe('option')
    expect(OPTION_VALUES.cawpileKind).toEqual(['fiction', 'nonfiction'])
  })

  it('offers only the operators released apps know on CAWPILE fields, the most useful first', () => {
    expect(operatorsFor('cawpileScore')).toEqual(['gte', 'lte', 'between', 'eq', 'notEq', 'gt', 'lt', 'isNotEmpty', 'isEmpty'])
    expect(operatorsFor('cawpileI')).toEqual(operatorsFor('cawpileScore'))
    expect(operatorsFor('cawpileKind')).toEqual(['eq', 'notEq'])
  })

  it('gives a CAWPILE rule its starting value back when it leaves an empty check', () => {
    expect(withOperator({ type: 'rule', field: 'cawpileL', operator: 'isEmpty' }, 'gte', 'number')).toEqual({
      type: 'rule',
      field: 'cawpileL',
      operator: 'gte',
      value: 8,
    })
    expect(withOperator({ type: 'rule', field: 'cawpileScore', operator: 'isNotEmpty' }, 'lte', 'number')).toMatchObject({ value: 7 })
    expect(withOperator({ type: 'rule', field: 'cawpileScore', operator: 'gte', value: 8.5 }, 'isEmpty', 'number')).toEqual({
      type: 'rule',
      field: 'cawpileScore',
      operator: 'isEmpty',
    })
  })

  it('holds CAWPILE values to what the server accepts', () => {
    const slot = cawpileValueCheck('cawpileA')!
    expect([1, 8, 10].every(slot)).toBe(true)
    expect([0, 11, 7.5, '8', Number.NaN].some(slot)).toBe(false)

    const score = cawpileValueCheck('cawpileScore')!
    expect([1, 7, 8.6, 9.9, 10].every(score)).toBe(true)
    expect([0.9, 8.65, 10.1, '7.0'].some(score)).toBe(false)

    const kind = cawpileValueCheck('cawpileKind')!
    expect(['fiction', 'nonfiction'].every(kind)).toBe(true)
    expect(['poetry', 1].some(kind)).toBe(false)

    expect(cawpileValueCheck('rating')).toBeNull()
  })

  it('puts the CAWPILE group right after Reading in both pickers', () => {
    expect(FILTER_FIELD_GROUPS.map((group) => group.key)).toEqual(['book', 'reading', 'cawpile', 'library', 'metadata'])
    expect(FILTER_FIELD_GROUPS.find((group) => group.key === 'cawpile')?.fields).toEqual([
      'cawpileScore',
      'cawpileKind',
      'cawpileC',
      'cawpileA',
      'cawpileW',
      'cawpileP',
      'cawpileI',
      'cawpileL',
      'cawpileE',
    ])
    expect(SORT_FIELD_GROUPS.map((group) => group.key)).toEqual(['common', 'reading', 'cawpile', 'details', 'files', 'other'])
    expect(SORT_FIELD_GROUPS.find((group) => group.key === 'cawpile')?.fields).toEqual([
      'cawpileScore',
      'cawpileC',
      'cawpileA',
      'cawpileW',
      'cawpileP',
      'cawpileI',
      'cawpileL',
      'cawpileE',
    ])
    expect(naturalDirection(SORT_FIELD_KINDS.cawpileScore)).toBe('desc')
    expect(directionKey(SORT_FIELD_KINDS.cawpileW, 'asc')).toBe(directionKey(SORT_FIELD_KINDS.rating, 'asc'))
  })

  it('prunes rules without a value and the groups they leave empty, deepest first', () => {
    const filter: GroupRule = {
      type: 'group',
      join: 'AND',
      rules: [
        { type: 'rule', field: 'title', operator: 'contains', value: 'Dune' },
        { type: 'rule', field: 'author', operator: 'includesAny', value: [] },
        { type: 'group', join: 'OR', rules: [{ type: 'group', join: 'AND', rules: [{ type: 'rule', field: 'isbn', operator: 'eq' }] }] },
      ],
    }

    expect(pruneIncomplete(filter)).toEqual({
      type: 'group',
      join: 'AND',
      rules: [{ type: 'rule', field: 'title', operator: 'contains', value: 'Dune' }],
    })
  })
})
