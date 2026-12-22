// @vitest-environment node
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  droppedBookFiles,
  isSamePick,
  PackagedEpub,
  PackagedEpubError,
  packForUpload,
  pickedBookFiles,
  uploadableSize,
  type UploadableBook,
} from '../packaged-epub'
import { CONTAINER_XML, dropOf, EPUB_FILES, folderEntry, unreadableFile } from './helpers/epub-folder'

async function contents(file: Blob): Promise<Record<string, string>> {
  const reader = new ZipReader(new BlobReader(file), { checkSignature: true, useWebWorkers: false })
  const found: Record<string, string> = {}
  for (const entry of await reader.getEntries()) {
    if (!entry.directory) found[entry.filename] = await entry.getData(new TextWriter())
  }
  return found
}

async function zipOf(name: string, files: Record<string, string>, options: { password?: string } = {}): Promise<File> {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, ...options })
  for (const [path, content] of Object.entries(files)) await writer.add(path, path.endsWith('/') ? undefined : new TextReader(content))
  return new File([await writer.close()], name)
}

function under(root: string, files: Record<string, string> = EPUB_FILES): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([path, content]) => [`${root}/${path}`, content]))
}

async function problemOf(packing: Promise<unknown>): Promise<string> {
  const error = await packing.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(PackagedEpubError)
  return (error as PackagedEpubError).problem
}

const EXPECTED = { ...EPUB_FILES, mimetype: 'application/epub+zip' }

afterEach(() => {
  vi.doUnmock('@zip.js/zip.js')
  vi.resetModules()
})

describe('packing an EPUB folder', () => {
  it('makes one EPUB holding every file of the folder', async () => {
    const packed = await PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack()

    expect(packed.name).toBe('Dune.epub')
    expect(packed.type).toBe('application/epub+zip')
    expect(await contents(packed)).toEqual(EXPECTED)
  })

  it('opens with the bare media type at the offset readers look for it', async () => {
    const bytes = new Uint8Array(await (await PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack()).arrayBuffer())
    const header = new DataView(bytes.buffer)

    expect(header.getUint32(0, true)).toBe(0x04034b50)
    expect(header.getUint16(6, true)).toBe(0)
    expect(header.getUint16(8, true)).toBe(0)
    expect(header.getUint16(28, true)).toBe(0)
    expect(new TextDecoder().decode(bytes.subarray(30, 58))).toBe('mimetypeapplication/epub+zip')
  })

  it('adds the media type a folder has lost', async () => {
    const { mimetype: _, ...rest } = EPUB_FILES

    expect(await contents(await PackagedEpub.fromFolder(folderEntry('Dune.epub', rest)).pack())).toEqual(EXPECTED)
  })

  it('reads every batch the browser hands a folder over in', async () => {
    const pages = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`OEBPS/page-${index}.xhtml`, `page ${index}`]))
    const packed = await PackagedEpub.fromFolder(folderEntry('Dune.epub', { ...EPUB_FILES, ...pages }, { batch: 100 })).pack()

    expect(Object.keys(await contents(packed))).toHaveLength(Object.keys(EPUB_FILES).length + 250)
  })

  it('leaves out what macOS keeps beside the book, and nothing else', async () => {
    const packed = await PackagedEpub.fromFolder(
      folderEntry('Dune.epub', { ...EPUB_FILES, '.DS_Store': 'x', 'OEBPS/._content.opf': 'x', '__MACOSX/a': 'x', 'iTunesMetadata.plist': 'kept' }),
    ).pack()

    expect(await contents(packed)).toEqual({ ...EXPECTED, 'iTunesMetadata.plist': 'kept' })
  })

  it('keeps names that are not ASCII exactly as they are', async () => {
    const names = ['OEBPS/첫 장.xhtml', 'OEBPS/cafe\u0301.xhtml', 'OEBPS/100% #1.xhtml']
    const packed = await PackagedEpub.fromFolder(folderEntry('Dune.epub', { ...EPUB_FILES, ...Object.fromEntries(names.map((n) => [n, n])) })).pack()

    expect(Object.keys(await contents(packed))).toEqual(expect.arrayContaining(names))
  })

  it('keeps an empty file', async () => {
    const packed = await PackagedEpub.fromFolder(folderEntry('Dune.epub', { ...EPUB_FILES, 'OEBPS/empty.css': '' })).pack()

    expect((await contents(packed))['OEBPS/empty.css']).toBe('')
  })

  it('gives the same bytes for the same folder, whatever order and dates the browser reports', async () => {
    const reversed = Object.fromEntries(
      Object.entries(EPUB_FILES)
        .reverse()
        .map(([path, content]) => [path, new File([content], path.split('/').pop()!, { lastModified: 1 })]),
    )
    const first = await (await PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack()).arrayBuffer()
    const second = await (await PackagedEpub.fromFolder(folderEntry('Dune.epub', reversed)).pack()).arrayBuffer()

    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true)
  })

  it('says a folder without a container is not a complete EPUB', async () => {
    expect(await problemOf(PackagedEpub.fromFolder(folderEntry('Notes.epub', { 'a.txt': 'a' })).pack())).toBe('incomplete')
    expect(await problemOf(PackagedEpub.fromFolder(folderEntry('Empty.epub', {})).pack())).toBe('incomplete')
  })

  it.each([
    ['its listing fails', folderEntry('Dune.epub', EPUB_FILES, { failListing: true })],
    ['a file cannot be opened', folderEntry('Dune.epub', EPUB_FILES, { failOpening: 'content.opf' })],
    ['a file cannot be read', folderEntry('Dune.epub', { ...EPUB_FILES, 'OEBPS/cover.jpg': unreadableFile('cover.jpg') })],
  ])('refuses the whole book when %s, rather than sending part of it', async (_, folder) => {
    expect(await problemOf(PackagedEpub.fromFolder(folder).pack())).toBe('unreadable')
  })

  it('stops at a folder that never ends', async () => {
    const loop = folderEntry('Loop.epub', { 'x/y': 'y' })
    const endless = { ...loop, createReader: () => ({ read: false, readEntries(resolve: (batch: unknown[]) => void) { resolve(this.read ? [] : [endless]); this.read = true } }) } // prettier-ignore

    expect(await problemOf(PackagedEpub.fromFolder(endless as unknown as FileSystemDirectoryEntry).pack())).toBe('unreadable')
  })

  it('stops once the book passes the limit, and takes one that just fits', async () => {
    const { size } = await PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack()

    expect((await PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack(size)).size).toBe(size)
    expect(await problemOf(PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack(size - 1))).toBe('tooLarge')
    expect(await problemOf(PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack(1))).toBe('tooLarge')
  })

  it('reports a connection problem when the packing code cannot be loaded', async () => {
    vi.resetModules()
    vi.doMock('@zip.js/zip.js', () => {
      throw new Error('chunk is gone')
    })
    const fresh = await import('../packaged-epub')

    await expect(fresh.PackagedEpub.fromFolder(folderEntry('Dune.epub')).pack()).rejects.toMatchObject({ problem: 'network' })
  })
})

