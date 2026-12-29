import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

import { dropOf, EPUB_FILES, folderEntry } from '@/lib/__tests__/helpers/epub-folder'
import { PackagedEpub, PackagedEpubError } from '@/lib/packaged-epub'
import { pickedFromDrop, pickedFromInput, restoreZippedEpubs } from '../requestUploadFiles'

const packed = new File([new Uint8Array(64)], 'Dune.epub')
let pack: MockInstance<PackagedEpub['pack']>

beforeEach(() => {
  pack = vi.spyOn(PackagedEpub.prototype, 'pack').mockReset().mockResolvedValue(packed)
})

afterEach(() => pack.mockRestore())

describe('pickedFromDrop', () => {
  it('sends an EPUB folder as one book instead of its loose parts', async () => {
    const picked = await pickedFromDrop(dropOf(folderEntry('Dune.epub')))

    expect(picked).toEqual({ files: [{ file: packed, path: 'Dune.epub' }], unreadable: [] })
  })

  it('finds an EPUB folder inside a dropped folder, and still walks the rest', async () => {
    const parts = Object.fromEntries(Object.entries(EPUB_FILES).map(([path, content]) => [`Dune.epub/${path}`, content]))
    const picked = await pickedFromDrop(dropOf(folderEntry('Release', { ...parts, 'cover.jpg': 'x', 'extras/map.pdf': 'x' })))

    expect(picked.files.map(({ path }) => path).sort()).toEqual(['Release/Dune.epub', 'Release/cover.jpg', 'Release/extras/map.pdf'])
    expect(picked.files.find(({ path }) => path === 'Release/Dune.epub')!.file).toBe(packed)
  })

  it('walks a release folder that is only named like an EPUB', async () => {
    pack.mockRejectedValue(new PackagedEpubError('incomplete'))

    const picked = await pickedFromDrop(dropOf(folderEntry('Herbert - Dune.epub', { 'Dune.epub': 'PK', 'info.nfo': 'x' })))

    expect(picked.files.map(({ path }) => path)).toEqual(['Herbert - Dune.epub/Dune.epub', 'Herbert - Dune.epub/info.nfo'])
    expect(picked.unreadable).toEqual([])
  })

  it('names an EPUB folder it could not read, and never sends the parts it could', async () => {
    pack.mockRejectedValue(new PackagedEpubError('unreadable'))

    const picked = await pickedFromDrop(dropOf(folderEntry('Dune.epub'), new File(['x'], 'Emma.epub')))

    expect(picked.files.map(({ path }) => path)).toEqual(['Emma.epub'])
    expect(picked.unreadable).toEqual(['Dune.epub'])
  })

  it('takes a drop from a browser that lists files alone', async () => {
    const emma = new File(['x'], 'Emma.epub')

    expect(await pickedFromDrop({ items: [], files: [emma] } as unknown as DataTransfer)).toEqual({
      files: [{ file: emma, path: 'Emma.epub' }],
      unreadable: [],
    })
  })
})

describe('restoreZippedEpubs', () => {
  it('turns the .zip a file picker makes back into the book', async () => {
    const restored = await restoreZippedEpubs(pickedFromInput([new File(['x'], 'Dune.epub.zip')]))

    expect(restored).toEqual([{ file: packed, path: 'Dune.epub' }])
  })

  it('leaves an archive that holds something else for the import to open', async () => {
    pack.mockRejectedValue(new PackagedEpubError('incomplete'))
    const picked = pickedFromInput([new File(['x'], 'Dune.epub.zip'), new File(['x'], 'Release.zip')])

    expect(await restoreZippedEpubs(picked)).toEqual(picked)
    expect(pack).toHaveBeenCalledTimes(1)
  })
})
