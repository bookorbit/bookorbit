import { readSevenZipEntry } from '../../../common/archive/archive-entry-reader';
import { MAX_CBZ_ENTRY_BYTES } from '../../../common/cbz-zip-reader';
import { compareArchiveEntryNames, isArchiveImageFile, isHiddenArchivePath } from './archive-image-utils';

export async function extractCb7Cover(absolutePath: string): Promise<Buffer | null> {
  try {
    return await readSevenZipEntry(absolutePath, firstPage, MAX_CBZ_ENTRY_BYTES);
  } catch {
    return null;
  }
}

/** The reader orders CB7 pages by file name before folder, and the cover is the page it opens on. */
function firstPage(names: string[]): string | undefined {
  return names
    .filter((name) => isArchiveImageFile(name) && !isHiddenArchivePath(name))
    .sort((a, b) => compareArchiveEntryNames(fileName(a), fileName(b)) || compareArchiveEntryNames(a, b))[0];
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
