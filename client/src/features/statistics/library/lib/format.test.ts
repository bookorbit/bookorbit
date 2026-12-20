import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@/i18n'
import { formatFileFormat, formatSignedCount, formatStorage, storageParts } from './format'

const MB = 1024 ** 2
const GB = 1024 ** 3

describe('library stats formatters', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
  })

  it('writes storage with the digits the cards use', () => {
    expect(formatStorage(840 * MB)).toBe('840 MB')
    expect(formatStorage(1.54 * MB)).toBe('1.5 MB')
    expect(formatStorage(6.9 * GB)).toBe('6.90 GB')
    expect(formatStorage(10.83 * GB)).toBe('10.8 GB')
    expect(formatStorage(214.4 * GB)).toBe('214 GB')
    expect(formatStorage(0)).toBe('0 MB')
    expect(formatStorage(300)).toBe('0.0 MB')
  })

  it('splits storage into its number and its unit', () => {
    expect(storageParts(10.83 * GB)).toEqual([
      { text: '10.8', unit: false },
      { text: 'GB', unit: true },
    ])
  })

  it('upper-cases a stored format and signs a count', () => {
    expect(formatFileFormat('epub')).toBe('EPUB')
    expect(formatFileFormat(null)).toBe('')
    expect(formatSignedCount(512)).toBe('+512')
  })
})
