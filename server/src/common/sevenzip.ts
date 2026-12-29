// Shared 7z-wasm singleton - one WASM instance for the server lifetime.
// The comic reader, metadata extraction and release archives all use this.

import { randomUUID } from 'crypto';

export interface SevenZipFS {
  filesystems: { NODEFS: unknown };
  mount(type: unknown, opts: { root: string }, mountpoint: string): unknown;
  unmount(mountpoint: string): void;
  open(path: string, flags: string): number;
  write(fd: number, buf: Uint8Array, offset: number, length: number): number;
  close(fd: number): void;
  mkdir(path: string): void;
  readdir(path: string): string[];
  readFile(path: string): Uint8Array;
  /** An entry's size and kind without reading it, which is what bounds an extraction. */
  stat(path: string): { mode: number; size: number };
  /** Like `stat`, but describes a symbolic link itself rather than what it points at. */
  lstat(path: string): { mode: number; size: number };
  /** Resolves a path; with `follow`, the returned path is the final target of any links. */
  lookupPath(path: string, opts?: { follow?: boolean }): { path: string };
  isDir(mode: number): boolean;
  isFile(mode: number): boolean;
  isLink(mode: number): boolean;
  unlink(path: string): void;
  rmdir(path: string): void;
}

export interface SevenZipModule {
  FS: SevenZipFS;
  callMain(args: string[]): void;
}

/** Set while `readSevenZipOutput` runs; otherwise 7-Zip prints to the console as it always has. */
let capturedLines: string[] | null = null;

function printLine(line: string): void {
  if (capturedLines) capturedLines.push(line);
  else console.log(line);
}

let _instance: SevenZipModule | null = null;
let _instancePromise: Promise<SevenZipModule> | null = null;

export async function getSevenZip(): Promise<SevenZipModule> {
  if (_instance) return _instance;

  if (!_instancePromise) {
    _instancePromise = import('7z-wasm')
      .then((mod) => {
        const factory = (mod.default ?? mod) as unknown as (opts?: object) => Promise<SevenZipModule>;
        return factory({ print: printLine });
      })
      .then((module) => {
        _instance = module;
        return module;
      })
      .catch((error) => {
        _instancePromise = null;
        throw error;
      });
  }
  return _instancePromise;
}

/**
 * What one 7-Zip command printed, line by line. This is the only way to list an archive without
 * extracting it. `callMain` is synchronous, so no other command can print in between.
 */
export function readSevenZipOutput(sevenZip: SevenZipModule, args: string[]): string[] {
  const lines: string[] = [];
  capturedLines = lines;
  try {
    sevenZip.callMain(args);
  } finally {
    capturedLines = null;
  }
  return lines;
}

/**
 * A name for one caller's scratch directory in the shared WASM filesystem.
 *
 * There is one instance for the whole server, so two extractions running at once share a
 * filesystem: anything derived from the clock collides, and a collision means one of them removes
 * the other's tree while it is still being read.
 */
export function createSevenZipTempId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}
