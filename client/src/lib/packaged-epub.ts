import type { ZipWriter } from '@zip.js/zip.js'

import { createUuid } from '@/lib/uuid'

type ZipModule = typeof import('@zip.js/zip.js')

const EPUB_TYPE = 'application/epub+zip'
const CONTAINER_PATH = 'META-INF/container.xml'
const EPUB_FOLDER_NAME = /\.epub$/i
/** What macOS browsers name the archive their file picker makes of an EPUB folder. */
const ZIPPED_EPUB_NAME = /\.epub\.zip$/i
/** Files and folders together. Also what ends the walk if a link inside the folder loops back on itself. */
const MAX_PARTS = 20_000
const STORED = 0
const DEFLATED = 8

/** The same folder must always give the same bytes, so no clock or time zone may reach the archive. */
const PART_DATE = new Date(1980, 0, 1)

/** `network` is the packing code itself failing to load, not anything about the book. */
export type PackagedEpubProblem = 'unreadable' | 'incomplete' | 'tooLarge' | 'network'

export class PackagedEpubError extends Error {
  constructor(
    readonly problem: PackagedEpubProblem,
    options?: ErrorOptions,
  ) {
    super(`EPUB could not be packed: ${problem}`, options)
    this.name = 'PackagedEpubError'
  }
}

/** Adds one file of the book to the archive and answers how many bytes it took there. */
type AddPart = (writer: ZipWriter<Blob>, path: string) => Promise<number>
type ReadParts = (zip: ZipModule) => Promise<Map<string, AddPart>>

/**
 * An EPUB that is not one readable file: a folder, which is how Apple Books keeps a book, or the .zip
 * a macOS file picker makes of that folder. Browsers list the folder as an ordinary file and then fail
 * its upload as if the connection had dropped.
 *
 * This stands in for the book in an upload list and holds no bytes, so it must be packed, never sent.
 */
export class PackagedEpub extends File {
  private constructor(
    name: string,
    lastModified: number,
    /** Tells two books of one name apart, which their size does for ordinary files. */
    readonly fingerprint: string,
    private readonly readParts: ReadParts,
  ) {
    super([], name, { type: EPUB_TYPE, lastModified })
  }

  static fromFolder(folder: FileSystemDirectoryEntry, listed: File | null = null): PackagedEpub {
    const fingerprint = listed ? `folder:${listed.lastModified}` : `folder:${createUuid()}`
    return new PackagedEpub(folder.name, listed?.lastModified ?? Date.now(), fingerprint, (zip) => folderParts(zip, folder))
  }

  static fromZip(file: File): PackagedEpub {
    return new PackagedEpub(file.name.replace(/\.zip$/i, ''), file.lastModified, `zip:${file.size}`, (zip) => zippedParts(zip, file))
  }

  /** The book as one real EPUB file. Rejects with a `PackagedEpubError` and nothing else. */
  async pack(maxBytes = Number.POSITIVE_INFINITY): Promise<File> {
    const zip = await import('@zip.js/zip.js').catch((cause: unknown) => {
      throw new PackagedEpubError('network', { cause })
    })
    try {
      const parts = await this.readParts(zip)
      if (!parts.has(CONTAINER_PATH)) throw new PackagedEpubError('incomplete')
      const blob = await writeEpub(zip, parts, maxBytes)
      return new File([blob], this.name, { type: EPUB_TYPE, lastModified: this.lastModified })
    } catch (error) {
      throw error instanceof PackagedEpubError ? error : new PackagedEpubError('unreadable', { cause: error })
    }
  }
}

/** Something listed for upload, with the real file once a `PackagedEpub` has been packed. */
export interface UploadableBook {
  file: File
  packed?: File
}

/** The size to show, or null while the book is still unpacked and has none. */
export function uploadableSize(item: UploadableBook): number | null {
  if (item.packed) return item.packed.size
  return item.file instanceof PackagedEpub ? null : item.file.size
}

/** Packs a book once and keeps the result, so a retry sends the bytes already made. */
export async function packForUpload(item: UploadableBook, maxBytes: number): Promise<File> {
  if (!(item.file instanceof PackagedEpub)) return item.file
  item.packed ??= await item.file.pack(maxBytes)
  return item.packed
}

/** Whether two picked files are the same one picked twice. */
export function isSamePick(a: File, b: File): boolean {
  if (a.name !== b.name) return false
  if (a instanceof PackagedEpub || b instanceof PackagedEpub) {
    return a instanceof PackagedEpub && b instanceof PackagedEpub && a.fingerprint === b.fingerprint
  }
  return a.size === b.size
}

export function isEpubFolder(entry: FileSystemEntry | null): entry is FileSystemDirectoryEntry {
  return entry !== null && entry.isDirectory && EPUB_FOLDER_NAME.test(entry.name)
}

/** Files chosen through an input. */
export function pickedBookFiles(files: Iterable<File>): File[] {
  return [...files].map((file) => (ZIPPED_EPUB_NAME.test(file.name) ? PackagedEpub.fromZip(file) : file))
}

