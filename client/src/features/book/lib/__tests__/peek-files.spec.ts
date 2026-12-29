import { describe, expect, it } from 'vitest'
import { defaultPeekFile, peekableFiles, peekLocation } from '../peek-files'

const file = (id: number, format: string | null, role: 'primary' | 'content' | 'supplement' = 'content') => ({ id, format, role })

describe('peekableFiles', () => {
  it('keeps the files the reader opens, in order, with the audiobook once', () => {
    const files = [file(1, 'm4b', 'primary'), file(2, 'epub'), file(3, 'mp3'), file(4, 'pdf'), file(5, 'CBZ')]

    expect(peekableFiles(files).map((f) => f.id)).toEqual([1, 2, 4, 5])
  })

  it('keeps a multi-track audiobook as its first track', () => {
    expect(peekableFiles([file(1, 'mp3'), file(2, 'mp3'), file(3, 'epub', 'primary')]).map((f) => f.id)).toEqual([1, 3])
  })

  it('drops files the reader cannot open or that have no format', () => {
    expect(peekableFiles([file(1, 'txt'), file(2, null), file(3, 'docx')])).toEqual([])
  })
})

describe('defaultPeekFile', () => {
  it('prefers the primary file', () => {
    expect(defaultPeekFile([file(1, 'pdf'), file(2, 'epub', 'primary')])?.id).toBe(2)
  })

  it('peeks the audiobook when it is the primary', () => {
    expect(defaultPeekFile(peekableFiles([file(1, 'm4b', 'primary'), file(2, 'epub')]))?.id).toBe(1)
  })

  it('falls back to the first file when the primary cannot be peeked', () => {
    const files = peekableFiles([file(1, 'txt', 'primary'), file(2, 'pdf'), file(3, 'epub')])

    expect(defaultPeekFile(files)?.id).toBe(2)
  })

  it('is null without files', () => {
    expect(defaultPeekFile([])).toBeNull()
  })
})

describe('peekLocation', () => {
  it('opens the reader in peek mode on that file', () => {
    expect(peekLocation(7, { id: 3, format: 'pdf' })).toEqual({
      name: 'reader',
      params: { bookId: 7, fileId: 3 },
      query: { format: 'pdf', mode: 'peek' },
    })
  })
})