describe('restoring the .zip a file picker makes of an EPUB folder', () => {
  it('lifts the book out of the folder and drops the macOS copies', async () => {
    const zip = await zipOf('Dune.epub.zip', {
      'Dune.epub/': '',
      ...under('Dune.epub'),
      '__MACOSX/Dune.epub/._mimetype': 'x',
      '__MACOSX/Dune.epub/META-INF/._container.xml': 'x',
    })
    const packed = await PackagedEpub.fromZip(zip).pack()

    expect(packed.name).toBe('Dune.epub')
    expect(await contents(packed)).toEqual(EXPECTED)
  })

  it('takes a book kept at the top of the archive', async () => {
    expect(await contents(await PackagedEpub.fromZip(await zipOf('Dune.epub.zip', EPUB_FILES)).pack())).toEqual(EXPECTED)
  })

  it('keeps names that are not ASCII', async () => {
    const zip = await zipOf('책.epub.zip', { ...under('책.epub'), '책.epub/OEBPS/첫 장.xhtml': 'x' })
    const packed = await PackagedEpub.fromZip(zip).pack()

    expect(packed.name).toBe('책.epub')
    expect((await contents(packed))['OEBPS/첫 장.xhtml']).toBe('x')
  })

  it.each([
    ['an EPUB that is already one file', { 'Dune.epub': 'PK' }],
    ['two books', { ...under('Dune.epub'), ...under('Emma.epub') }],
    ['a loose file beside the book', { ...under('Dune.epub'), 'notes.txt': 'x' }],
  ])('does not mistake %s for one EPUB folder', async (_, files) => {
    expect(await problemOf(PackagedEpub.fromZip(await zipOf('Dune.epub.zip', files)).pack())).toBe('incomplete')
  })

  it('cannot read an archive that is locked or not an archive', async () => {
    expect(await problemOf(PackagedEpub.fromZip(await zipOf('Dune.epub.zip', under('Dune.epub'), { password: 'x' })).pack())).toBe('unreadable')
    expect(await problemOf(PackagedEpub.fromZip(new File(['not a zip'], 'Dune.epub.zip')).pack())).toBe('unreadable')
    expect(await problemOf(PackagedEpub.fromZip(new File([], 'Dune.epub.zip')).pack())).toBe('unreadable')
  })
})

