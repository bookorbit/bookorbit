import type { Entry, FileEntry } from '@zip.js/zip.js'
import { STORY_GUIDE_FILE_EXTENSION, STORY_GUIDE_IMPORT_MAX_BYTES } from '@bookorbit/types'

/** A guide to be sent, read when its turn comes: a ZIP of a thousand never sits in memory. */
export interface PickedGuide {
  name: string
  read: () => Promise<Blob>
}

/** What was picked and gives no guide. */
export interface PickedProblem {
  kind: 'zip-empty' | 'zip-damaged' | 'unreadable'
  name: string
}

const MAX_DEPTH = 8
const MAX_FILES = 20_000
/** One byte more than an import takes tells the server that a file is too large, without sending all of it. */
const SEND_MAX = STORY_GUIDE_IMPORT_MAX_BYTES + 1

const isGuideName = (name: string) => name.toLowerCase().endsWith(STORY_GUIDE_FILE_EXTENSION)
const isZipName = (name: string) => name.toLowerCase().endsWith('.zip')

/**
 * The files of a drop, and the guides and ZIPs in its folders, where anything else can lie beside them.
 * Browsers only tell what was dropped in the event's own turn, so it has to be called there.
 */
export function droppedFiles(transfer: DataTransfer): Promise<File[]> {
  const entries = [...transfer.items].flatMap((item) => (item.kind === 'file' ? (item.webkitGetAsEntry?.() ?? []) : []))
  if (entries.length === 0) return Promise.resolve([...transfer.files])
  const found: File[] = []
  const walk = async (entry: FileSystemEntry, depth: number): Promise<void> => {
    if (found.length >= MAX_FILES || depth > MAX_DEPTH) return
    if (entry.isFile) {
      if (depth > 0 && !isGuideName(entry.name) && !isZipName(entry.name)) return
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)))
      if (file) found.push(file)
      return
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])))
      if (some.length === 0) return
      for (const child of some) await walk(child, depth + 1)
    }
  }
  return entries.reduce((before, entry) => before.then(() => walk(entry, 0)), Promise.resolve()).then(() => found)
}

async function isZip(file: File): Promise<boolean> {
  const start = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  // "PK", then a file's header or, in an empty one, the end.
  return start[0] === 0x50 && start[1] === 0x4b && ((start[2] === 3 && start[3] === 4) || (start[2] === 5 && start[3] === 6))
}

function isGuideEntry(entry: Entry): entry is FileEntry {
  // A Mac adds a hidden twin of each file.
  return !entry.directory && isGuideName(entry.filename) && !/(^|\/)(__MACOSX\/|\._)/.test(entry.filename)
}

/** Unpacks one guide, and of one that is too large only as much as says so. */
async function unpack(entry: FileEntry): Promise<Blob> {
  const parts: BlobPart[] = []
  let size = 0
  const enough = new Error('enough')
  const target = new WritableStream<Uint8Array>({
    write(chunk) {
      parts.push(chunk.slice())
      size += chunk.byteLength
      if (size >= SEND_MAX) throw enough
    },
  })
  try {
    await entry.getData(target)
  } catch (reason) {
    if (size < SEND_MAX) throw reason
  }
  return new Blob(parts).slice(0, SEND_MAX)
}

async function guidesInZip(file: File): Promise<PickedGuide[]> {
  const { BlobReader, ZipReader, configure } = await import('@zip.js/zip.js')
  // Guides are small, and a worker would need a looser content policy.
  configure({ useWebWorkers: false })
  const entries = await new ZipReader(new BlobReader(file)).getEntries()
  return entries.filter(isGuideEntry).map((entry) => ({ name: entry.filename.split('/').pop()!, read: () => unpack(entry) }))
}

/**
 * The guides in what was picked, with those in ZIPs. A single file that is something else is kept as
 * well, so that the server's list says what is wrong with it like with any other.
 */
export async function guidesIn(files: readonly File[]): Promise<{ guides: PickedGuide[]; problems: PickedProblem[] }> {
  const guides: PickedGuide[] = []
  const problems: PickedProblem[] = []
  for (const file of files) {
    const { name } = file
    let zip: boolean
    try {
      zip = await isZip(file)
    } catch {
      problems.push({ kind: 'unreadable', name })
      continue
    }
    if (!zip) {
      guides.push({ name, read: async () => new Blob([await file.slice(0, SEND_MAX).arrayBuffer()]) })
      continue
    }
    try {
      const inside = await guidesInZip(file)
      if (inside.length === 0) problems.push({ kind: 'zip-empty', name })
      guides.push(...inside)
    } catch {
      problems.push({ kind: 'zip-damaged', name })
    }
  }
  return { guides, problems }
}
