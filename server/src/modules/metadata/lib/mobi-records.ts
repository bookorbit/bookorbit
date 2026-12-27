import { open, type FileHandle } from 'fs/promises';

// PalmDB header:
//   76 : number of records (uint16BE)
//   78 : record list, 8 bytes per record: offset from the start of the file (uint32BE), then attributes and id
const RECORD_LIST_OFFSET = 78;
const RECORD_ENTRY_BYTES = 8;

/** A MOBI/AZW3 file's records, each read from disk only when it is asked for. */
export interface MobiRecords {
  /** Where each record starts in the file. */
  readonly offsets: number[];
  /** A record's bytes, or null for one longer than `maxBytes`. Empty for a record the file does not have. */
  read(index: number, maxBytes: number): Promise<Buffer | null>;
}

/** The record offsets listed in a PalmDB header, given at least that header and list. */
export function parseRecordOffsets(head: Buffer): number[] {
  const count = head.readUInt16BE(76);
  if (count === 0) throw new Error('No records in PalmDB');
  return Array.from({ length: count }, (_, index) => head.readUInt32BE(RECORD_LIST_OFFSET + index * RECORD_ENTRY_BYTES));
}

/** Opens a MOBI/AZW3 file for as long as `use` runs. */
export async function withMobiRecords<T>(absolutePath: string, use: (records: MobiRecords) => Promise<T>): Promise<T> {
  const file = await open(absolutePath, 'r');
  try {
    const { size } = await file.stat();
    const header = await readRange(file, 0, RECORD_LIST_OFFSET);
    const offsets = parseRecordOffsets(await readRange(file, 0, RECORD_LIST_OFFSET + header.readUInt16BE(76) * RECORD_ENTRY_BYTES));
    return await use({
      offsets,
      async read(index, maxBytes) {
        const start = Math.min(offsets[index] ?? size, size);
        const length = Math.min(offsets[index + 1] ?? size, size) - start;
        if (length > maxBytes) return null;
        return length > 0 ? readRange(file, start, length) : Buffer.alloc(0);
      },
    });
  } finally {
    await file.close();
  }
}

/** The bytes at `start`, fewer than `length` only when the file ends first. */
async function readRange(file: FileHandle, start: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(bytes, filled, length - filled, start + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}