/** Files carried by a drop. Call before the handler first awaits: the browser empties the transfer after that. */
export function droppedBookFiles(transfer: DataTransfer | null): File[] {
  if (!transfer) return []
  const dropped = [...(transfer.items ?? [])]
    .filter((item) => item.kind === 'file')
    .map((item) => ({ entry: item.webkitGetAsEntry?.() ?? null, file: item.getAsFile() }))
  if (!dropped.some(({ entry }) => isEpubFolder(entry))) return pickedBookFiles(transfer.files)
  return dropped.flatMap(({ entry, file }) => {
    if (isEpubFolder(entry)) return [PackagedEpub.fromFolder(entry, file)]
    return file ? pickedBookFiles([file]) : []
  })
}

/** What Finder and archivers leave beside a book's own files. */
function isClutter(name: string): boolean {
  return name === '__MACOSX' || name === '.DS_Store' || name.startsWith('._')
}

async function folderParts(zip: ZipModule, root: FileSystemDirectoryEntry): Promise<Map<string, AddPart>> {
  const parts = new Map<string, AddPart>()
  const folders = [{ folder: root, prefix: '' }]
  let seen = 0
  // Grows while it is walked: each folder adds the ones inside it.
  for (const { folder, prefix } of folders) {
    for (const child of await readFolder(folder)) {
      if (isClutter(child.name)) continue
      if (++seen > MAX_PARTS) throw new PackagedEpubError('unreadable')
      const path = `${prefix}${child.name}`
      if (child.isDirectory) {
        folders.push({ folder: child as FileSystemDirectoryEntry, prefix: `${path}/` })
      } else {
        const file = await new Promise<File>((resolve, reject) => (child as FileSystemFileEntry).file(resolve, reject))
        parts.set(path, async (writer, target) => (await writer.add(target, new zip.BlobReader(file))).compressedSize)
      }
    }
  }
  return parts
}

/** Browsers hand a folder over in batches and mark the end with an empty one. */
async function readFolder(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = folder.createReader()
  const children: FileSystemEntry[] = []
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (batch.length === 0) return children
    children.push(...batch)
    if (children.length > MAX_PARTS) throw new PackagedEpubError('unreadable')
  }
}

/** The archive's own compressed bytes are copied across, so nothing in it is ever inflated here. */
async function zippedParts(zip: ZipModule, file: File): Promise<Map<string, AddPart>> {
  const reader = new zip.ZipReader(new zip.BlobReader(file), { useWebWorkers: false, filenameEncoding: 'utf-8' })
  const entries = (await reader.getEntries()).filter((entry) => !entry.directory && !entry.filename.split('/').some(isClutter))
  if (entries.length > MAX_PARTS) throw new PackagedEpubError('unreadable')

  // The picker keeps the book's folder as the one folder at the top of the archive.
  const container = entries.find(({ filename }) => filename === CONTAINER_PATH || /^[^/]+\/META-INF\/container\.xml$/.test(filename))
  if (!container) throw new PackagedEpubError('incomplete')
  const root = container.filename.slice(0, -CONTAINER_PATH.length)

  const parts = new Map<string, AddPart>()
  for (const entry of entries) {
    if (!entry.filename.startsWith(root)) throw new PackagedEpubError('incomplete')
    const path = entry.filename.slice(root.length)
    if (entry.directory || entry.encrypted || parts.has(path) || (entry.compressionMethod !== STORED && entry.compressionMethod !== DEFLATED)) {
      throw new PackagedEpubError('unreadable')
    }
    parts.set(path, async (writer, target) => {
      const bytes = await entry.getData(new zip.BlobWriter(), { passThrough: true, useWebWorkers: false })
      const copy = await writer.add(target, new zip.BlobReader(bytes), {
        passThrough: true,
        compressionMethod: entry.compressionMethod,
        uncompressedSize: entry.uncompressedSize,
        crc32: entry.crc32,
      })
      return copy.compressedSize
    })
  }
  return parts
}

async function writeEpub(zip: ZipModule, parts: Map<string, AddPart>, maxBytes: number): Promise<Blob> {
  // An EPUB opens with its media type, stored bare at a fixed offset, so no entry may carry an extra field.
  const writer = new zip.ZipWriter(new zip.BlobWriter(EPUB_TYPE), {
    useWebWorkers: false,
    extendedTimestamp: false,
    dataDescriptor: false,
    lastModDate: PART_DATE,
  })
  await writer.add('mimetype', new zip.TextReader(EPUB_TYPE), { level: 0 })
  let written = 0
  for (const path of [...parts.keys()].sort(byArchiveOrder)) {
    if (path === 'mimetype') continue
    written += await parts.get(path)!(writer, path)
    if (written > maxBytes) throw new PackagedEpubError('tooLarge')
  }
  const blob = await writer.close()
  if (blob.size > maxBytes) throw new PackagedEpubError('tooLarge')
  return blob
}

/** Compared by code unit: a locale-aware order would change the bytes from one device to the next. */
function byArchiveOrder(a: string, b: string): number {
  const container = Number(b === CONTAINER_PATH) - Number(a === CONTAINER_PATH)
  if (container !== 0) return container
  return a < b ? -1 : a > b ? 1 : 0
}
