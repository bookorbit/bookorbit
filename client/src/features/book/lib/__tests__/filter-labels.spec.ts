import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CustomMetadataFieldSummary, Rule } from '@bookorbit/types'
import { PLAIN_EPUB_FILTER_FORMAT, READ_ALONG_FORMAT_PRIORITY, RULE_FIELDS, RULE_OPERATORS, SORT_FIELDS } from '@bookorbit/types'
import { activateI18nLocale, i18n } from '@/i18n'
import { compileIcuCatalog } from '@/i18n/icu'
import en from '@/locales/en.json'
import { activeCustomFieldLabel } from '@/features/book/composables/useActiveCustomFields'
import {
  cawpilePickerLabel,
  fieldLabel,
  filterValueLabel,
  operatorLabel,
  ruleSentence,
  ruleToParts,
  ruleToTokenParts,
  sortFieldLabel,
} from '../filter-labels'

vi.mock('@/features/book/composables/useActiveCustomFields', () => ({
  activeCustomFieldLabel: vi.fn<(fieldId: number) => string | null>(() => null),
}))

function mockCustomFieldLabel(label: CustomMetadataFieldSummary['label'] | null) {
  vi.mocked(activeCustomFieldLabel).mockReturnValue(label)
}

describe('catalog coverage', () => {
  it('translates every rule field', () => {
    for (const field of RULE_FIELDS) {
      expect(fieldLabel(field)).not.toBe(`book.filter.fields.${field}`)
    }
  })

  it('translates every rule operator', () => {
    for (const operator of RULE_OPERATORS) {
      expect(operatorLabel(operator)).not.toBe(`book.filter.operators.${operator}`)
    }
  })

  it('translates every sort field', () => {
    for (const field of SORT_FIELDS) {
      expect(sortFieldLabel(field)).not.toBe(`book.sort.fields.${field}`)
    }
  })
})

describe('custom metadata sort fields', () => {
  it('shows the user-authored field label verbatim', () => {
    mockCustomFieldLabel('Shelf Location')

    expect(sortFieldLabel('custom:7')).toBe('Shelf Location')
    expect(activeCustomFieldLabel).toHaveBeenCalledWith(7)
  })

  it('falls back to a translated placeholder when the field no longer resolves', () => {
    mockCustomFieldLabel(null)

    expect(sortFieldLabel('custom:7')).toBe('Custom field')
  })
})

describe('custom metadata filter fields', () => {
  it('shows the user-authored field label verbatim', () => {
    mockCustomFieldLabel('Shelf Location')

    expect(fieldLabel('custom:7')).toBe('Shelf Location')
    expect(activeCustomFieldLabel).toHaveBeenCalledWith(7)
  })

  it('falls back to a translated placeholder when the field no longer resolves', () => {
    mockCustomFieldLabel(null)

    expect(fieldLabel('custom:7')).toBe('Custom field')
  })

  it('does not treat a malformed custom reference as a custom field', () => {
    mockCustomFieldLabel('Shelf Location')
    vi.mocked(activeCustomFieldLabel).mockClear()

    expect(fieldLabel('custom:0' as never)).toBe('book.filter.fields.custom:0')
    expect(activeCustomFieldLabel).not.toHaveBeenCalled()
  })

  it('renders a custom field rule summary with its label and value', () => {
    mockCustomFieldLabel('Shelf Location')

    expect(ruleToParts({ type: 'rule', field: 'custom:7', operator: 'contains', value: 'A3' } as Rule)).toEqual({
      field: 'Shelf Location',
      operator: 'contains',
      value: 'A3',
    })
  })

  it('renders boolean custom field rules without a value', () => {
    mockCustomFieldLabel('Signed')

    expect(ruleToParts({ type: 'rule', field: 'custom:7', operator: 'isTrue' } as Rule)).toEqual({
      field: 'Signed',
      operator: 'is yes',
      value: null,
    })
  })
})

describe('active locale', () => {
  afterEach(() => {
    activateI18nLocale('en')
  })

  it('resolves labels from the active locale instead of hardcoded English', () => {
    const catalog = structuredClone(en)
    catalog.book.filter.fields.title = 'Titel'
    catalog.book.filter.operators.contains = 'enthält'
    catalog.book.sort.fields.title = 'Titel'
    catalog.book.readStatus.read = 'Abgeschlossen'
    i18n.global.setLocaleMessage('de', compileIcuCatalog(catalog, 'de'))
    activateI18nLocale('de')

    expect(fieldLabel('title')).toBe('Titel')
    expect(operatorLabel('contains')).toBe('enthält')
    expect(sortFieldLabel('title')).toBe('Titel')
    const finished: Rule = { type: 'rule', field: 'readStatus', operator: 'includesAny', value: ['read'] }
    expect(ruleToParts(finished).value).toBe('Abgeschlossen')
    expect(ruleToTokenParts(finished).value).toBe('Abgeschlossen')
  })
})

