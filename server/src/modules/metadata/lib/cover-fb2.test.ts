import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { extractFb2Cover } from './cover-fb2';

const HEAD = '<description><title-info><coverpage><image l:href="#img1"/></coverpage></title-info></description><body></body>';
const COVER = Buffer.from([1, 2, 3, 4]);

describe('extractFb2Cover', () => {
  let folder: string;
  let book: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'cover-fb2-'));
    book = join(folder, 'book.fb2');
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  async function coverOf(content: string): Promise<Buffer | null> {
    await writeFile(book, `<FictionBook>${content}</FictionBook>`);
    return extractFb2Cover(book);
  }

  it('decodes the image the cover page names', async () => {
    expect(await coverOf(`${HEAD}<binary id="img1" content-type="image/jpeg">AQID\n  BA==</binary>`)).toEqual(COVER);
  });

  it('finds it behind other, far larger images', async () => {
    const other = `<binary id="other">${'A'.repeat(1_000_000)}</binary>`;
    expect(await coverOf(`${HEAD}${other}<binary id="empty"/>${other}<binary content-type="x" id='img1'>AQIDBA==</binary>`)).toEqual(COVER);
  });

  it('reads a namespace-prefixed document and a CDATA image', async () => {
    const head = '<f:description><f:title-info><f:coverpage><f:image l:href="#img1"/></f:coverpage></f:title-info></f:description>';
    expect(await coverOf(`${head}<f:binary id="img1"><![CDATA[AQIDBA==]]></f:binary>`)).toEqual(COVER);
  });

  it('finds the image although the closing tag of the description is damaged', async () => {
    expect(await coverOf(`${HEAD.replace('</description>', '</descr#ption>')}<binary id="img1">AQIDBA==</binary>`)).toEqual(COVER);
  });

  it.each([
    ['there is no cover page', '<description><title-info/></description><binary id="img1">AQIDBA==</binary>'],
    ['the image is missing', `${HEAD}<binary id="img2">AQIDBA==</binary>`],
    ['the image is empty', `${HEAD}<binary id="img1"/>`],
    ['the image is only in a comment', `${HEAD}<!-- <binary id="img1">AQIDBA==</binary> -->`],
  ])('is null when %s', async (_why, content) => {
    expect(await coverOf(content)).toBeNull();
  });

  it('is null when the image is cut off or the file is not FB2', async () => {
    await writeFile(book, `<FictionBook>${HEAD}<binary id="img1">AQID`);
    expect(await extractFb2Cover(book)).toBeNull();
    await writeFile(book, '<not xml');
    expect(await extractFb2Cover(book)).toBeNull();
    expect(await extractFb2Cover(join(folder, 'missing.fb2'))).toBeNull();
  });

  it('refuses an image larger than any cover', async () => {
    expect(await coverOf(`${HEAD}<binary id="img1">${'A'.repeat(48 * 1024 * 1024)}</binary>`)).toBeNull();
  });
});