describe('taking files from a drop or an input', () => {
  const dune = new File(['PK'], 'Dune.epub')
  const notes = new File(['x'], 'notes.docx')

  it('hands ordinary files over untouched', () => {
    expect(droppedBookFiles(dropOf(dune, notes))).toEqual([dune, notes])
    expect(droppedBookFiles(dropOf(dune, notes))[0]).toBe(dune)
    expect(pickedBookFiles([dune, notes])[1]).toBe(notes)
  })

  it('copes with a drop that carries nothing, or lists files alone', () => {
    expect(droppedBookFiles(null)).toEqual([])
    expect(droppedBookFiles({ files: [] } as unknown as DataTransfer)).toEqual([])
    expect(droppedBookFiles({ files: [dune] } as unknown as DataTransfer)).toEqual([dune])
  })

  it('takes an EPUB folder as a book among the files beside it, in the order dropped', async () => {
    const files = droppedBookFiles(dropOf(notes, folderEntry('Emma.EPUB'), dune))

    expect(files.map((file) => file.name)).toEqual(['notes.docx', 'Emma.EPUB', 'Dune.epub'])
    expect(files.map((file) => file instanceof PackagedEpub)).toEqual([false, true, false])
    expect(await contents(await (files[1] as PackagedEpub).pack())).toEqual(EXPECTED)
  })

  it('leaves any other folder to be refused as before', () => {
    const files = droppedBookFiles(dropOf(folderEntry('Books'), folderEntry('Emma.epub')))

    expect(files.map((file) => file instanceof PackagedEpub)).toEqual([false, true])
    expect(files[0]!.name).toBe('Books')
  })

  it('recognises the .zip a picker makes, picked or dropped, and no other archive', () => {
    const zipped = new File(['x'], 'Dune.epub.zip')
    const archive = new File(['x'], 'Dune.zip')

    expect(pickedBookFiles([zipped, archive]).map((file) => [file.name, file instanceof PackagedEpub])).toEqual([
      ['Dune.epub', true],
      ['Dune.zip', false],
    ])
    expect(droppedBookFiles(dropOf(zipped, folderEntry('Emma.epub'))).every((file) => file instanceof PackagedEpub)).toBe(true)
  })

  it('takes a folder the browser lists no file for', () => {
    const folder = folderEntry('Emma.epub')
    const transfer = { files: [], items: [{ kind: 'file', webkitGetAsEntry: () => folder, getAsFile: () => null }] } as unknown as DataTransfer

    expect(droppedBookFiles(transfer).map((file) => file.name)).toEqual(['Emma.epub'])
  })
})

describe('listing a book for upload', () => {
  const [first, again] = [droppedBookFiles(dropOf(folderEntry('Dune.epub')))[0]!, droppedBookFiles(dropOf(folderEntry('Dune.epub')))[0]!]

  it('tells the same pick from a different one of the same name', () => {
    const other = PackagedEpub.fromFolder(folderEntry('Dune.epub'), new File([], 'Dune.epub', { lastModified: 5 }))

    expect(isSamePick(first, again)).toBe(true)
    expect(isSamePick(first, other)).toBe(false)
    expect(isSamePick(first, new File([], 'Dune.epub'))).toBe(false)
    expect(isSamePick(new File(['ab'], 'Dune.epub'), new File(['cd'], 'Dune.epub'))).toBe(true)
    expect(isSamePick(new File(['ab'], 'Dune.epub'), new File(['abc'], 'Dune.epub'))).toBe(false)
  })

  it('packs once, and only what needs it', async () => {
    const item: UploadableBook = { file: PackagedEpub.fromFolder(folderEntry('Dune.epub')) }
    expect(uploadableSize(item)).toBeNull()

    const packed = await packForUpload(item, 1_000_000)
    expect(await packForUpload(item, 1_000_000)).toBe(packed)
    expect(uploadableSize(item)).toBe(packed.size)

    const plain = new File(['abc'], 'Dune.epub')
    expect(await packForUpload({ file: plain }, 1)).toBe(plain)
    expect(uploadableSize({ file: plain })).toBe(3)
  })

  it('tries again after a book could not be read', async () => {
    const options = { failListing: true }
    const item: UploadableBook = { file: PackagedEpub.fromFolder(folderEntry('Dune.epub', EPUB_FILES, options)) }
    await expect(packForUpload(item, 1_000_000)).rejects.toThrow(PackagedEpubError)

    options.failListing = false
    expect((await contents(await packForUpload(item, 1_000_000)))['META-INF/container.xml']).toBe(CONTAINER_XML)
  })
})
