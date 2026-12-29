import { lstat, mkdtemp, readdir, readFile, realpath, rm } from 'fs/promises';
import { UnrarError } from 'node-unrar-js';
import { tmpdir } from 'os';
import { basename, dirname, join } from 'path';

import { withRarExtractor, type RarExtractor } from '../rar';
import { createSevenZipTempId, getSevenZip, readSevenZipOutput, type SevenZipModule } from '../sevenzip';

/**
 * Reads a single file out of a RAR or 7z archive that stays on disk, so memory follows the size of
 * that file rather than the size of the archive. A comic can be several gigabytes, and loading one
 * whole is enough to have the server killed (#2799).
 *
 * The file passes through a private temporary folder. The default deployment keeps `/tmp` in
 * memory, which is why only the chosen file is ever extracted and its size is checked first.
 */

/** Picks which file to read from the names of the files in the archive. */
export type ChooseArchiveEntry = (names: string[]) => string | undefined;

interface ListedEntry {
  name: string;
  sizeBytes: number;
  /** A regular file that opens without a password: not a folder, not a link. */
  isReadable: boolean;
}

const EXTRACTED_NAME = 'entry';

/** Null when nothing was chosen or the file is larger than `maxBytes`. Throws when the archive cannot be read. */
export async function readRarEntry(archivePath: string, choose: ChooseArchiveEntry, maxBytes: number): Promise<Buffer | null> {
  const entries = await withRarExtractor({ filepath: archivePath }, listRarEntries);
  const name = choose(entries.map((entry) => entry.name));
  // Extraction takes the first file of that name, so that is the one whose size counts.
  const entry = entries.find((candidate) => candidate.name === name);
  if (!entry || !fits(entry, maxBytes)) return null;

  return withTemporaryFolder(async (folder) => {
    // The archive's own name never reaches the disk, so it cannot point outside the folder.
    const options = { filepath: archivePath, targetPath: folder, filenameTransform: () => EXTRACTED_NAME };
    await withRarExtractor(options, (extractor) => {
      // Naming the file, rather than filtering, stops after it: some RAR 1.5 archives fail at their
      // end marker, and reading on would lose a file that was already extracted.
      const { files } = extractor.extract({ files: [entry.name] });
      for (const file of files) void file;
    });
    return readFile(join(folder, EXTRACTED_NAME));
  });
}

function listRarEntries(extractor: RarExtractor): ListedEntry[] {
  const entries: ListedEntry[] = [];
  try {
    for (const header of extractor.getFileList().fileHeaders) {
      if (!header.flags.directory) entries.push({ name: header.name, sizeBytes: header.unpSize, isReadable: true });
    }
  } catch (error) {
    // Some RAR 1.5 archives report damage at their end marker, after every file has been listed.
    if (!(error instanceof UnrarError) || entries.length === 0) throw error;
  }
  return entries;
}

/** Null when nothing was chosen or the file is larger than `maxBytes`. Throws when the archive cannot be read. */
export async function readSevenZipEntry(archivePath: string, choose: ChooseArchiveEntry, maxBytes: number): Promise<Buffer | null> {
  const sevenZip = await getSevenZip();
  // 7-Zip only sees the archive's own folder, where a link to another folder leads nowhere.
  const source = await realpath(archivePath);

  return withTemporaryFolder(async (folder) => {
    const extracted = withMountedFolders(sevenZip, [dirname(source), folder], ([input, output]) =>
      extractSevenZipEntry(sevenZip, `${input}/${basename(source)}`, output, choose, maxBytes),
    );
    return extracted ? readOnlyFile(folder, maxBytes) : null;
  });
}

