import { BOOK_REQUEST_UPLOAD_MAX_FILES } from '@bookorbit/types'

import { isEpubFolder, PackagedEpub, PackagedEpubError, pickedBookFiles } from '@/lib/packaged-epub'

/** A file someone handed the request, with the path it had inside whatever was picked. */
export interface PickedUploadFile {
  file: File
  /** `/` separated; just the name for a loose file, `Folder/CD 1/01.mp3` for a dropped folder. */
  path: string
}

export interface PickedUpload {
  files: PickedUploadFile[]
  /** EPUB folders the browser could not read all of. No part of them is in `files`. */
  unreadable: string[]
}

/** How deep a dropped folder is read. The import reads four levels below the release. */
const MAX_DROP_DEPTH = 6

/** Files picked through an input, which keep their folder only when a folder was picked. */
export function pickedFromInput(list: FileList | File[]): PickedUploadFile[] {
  return [...list].map((file) => ({ file, path: file.webkitRelativePath || file.name }))
}

/**
 * Each .zip a file picker made of an EPUB folder, turned back into that EPUB. Any other archive stays
 * as it is, since the import opens those itself.
 */
export async function restoreZippedEpubs(picked: PickedUploadFile[]): Promise<PickedUploadFile[]> {
  const restored: PickedUploadFile[] = []
  for (const entry of picked) {
    const [book] = pickedBookFiles([entry.file])
    const file = book instanceof PackagedEpub ? await book.pack().catch(() => null) : null
    restored.push(file ? { file, path: entry.path.replace(/\.zip$/i, '') } : entry)
  }
  return restored
}

/**
 * Everything a drop carried, folders walked, except that an EPUB folder is one book. Bounded one past
 * the upload limit, so a drop that is too large is still recognised as too large without walking a
 * whole disk to say so.
 */
export async function pickedFromDrop(transfer: DataTransfer): Promise<PickedUpload> {
  const entries = [...transfer.items]
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null)
  if (entries.length === 0) return { files: await restoreZippedEpubs(pickedFromInput(transfer.files)), unreadable: [] }

  const found: PickedUploadFile[] = []
  const unreadable: string[] = []
  const limit = BOOK_REQUEST_UPLOAD_MAX_FILES + 1
  const walk = async (entry: FileSystemEntry, depth: number): Promise<void> => {
    if (found.length >= limit || depth > MAX_DROP_DEPTH) return
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)))
      if (file) found.push({ file, path: entry.fullPath.replace(/^\/+/, '') || file.name })
      return
    }
    if (!entry.isDirectory) return
    if (isEpubFolder(entry)) {
      try {
        found.push({ file: await PackagedEpub.fromFolder(entry).pack(), path: entry.fullPath.replace(/^\/+/, '') || entry.name })
        return
      } catch (error) {
        // A release folder may be named after the EPUB file inside it, and is walked like any other.
        if (!(error instanceof PackagedEpubError) || error.problem !== 'incomplete') {
          unreadable.push(entry.name)
          return
        }
      }
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve) => reader.readEntries(resolve, () => resolve([])))
      if (batch.length === 0) return
      for (const child of batch) await walk(child, depth + 1)
      if (found.length >= limit) return
    }
  }
  for (const entry of entries) await walk(entry, 0)
  return { files: await restoreZippedEpubs(found), unreadable }
}

/** Whether a drag carries files at all, rather than text or a link. */
export function dragCarriesFiles(event: DragEvent): boolean {
  return [...(event.dataTransfer?.types ?? [])].includes('Files')
}

/** Adds newly picked files, a path picked again replacing the earlier one. */
export function mergePicked(current: PickedUploadFile[], added: PickedUploadFile[]): PickedUploadFile[] {
  const byPath = new Map(current.map((entry) => [entry.path, entry]))
  for (const entry of added) byPath.set(entry.path, entry)
  return [...byPath.values()]
}

export function baseName(path: string): string {
  return path.split('/').pop() ?? path
}