describe('lock status labels', () => {
  it('exposes a Lock Status field label', () => {
    expect(fieldLabel('lockStatus')).toBe('Lock Status')
  })

  it('exposes is locked / is unlocked operator labels', () => {
    expect(operatorLabel('isLocked')).toBe('is locked')
    expect(operatorLabel('isUnlocked')).toBe('is unlocked')
  })
})

describe('series status labels', () => {
  it('exposes a Series Status field label', () => {
    expect(fieldLabel('seriesStatus')).toBe('Series Status')
  })

  it('exposes an is up next operator label', () => {
    expect(operatorLabel('isUpNext')).toBe('is up next')
  })
})

describe('community rating labels', () => {
  it('exposes a Community Rating field label', () => {
    expect(fieldLabel('communityRating')).toBe('Community Rating')
  })

  it('exposes a Community Review Count field label', () => {
    expect(fieldLabel('communityRatingCount')).toBe('Community Review Count')
  })
})

describe('author gender labels', () => {
  it('uses translated field and value labels', () => {
    expect(fieldLabel('authorGender')).toBe('Author Gender')
    expect(filterValueLabel('authorGender', 'non_binary')).toBe('Non-binary')
  })

  it('uses translated values in rule summaries', () => {
    const rule: Rule = { type: 'rule', field: 'authorGender', operator: 'includesAny', value: ['female', 'non_binary'] }
    expect(ruleToParts(rule)).toEqual({ field: 'Author Gender', operator: 'includes any of', value: 'Female, Non-binary' })
  })
})

describe('format labels', () => {
  it('names the EPUB edition keys and shows other formats as codes', () => {
    expect(filterValueLabel('format', READ_ALONG_FORMAT_PRIORITY)).toBe('Read-aloud EPUB')
    expect(filterValueLabel('format', PLAIN_EPUB_FILTER_FORMAT)).toBe('EPUB without read-aloud')
    expect(filterValueLabel('format', 'm4b')).toBe('M4B')
  })

  it('names the plain EPUB key in a filter token', () => {
    const rule: Rule = { type: 'rule', field: 'format', operator: 'includesAny', value: [PLAIN_EPUB_FILTER_FORMAT, 'm4b'] }
    expect(ruleToTokenParts(rule).value).toBe('EPUB without read-aloud, M4B')
  })
})

