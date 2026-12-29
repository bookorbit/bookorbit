import type { MobiRecords } from './mobi-records';
import { collectMobiIsbnHits, decompressPalmDoc, readMobiTextWindows } from './mobi-text';

const ISBN_13 = '9780306406157';
const ISBN_HUMAN = '978-0-306-40615-7';

interface MobiTextOptions {
  compression?: number;
  encryption?: number;
  encoding?: number;
  extraFlags?: number;
}

/** A record 0 header for the given text records, and all of them as a file's records. */
function buildMobi(texts: Buffer[], options: MobiTextOptions = {}): [Buffer, MobiRecords] {
  const headerLength = 0xe8;
  const rec0 = Buffer.alloc(16 + headerLength);
  rec0.writeUInt16BE(options.compression ?? 1, 0);
  rec0.writeUInt16BE(texts.length, 8);
  rec0.writeUInt16BE(4096, 10);
  rec0.writeUInt16BE(options.encryption ?? 0, 12);
  rec0.write('MOBI', 16, 'ascii');
  rec0.writeUInt32BE(headerLength, 20);
  rec0.writeUInt32BE(options.encoding ?? 65001, 28);
  rec0.writeUInt16BE(options.extraFlags ?? 0, 0xf2);

  const all = [rec0, ...texts];
  const read = (index: number, maxBytes: number) => Promise.resolve(all[index].length > maxBytes ? null : all[index]);
  return [rec0, { offsets: all.map((_, index) => index), read }];
}

function html(text: string): Buffer {
  return Buffer.from(`<html><body><p>${text}</p></body></html>`, 'utf8');
}

describe('decompressPalmDoc', () => {
  it('copies literals and expands a back-reference', () => {
    expect(decompressPalmDoc(Buffer.from([0x61, 0x62, 0x63, 0x80, 0x18])).toString('latin1')).toBe('abcabc');
  });

  it('expands a space-plus-character byte', () => {
    expect(decompressPalmDoc(Buffer.from([0x61, 0xc1])).toString('latin1')).toBe('a A');
  });

  it('copies a literal run of high bytes', () => {
    expect([...decompressPalmDoc(Buffer.from([0x02, 0xe9, 0xe8]))]).toEqual([0xe9, 0xe8]);
  });

  it('stops at a back-reference to before the start of the output', () => {
    expect(decompressPalmDoc(Buffer.from([0x61, 0x80, 0x18, 0x62])).toString('latin1')).toBe('a');
  });
});

describe('readMobiTextWindows', () => {
  it('reads uncompressed text records', async () => {
    const book = buildMobi([html(`ISBN ${ISBN_HUMAN}`)]);
    expect(await collectMobiIsbnHits(...book)).toMatchObject([{ value: ISBN_13, labeled: true }]);
  });

  it('reads PalmDOC text records', async () => {
    const book = buildMobi([html(`Copyright. ISBN ${ISBN_HUMAN}`)], { compression: 2 });
    expect(await collectMobiIsbnHits(...book)).toMatchObject([{ value: ISBN_13, labeled: true }]);
  });

  it('finds an ISBN split across two records', async () => {
    const book = buildMobi([Buffer.from('<p>ISBN 978-0-306-'), Buffer.from('40615-7</p>')]);
    expect(await collectMobiIsbnHits(...book)).toMatchObject([{ value: ISBN_13 }]);
  });

  it('strips trailing entries before reading the text', async () => {
    const indexEntry = Buffer.from([0x37, 0x37, 0x83]);
    const multibyte = Buffer.from([0x30]);
    const book = buildMobi([Buffer.concat([Buffer.from(`ISBN ${ISBN_HUMAN}`), multibyte, indexEntry])], { extraFlags: 0b11 });
    expect(await collectMobiIsbnHits(...book)).toMatchObject([{ value: ISBN_13, labeled: true }]);
  });

  it('decodes CP1252 text', async () => {
    const book = buildMobi([Buffer.from([0x63, 0x61, 0x66, 0xe9])], { encoding: 1252 });
    expect(await readMobiTextWindows(...book)).toEqual(['café']);
  });

  it('reads only the front and back records of a long book', async () => {
    const records = Array.from({ length: 40 }, (_, index) => html(index === 25 ? `ISBN ${ISBN_HUMAN}` : `page ${index}`));
    const middle = buildMobi(records);
    expect(await collectMobiIsbnHits(...middle)).toEqual([]);

    records[35] = html(`ISBN ${ISBN_HUMAN}`);
    const back = buildMobi(records);
    expect(await collectMobiIsbnHits(...back)).toMatchObject([{ value: ISBN_13 }]);
  });

  it('returns null for an encrypted book', async () => {
    const book = buildMobi([html(`ISBN ${ISBN_HUMAN}`)], { encryption: 2 });
    expect(await readMobiTextWindows(...book)).toBeNull();
  });

  it('returns null for HUFF/CDIC compression', async () => {
    const book = buildMobi([html(`ISBN ${ISBN_HUMAN}`)], { compression: 17480 });
    expect(await collectMobiIsbnHits(...book)).toBeNull();
  });

  it('returns no passages for a book without text records', async () => {
    const book = buildMobi([]);
    expect(await readMobiTextWindows(...book)).toEqual([]);
  });

  it('passes over a record too large to be text', async () => {
    const book = buildMobi([html(`ISBN ${ISBN_HUMAN}`), Buffer.alloc(2 * 1024 * 1024, 'a')]);
    expect(await collectMobiIsbnHits(...book)).toMatchObject([{ value: ISBN_13 }]);
  });
});
