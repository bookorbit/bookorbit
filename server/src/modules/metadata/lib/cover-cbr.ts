import { readRarEntry } from '../../../common/archive/archive-entry-reader';
import { MAX_CBZ_ENTRY_BYTES } from '../../../common/cbz-zip-reader';
import { compareArchiveEntryNames, isArchiveImageFile, isHiddenArchivePath } from './archive-image-utils';

export async function extractCbrCover(absolutePath: string): Promise<Buffer | null> {
  try {
    return await readRarEntry(absolutePath, firstPage, MAX_CBZ_ENTRY_BYTES);
  } catch {
    return null;
  }
}

function firstPage(names: string[]): string | undefined {
  return names.filter((name) => isArchiveImageFile(name) && !isHiddenArchivePath(name)).sort(compareArchiveEntryNames)[0];
}