describe('ruleToParts', () => {
  it('renders a locked rule with no value', () => {
    const rule: Rule = { type: 'rule', field: 'lockStatus', operator: 'isLocked' }
    expect(ruleToParts(rule)).toEqual({ field: 'Lock Status', operator: 'is locked', value: null })
  })

  it('renders an unlocked rule with no value', () => {
    const rule: Rule = { type: 'rule', field: 'lockStatus', operator: 'isUnlocked' }
    expect(ruleToParts(rule)).toEqual({ field: 'Lock Status', operator: 'is unlocked', value: null })
  })

  it('renders an up-next rule with no value', () => {
    const rule: Rule = { type: 'rule', field: 'seriesStatus', operator: 'isUpNext' }
    expect(ruleToParts(rule)).toEqual({ field: 'Series Status', operator: 'is up next', value: null })
  })

  it('renders a has-gaps rule with no value', () => {
    const rule: Rule = { type: 'rule', field: 'seriesStatus', operator: 'hasGaps' }
    expect(ruleToParts(rule)).toEqual({ field: 'Series Status', operator: 'has gaps', value: null })
  })

  it('renders withinLast rules with a days suffix', () => {
    const rule: Rule = { type: 'rule', field: 'addedAt', operator: 'withinLast', value: 7 }
    expect(ruleToParts(rule)).toEqual({ field: 'Date Added', operator: 'within last', value: '7 days' })
  })

  it('renders moreThanAgo rules as a day age', () => {
    const rule: Rule = { type: 'rule', field: 'finishedAt', operator: 'moreThanAgo', value: 30 }
    expect(ruleToParts(rule)).toEqual({ field: 'Date Finished', operator: 'more than', value: '30 days ago' })
  })

  it('joins array values with commas', () => {
    const rule: Rule = { type: 'rule', field: 'author', operator: 'includesAny', value: ['Tolkien', 'Le Guin'] }
    expect(ruleToParts(rule)).toEqual({ field: 'Author', operator: 'includes any of', value: 'Tolkien, Le Guin' })
  })

  it('renders a range when valueTo is present', () => {
    const rule: Rule = { type: 'rule', field: 'pageCount', operator: 'between', value: 100, valueTo: 200 }
    expect(ruleToParts(rule)).toEqual({ field: 'Page Count', operator: 'between', value: '100 - 200' })
  })

  it('formats primary file size values as readable byte sizes', () => {
    const rule: Rule = { type: 'rule', field: 'fileSize', operator: 'between', value: 10_485_760, valueTo: 26_214_400 }
    expect(ruleToParts(rule)).toEqual({ field: 'File Size', operator: 'between', value: '10 MB - 25 MB' })
  })

  it('renders an empty value when a valued operator has no value', () => {
    const rule: Rule = { type: 'rule', field: 'title', operator: 'eq' }
    expect(ruleToParts(rule)).toEqual({ field: 'Title', operator: 'is', value: '' })
  })

  it('renders provider context for community rating rules', () => {
    const rule: Rule = { type: 'rule', field: 'communityRating', provider: 'amazon', operator: 'gte', value: 4.5 }
    expect(ruleToParts(rule)).toEqual({ field: 'Community Rating (Amazon)', operator: 'at least', value: '4.5' })
  })

  it('renders any-provider context for community rating rules', () => {
    const rule: Rule = { type: 'rule', field: 'communityRating', provider: 'any', operator: 'gte', value: 4.5 }
    expect(ruleToParts(rule)).toEqual({ field: 'Community Rating (Any provider)', operator: 'at least', value: '4.5' })
  })

  it('renders provider context for community review count rules', () => {
    const rule: Rule = { type: 'rule', field: 'communityRatingCount', provider: 'hardcover', operator: 'gte', value: 1000 }
    expect(ruleToParts(rule)).toEqual({ field: 'Community Review Count (Hardcover)', operator: 'at least', value: '1000' })
  })
})

describe('CAWPILE labels', () => {
  it('names each field in full outside the pickers and briefly under their CAWPILE heading', () => {
    expect(fieldLabel('cawpileScore')).toBe('CAWPILE score')
    expect(fieldLabel('cawpileKind')).toBe('CAWPILE kind')
    expect(fieldLabel('cawpileC')).toBe('CAWPILE Characters / Credibility')
    expect(sortFieldLabel('cawpileP')).toBe('CAWPILE Plot / Personal impact')
    expect(fieldLabel('cawpileP')).toBe(sortFieldLabel('cawpileP'))
    expect(cawpilePickerLabel('cawpileScore')).toBe('Score')
    expect(cawpilePickerLabel('cawpileKind')).toBe('Kind')
    expect(cawpilePickerLabel('cawpileA')).toBe('Atmosphere / Authenticity')
    expect(cawpilePickerLabel('cawpileW')).toBe('Writing')
  })

  it('reads a score rule with its one decimal and a range with both ends', () => {
    expect(ruleSentence({ type: 'rule', field: 'cawpileScore', operator: 'gte', value: 7 })).toBe('CAWPILE score at least 7.0')
    expect(ruleToParts({ type: 'rule', field: 'cawpileScore', operator: 'between', value: 7, valueTo: 8.9 })).toEqual({
      field: 'CAWPILE score',
      operator: 'between',
      value: '7.0 - 8.9',
    })
  })

  it('reads slot, kind and presence rules', () => {
    expect(ruleSentence({ type: 'rule', field: 'cawpileW', operator: 'gte', value: 9 })).toBe('CAWPILE Writing at least 9')
    expect(ruleSentence({ type: 'rule', field: 'cawpileP', operator: 'lte', value: 5 })).toBe('CAWPILE Plot / Personal impact at most 5')
    expect(ruleSentence({ type: 'rule', field: 'cawpileKind', operator: 'eq', value: 'nonfiction' })).toBe('CAWPILE kind is Non-fiction')
    expect(ruleSentence({ type: 'rule', field: 'cawpileScore', operator: 'isEmpty' })).toBe('CAWPILE score is empty')
    expect(filterValueLabel('cawpileKind', 'fiction')).toBe('Fiction')
  })
})

describe('first published labels', () => {
  it('names the original publication year apart from the published year in filters and sorts', () => {
    expect(fieldLabel('originalPublishedYear')).toBe('First published')
    expect(sortFieldLabel('originalPublishedYear')).toBe('First published')
    expect(fieldLabel('publishedYear')).not.toBe(fieldLabel('originalPublishedYear'))
  })
})
