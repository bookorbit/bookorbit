import { beforeEach, describe, expect, it } from 'vitest'
import { activateI18nLocale } from '@/i18n'
import { lensLibrariesLabel } from './libraries-label'

const LIBRARIES = [
  { id: 1, name: 'Novels' },
  { id: 2, name: 'Audiobooks' },
  { id: 3, name: 'Comics' },
  { id: 4, name: 'Private' },
]

describe('lensLibrariesLabel', () => {
  beforeEach(() => {
    activateI18nLocale('en')
  })

  it('waits for the reader’s libraries', () => {
    expect(lensLibrariesLabel([1], [], [])).toBeNull()
  })

  it('says all libraries for no ids, and for exactly the libraries Statistics shows', () => {
    expect(lensLibrariesLabel([], LIBRARIES, [])).toEqual({ text: 'All libraries', title: null })
    expect(lensLibrariesLabel([1, 2, 3, 4], LIBRARIES, [])).toEqual({ text: 'All libraries', title: null })
    expect(lensLibrariesLabel([1, 2, 3], LIBRARIES, [4])).toEqual({ text: 'All libraries', title: null })
    expect(lensLibrariesLabel([], LIBRARIES, [4])).toEqual({ text: 'All libraries', title: null })
  })

  it('counts a library hidden from Statistics when it was asked for by id', () => {
    expect(lensLibrariesLabel([1, 2, 3, 4], LIBRARIES, [4])).toEqual({ text: '4 libraries', title: 'Novels, Audiobooks, Comics, and Private' })
  })

  it('names one or two libraries and counts more, naming them on hover', () => {
    expect(lensLibrariesLabel([2], LIBRARIES, [])).toEqual({ text: 'Audiobooks', title: null })
    expect(lensLibrariesLabel([3, 1], LIBRARIES, [])).toEqual({ text: 'Novels and Comics', title: null })
    expect(lensLibrariesLabel([1, 2, 3], LIBRARIES, [])).toEqual({ text: '3 libraries', title: 'Novels, Audiobooks, and Comics' })
  })

  it('leaves out libraries the reader cannot see, as the list does', () => {
    expect(lensLibrariesLabel([2, 99], LIBRARIES, [])).toEqual({ text: 'Audiobooks', title: null })
    expect(lensLibrariesLabel([99], LIBRARIES, [])).toEqual({ text: 'No libraries', title: null })
  })
})
