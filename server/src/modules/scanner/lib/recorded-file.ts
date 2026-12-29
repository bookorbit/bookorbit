import type { FileHasher } from './file-hasher';

interface RecordedFile {
  sizeBytes: number | null;
  mtime: Date | null;
  fileHash: string | null;
}

interface FoundFile {
  absolutePath: string;
  sizeBytes: number;
  mtime: Date;
}

/**
 * Whether the file found can be the recorded one, moved or only re-dated. A matching inode is not enough:
 * Linux gives a deleted file's inode to the next file created. A move keeps size and modification
 * time; where only the time differs, the content has to agree.
 */
export async function isRecordedFile(recorded: RecordedFile, found: FoundFile, hashFile: FileHasher): Promise<boolean> {
  if (recorded.sizeBytes !== found.sizeBytes) return false;
  if (recorded.mtime?.getTime() === found.mtime.getTime()) return true;
  if (!recorded.fileHash) return false;
  try {
    return (await hashFile(found.absolutePath)) === recorded.fileHash;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EACCES') return false;
    throw err;
  }
}
