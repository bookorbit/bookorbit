import { describe, expect, it } from 'vitest'
import type { AnnotationImportBook, AnnotationImportCandidate, AnnotationImportCheck } from '@bookorbit/types'
import { importRowOrder, initialChoice, resolveImportRow, summarizeImport } from '../import-review'

const DUNE: AnnotationImportCandidate = { bookId: 1, title: 'Dune', author: 'Frank Herbert', year: 1965, format: 'epub' }
const EMMA: AnnotationImportCandidate = { bookId: 2, title: 'Emma', author: 'Jane Austen', year: 1815, format: 'epub' }

function entry(match: AnnotationImportBook['match'], count = 4, candidates = match === 'none' ? [] : [DUNE]): AnnotationImportBook {
  const row = { chapter: null, text: 'Fear is the mind-killer.', note: null, color: null, style: null, cfi: null, highlightedAt: null }
  return { title: 'Dune', author: null, isbn: null, match, candidates, rows: Array.from({ length: count }, () => row) }
}

function check(values: Partial<AnnotationImportCheck> = {}): AnnotationImportCheck {
  return { bookId: 1, format: 'epub', searchable: true, added: 4, present: 0, deleted: 0, addedPlaced: 4, deletedPlaced: 0, ...values }
}

describe('initialChoice', () => {
  it('takes a match and never guesses between equals', () => {
    expect(initialChoice(entry('isbn'))).toEqual(DUNE)
    expect(initialChoice(entry('title'))).toEqual(DUNE)
    expect(initialChoice(entry('several', 4, [DUNE, EMMA]))).toBeNull()
    expect(initialChoice(entry('none'))).toBeNull()
  })
})

describe('resolveImportRow', () => {
  const status = (choice: Parameters<typeof resolveImportRow>[2], result: AnnotationImportCheck | null, restore = false) =>
    resolveImportRow(0, entry('title'), choice, result, restore).status

  it('names what each entry waits for', () => {
    expect(status(null, null)).toBe('need')
    expect(status('skip', check())).toBe('skip')
    expect(status(DUNE, null)).toBe('pending')
    expect(status(DUNE, check())).toBe('ready')
    expect(status(DUNE, check({ added: 0, present: 4, addedPlaced: 0 }))).toBe('none')
  })

  it('asks for a look when most highlights are not in the book, or its text cannot be searched', () => {
    expect(status(DUNE, check({ addedPlaced: 1 }))).toBe('check')
    expect(status(DUNE, check({ addedPlaced: 2 }))).toBe('ready')
    expect(status(DUNE, check({ format: 'pdf', searchable: false, addedPlaced: 0 }))).toBe('check')
  })

  it('counts deleted highlights only when they are brought back', () => {
    const onlyDeleted = check({ added: 0, addedPlaced: 0, deleted: 4, deletedPlaced: 3 })

    expect(resolveImportRow(0, entry('title'), DUNE, onlyDeleted, false)).toMatchObject({ status: 'none', fresh: 0, found: 0 })
    expect(resolveImportRow(0, entry('title'), DUNE, onlyDeleted, true)).toMatchObject({ status: 'ready', fresh: 4, found: 3 })
  })
})

describe('importRowOrder', () => {
  it('puts open questions first, then the books that gain the most', () => {
    const rows = [
      resolveImportRow(0, entry('title'), DUNE, check({ added: 0, addedPlaced: 0, present: 4 }), false),
      resolveImportRow(1, entry('title'), DUNE, check({ added: 2, addedPlaced: 2 }), false),
      resolveImportRow(2, entry('title', 9), DUNE, check({ added: 9, addedPlaced: 9 }), false),
      resolveImportRow(3, entry('title'), DUNE, check({ addedPlaced: 0 }), false),
      resolveImportRow(4, entry('none'), null, null, false),
    ]

    expect(importRowOrder(rows)).toEqual([4, 3, 2, 1, 0])
  })
})

describe('summarizeImport', () => {
  it('adds up what will be imported and what stays behind', () => {
    const rows = [
      resolveImportRow(0, entry('title'), DUNE, check({ addedPlaced: 3 }), false),
      resolveImportRow(1, entry('title'), EMMA, check({ bookId: 2, added: 0, addedPlaced: 0, present: 4 }), false),
      resolveImportRow(2, entry('none'), null, null, false),
      resolveImportRow(3, entry('title'), 'skip', check(), false),
    ]

    expect(summarizeImport(rows)).toEqual({ highlights: 4, books: 1, withoutPlace: 1, withoutMatch: 1 })
  })
})
