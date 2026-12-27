import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { withMobiRecords } from './mobi-records';

function palmDb(records: string[], offsets?: number[]): Buffer {
  const head = Buffer.alloc(78 + records.length * 8);
  head.writeUInt16BE(records.length, 76);
  let at = head.length;
  records.forEach((record, index) => {
    head.writeUInt32BE(offsets?.[index] ?? at, 78 + index * 8);
    at += record.length;
  });
  return Buffer.concat([head, Buffer.from(records.join(''))]);
}

describe('withMobiRecords', () => {
  let folder: string;
  let book: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'mobi-records-'));
    book = join(folder, 'book.mobi');
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  const read = (index: number, maxBytes = 1000) => withMobiRecords(book, (records) => records.read(index, maxBytes));

  it('reads one record, and the last one up to the end of the file', async () => {
    await writeFile(book, palmDb(['first', 'second', 'last']));
    expect(String(await read(1))).toBe('second');
    expect(String(await read(2))).toBe('last');
  });

  it('refuses a record longer than asked for, without reading it', async () => {
    await writeFile(book, palmDb(['first', 'second']));
    expect(await read(1, 5)).toBeNull();
    expect(String(await read(1, 6))).toBe('second');
  });

  it('gives an empty record for one the file does not have, or that starts past its end or after the next one', async () => {
    await writeFile(book, palmDb(['a', 'b', 'c'], [102, 4_000_000_000, 103]));
    expect(await read(9)).toHaveLength(0);
    expect(await read(1)).toHaveLength(0);
    await writeFile(book, palmDb(['a', 'b'], [104, 102]));
    expect(await read(0)).toHaveLength(0);
  });

  it('fails on a file cut off inside its record list, and on one with no records', async () => {
    await writeFile(book, palmDb(['a', 'b', 'c']).subarray(0, 90));
    await expect(read(0)).rejects.toThrow();
    await writeFile(book, Buffer.alloc(40));
    await expect(read(0)).rejects.toThrow();
    await writeFile(book, palmDb([]));
    await expect(read(0)).rejects.toThrow('No records in PalmDB');
  });
});