function extractSevenZipEntry(sevenZip: SevenZipModule, archive: string, output: string, choose: ChooseArchiveEntry, maxBytes: number): boolean {
  // -spd: names are taken literally, or `Who?.cb7` would also open `Whos.cb7`.
  // -p: an encrypted archive fails instead of waiting for a password on the server's own input.
  // -bsp0: no progress output, which would run into the listing.
  const switches = ['-y', '-spd', '-p', '-bsp0'];
  const entries = parseSevenZipListing(readSevenZipOutput(sevenZip, ['l', '-slt', ...switches, '--', archive]));

  const name = choose(entries.filter((entry) => entry.isReadable).map((entry) => entry.name));
  if (name === undefined) return false;
  // 7-Zip extracts everything a name covers: files that share it, and whatever sits under a folder
  // of that name. Only a name that covers a single file has a size that can be relied on.
  const covered = entries.filter((entry) => entry.name === name || entry.name.startsWith(`${name}/`));
  if (covered.length !== 1 || !covered[0]!.isReadable || !fits(covered[0]!, maxBytes)) return false;

  sevenZip.callMain(['e', ...switches, '-bso0', `-o${output}`, '--', archive, name]);
  return true;
}

/**
 * Reads `7z l -slt`: details of the archive itself, a divider, then one block of `Key = value` lines
 * per entry. An earlier command's unfinished line can run into the first line printed here, which
 * the divider keeps clear of the entries.
 */
export function parseSevenZipListing(lines: string[]): ListedEntry[] {
  const divider = lines.indexOf('----------');
  if (divider === -1) return [];

  const entries: ListedEntry[] = [];
  for (const line of lines.slice(divider + 1)) {
    const separator = line.indexOf(' = ');
    if (separator === -1) continue;
    const key = line.slice(0, separator);
    const value = line.slice(separator + 3);
    if (key === 'Path') {
      entries.push({ name: value, sizeBytes: Number.NaN, isReadable: true });
      continue;
    }
    const entry = entries.at(-1);
    if (!entry) continue;
    if (key === 'Size' && value) entry.sizeBytes = Number(value);
    if (key === 'Attributes' && !isRegularFile(value)) entry.isReadable = false;
    if (key === 'Encrypted' && value === '+') entry.isReadable = false;
  }
  return entries;
}

/** Attributes read like `A`, `D`, `A -rw-r--r--` or `A lrwxr-xr-x`: Windows flags, then a Unix mode if there is one. */
function isRegularFile(attributes: string): boolean {
  if (/^[A-Z]*D/.test(attributes)) return false;
  const unixType = /(?:^|\s)([a-z-])[-rwxsStT]{9}$/.exec(attributes)?.[1];
  return unixType === undefined || unixType === '-';
}

/** False as well for a size that could not be read. */
function fits(entry: ListedEntry, maxBytes: number): boolean {
  return entry.sizeBytes >= 0 && entry.sizeBytes <= maxBytes;
}

/** `use` must be synchronous: the folders are gone once it returns. */
function withMountedFolders<T>(sevenZip: SevenZipModule, folders: string[], use: (mountPoints: string[]) => T): T {
  const id = createSevenZipTempId('entry');
  const mounted: string[] = [];
  try {
    for (const [index, folder] of folders.entries()) {
      const mountPoint = `/${id}_${index}`;
      sevenZip.FS.mkdir(mountPoint);
      sevenZip.FS.mount(sevenZip.FS.filesystems.NODEFS, { root: folder }, mountPoint);
      mounted.push(mountPoint);
    }
    return use(mounted);
  } finally {
    for (const mountPoint of mounted) {
      try {
        sevenZip.FS.unmount(mountPoint);
        sevenZip.FS.rmdir(mountPoint);
      } catch {
        // An empty mount point left in 7-Zip's own file system costs nothing.
      }
    }
  }
}

/** The one regular file in `folder`; null when there is none, or it is a link. */
async function readOnlyFile(folder: string, maxBytes: number): Promise<Buffer | null> {
  const [name] = await readdir(folder);
  if (name === undefined) return null;
  const path = join(folder, name);
  const info = await lstat(path);
  return info.isFile() && info.size <= maxBytes ? readFile(path) : null;
}

async function withTemporaryFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), 'bookorbit-archive-'));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
