import { BlobReader, BlobWriter, configure, TextReader, ZipWriter } from '@zip.js/zip.js'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { STORY_GUIDE_IMPORT_MAX_BYTES } from '@bookorbit/types'

import { droppedFiles, guidesIn } from './story-guide-picked-files'

async function zip(name: string, entries: Record<string, string | Blob>): Promise<File> {
  const writer = new ZipWriter(new BlobWriter('application/zip'))
  for (const [path, content] of Object.entries(entries)) {
    await writer.add(path, typeof content === 'string' ? new TextReader(content) : new BlobReader(content))
  }
  return new File([await (await writer.close()).arrayBuffer()], name)
}

const texts = async (guides: { read: () => Promise<Blob> }[]) => await Promise.all(guides.map(async (guide) => (await guide.read()).text()))

describe('guidesIn', () => {
  beforeAll(() => {
    configure({ useWebWorkers: false })
  })

  it('takes the guides out of a ZIP wherever they lie in it, and nothing else', async () => {
    const file = await zip('backup.zip', {
      'Emma.storyguide': 'one',
      'Shelf/Deep/Persuasion.StoryGuide': 'two',
      'skipped.txt': 'x',
      'cover.jpg': 'x',
      '__MACOSX/._Emma.storyguide': 'x',
      'Shelf/._Persuasion.storyguide': 'x',
    })
    const { guides, problems } = await guidesIn([file])
    expect(problems).toEqual([])
    expect(guides.map((guide) => guide.name)).toEqual(['Emma.storyguide', 'Persuasion.StoryGuide'])
    expect(await texts(guides)).toEqual(['one', 'two'])
  })

  it('knows a ZIP by what it is, not by its name', async () => {
    const renamed = await zip('backup.storyguide', { 'Emma.storyguide': 'one' })
    const { guides } = await guidesIn([renamed, new File(['two'], 'really.zip')])
    expect(guides.map((guide) => guide.name)).toEqual(['Emma.storyguide', 'really.zip'])
  })

  it('keeps single files that are something else, for the server to say so', async () => {
    const { guides, problems } = await guidesIn([new File(['jpg'], 'holiday.jpg'), new File([], 'empty.storyguide')])
    expect(problems).toEqual([])
    expect(await texts(guides)).toEqual(['jpg', ''])
  })

  it('tells what is wrong with a ZIP, and goes on with the rest', async () => {
    const whole = await zip('whole.zip', { 'Emma.storyguide': 'one' })
    const cut = new File([(await whole.arrayBuffer()).slice(0, 40)], 'cut.zip')
    const away = new File(['x'], 'away.storyguide')
    vi.spyOn(away, 'slice').mockImplementation(() => {
      throw new DOMException('gone', 'NotFoundError')
    })
    const { guides, problems } = await guidesIn([cut, await zip('photos.zip', { 'a.jpg': 'x' }), await zip('nothing.zip', {}), away, whole])
    expect(problems).toEqual([
      { kind: 'zip-damaged', name: 'cut.zip' },
      { kind: 'zip-empty', name: 'photos.zip' },
      { kind: 'zip-empty', name: 'nothing.zip' },
      { kind: 'unreadable', name: 'away.storyguide' },
    ])
    expect(guides.map((guide) => guide.name)).toEqual(['Emma.storyguide'])
  })

  it('sends only as much of a file that is too large as says so', async () => {
    const large = new Blob([new Uint8Array(STORY_GUIDE_IMPORT_MAX_BYTES + 5_000_000)])
    const { guides } = await guidesIn([new File([large], 'large.storyguide'), await zip('large.zip', { 'packed.storyguide': large })])
    const sizes = await Promise.all(guides.map(async (guide) => (await guide.read()).size))
    expect(sizes).toEqual([STORY_GUIDE_IMPORT_MAX_BYTES + 1, STORY_GUIDE_IMPORT_MAX_BYTES + 1])
  })

  it('fails on one damaged guide of a ZIP alone', async () => {
    const file = await zip('backup.zip', { 'a.storyguide': 'first'.repeat(200), 'b.storyguide': 'second' })
    const bytes = new Uint8Array(await file.arrayBuffer())
    bytes.fill(0xff, 45, 55)
    const { guides } = await guidesIn([new File([bytes], 'backup.zip')])
    await expect(guides[0]!.read()).rejects.toBeInstanceOf(Error)
    expect(await (await guides[1]!.read()).text()).toBe('second')
  })
})

describe('droppedFiles', () => {
  const fileEntry = (name: string) =>
    ({ isFile: true, isDirectory: false, name, file: (done: (file: File) => void) => done(new File(['x'], name)) }) as unknown as FileSystemEntry
  /** As Chrome gives them: some at a time, until there are none. */
  const folder = (name: string, ...children: FileSystemEntry[]) =>
    ({
      isFile: false,
      isDirectory: true,
      name,
      createReader: () => {
        const left = [...children]
        return { readEntries: (done: (some: FileSystemEntry[]) => void) => done(left.splice(0, 2)) }
      },
    }) as unknown as FileSystemEntry
  const drop = (...entries: FileSystemEntry[]) =>
    ({ items: entries.map((entry) => ({ kind: 'file', webkitGetAsEntry: () => entry })), files: [] }) as unknown as DataTransfer
  const names = async (transfer: DataTransfer) => (await droppedFiles(transfer)).map((file) => file.name)

  it('takes guides and ZIPs from folders, and whatever was dropped by itself', async () => {
    const shelf = folder(
      'Books',
      fileEntry('a.storyguide'),
      fileEntry('a.epub'),
      folder('More', fileEntry('b.zip'), fileEntry('b.pdf')),
      fileEntry('c.storyguide'),
    )
    expect(await names(drop(shelf, fileEntry('holiday.jpg')))).toEqual(['a.storyguide', 'b.zip', 'c.storyguide', 'holiday.jpg'])
  })

  it('does not follow folders without end', async () => {
    const endless: FileSystemEntry = folder('again', fileEntry('a.storyguide'))
    vi.spyOn(endless as FileSystemDirectoryEntry, 'createReader').mockImplementation(() => {
      const left = [fileEntry('a.storyguide'), endless]
      return { readEntries: (done: (some: FileSystemEntry[]) => void) => done(left.splice(0)) } as unknown as FileSystemDirectoryReader
    })
    expect((await names(drop(endless))).length).toBeLessThan(10)
  })

  it('falls back to the plain list of files', async () => {
    const files = [new File(['x'], 'a.storyguide')]
    expect(await droppedFiles({ items: [{ kind: 'file' }], files } as unknown as DataTransfer)).toEqual(files)
    expect(await droppedFiles({ items: [{ kind: 'string' }], files: [] } as unknown as DataTransfer)).toEqual([])
  })
})
