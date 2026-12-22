export const CONTAINER_XML = '<container/>'

/** The files of a small but complete EPUB, as Apple Books keeps them in a folder. */
export const EPUB_FILES: Record<string, string> = {
  mimetype: 'application/epub+zip\n',
  'META-INF/container.xml': CONTAINER_XML,
  'OEBPS/content.opf': '<package/>',
  'OEBPS/text/chapter 1.xhtml': '<html/>'.repeat(200),
}

type Tree = { [name: string]: Tree | File }

export interface FolderOptions {
  /** How many children each read hands over; browsers stop at a hundred. */
  batch?: number
  failListing?: boolean
  failOpening?: string
}

function treeOf(files: Record<string, string | File>): Tree {
  const root: Tree = {}
  for (const [path, content] of Object.entries(files)) {
    const names = path.split('/')
    const leaf = names.pop()!
    let folder = root
    for (const name of names) folder = (folder[name] ??= {}) as Tree
    folder[leaf] = typeof content === 'string' ? new File([content], leaf) : content
  }
  return root
}

function entryOf(name: string, node: Tree | File, parent: string, options: FolderOptions): FileSystemEntry {
  const fullPath = `${parent}/${name}`
  if (node instanceof File) {
    return {
      name,
      fullPath,
      isFile: true,
      isDirectory: false,
      file: (resolve: (file: File) => void, reject: (error: unknown) => void) =>
        options.failOpening === name ? reject(new DOMException('gone', 'NotFoundError')) : resolve(node),
    } as unknown as FileSystemEntry
  }
  return {
    name,
    fullPath,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      const children = Object.entries(node).map(([child, value]) => entryOf(child, value, fullPath, options))
      return {
        readEntries: (resolve: (batch: FileSystemEntry[]) => void, reject: (error: unknown) => void) =>
          options.failListing ? reject(new DOMException('denied', 'NotReadableError')) : resolve(children.splice(0, options.batch ?? 100)),
      }
    },
  } as unknown as FileSystemEntry
}

export function folderEntry(name: string, files: Record<string, string | File> = EPUB_FILES, options: FolderOptions = {}): FileSystemDirectoryEntry {
  return entryOf(name, treeOf(files), '', options) as FileSystemDirectoryEntry
}

export function fileEntry(file: File): FileSystemEntry {
  return entryOf(file.name, file, '', {})
}

/** A file the browser lists but cannot open, as a folder or a file without permission is. */
export function unreadableFile(name: string, size = 160): File {
  const file = new File([new Uint8Array(size)], name)
  const fail = () => Promise.reject(new DOMException('unreadable', 'NotReadableError'))
  const broken = { size, arrayBuffer: fail, stream: () => new ReadableStream({ start: (controller) => controller.error(new Error('unreadable')) }) }
  Object.defineProperties(file, { arrayBuffer: { value: fail }, slice: { value: () => broken }, stream: { value: broken.stream } })
  return file
}

/** A drop, whose folders come with the file a browser lists for each. */
export function dropOf(...dropped: (File | FileSystemDirectoryEntry)[]): DataTransfer {
  const listed = dropped.map((entry) => ({
    entry: entry instanceof File ? fileEntry(entry) : entry,
    file: entry instanceof File ? entry : new File([new Uint8Array(160)], entry.name, { lastModified: 1_700_000_000_000 }),
  }))
  return {
    files: listed.map(({ file }) => file),
    items: listed.map(({ entry, file }) => ({ kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => file })),
  } as unknown as DataTransfer
}
