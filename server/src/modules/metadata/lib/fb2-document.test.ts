import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

import { Fb2Document } from './fb2-document';

/** What the reader takes from the disk at a time. */
const CHUNK = 256 * 1024;

describe('Fb2Document', () => {
  let folder: string;
  let book: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'fb2-document-'));
    book = join(folder, 'book.fb2');
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  async function read<T>(xml: string, use: (document: Fb2Document) => Promise<T>): Promise<T> {
    await writeFile(book, xml);
    return Fb2Document.read(book, use);
  }

  it('reads the head up to the end of the description and no further', async () => {
    const head = '<FictionBook><description><title-info/></description>';
    expect(await read(`${head}<body/></FictionBook>`, (document) => document.readHead())).toBe(head);
    const prefixed = '<f:FictionBook><f:description></f:description >';
    expect(await read(`${prefixed}<f:body/>`, (document) => document.readHead())).toBe(prefixed);
  });

  it('stops at the body when the description is missing or never closed, and leaves the body to be read', async () => {
    const found = await read('<FictionBook><description><title-info/><body><p/>', async (document) => [
      await document.readHead(),
      await document.passTo(/<body[\s>]/),
    ]);
    expect(found).toEqual(['<FictionBook><description><title-info/>', '<body>']);
    expect(await read('<FictionBook></FictionBook>', (document) => document.readHead())).toBe('<FictionBook></FictionBook>');
  });

  it('gives up on a description that never seems to end', async () => {
    const endless = `<FictionBook><description>${'x'.repeat(9 * 1024 * 1024)}`;
    await expect(read(endless, (document) => document.readHead())).rejects.toThrow('longer than');
  });

  it('is not misled by tags inside comments and CDATA sections', async () => {
    const xml = '<a><!-- <b> --><![CDATA[ <b> ]]>text<b>';
    const kept: string[] = [];
    expect(await read(xml, (document) => document.passTo(/<b>/, (text) => kept.push(text)))).toBe('<b>');
    expect(kept.join('')).toBe('<a><!-- <b> --><![CDATA[ <b> ]]>text');
  });

  it('ends, without a match, in a comment that is never closed', async () => {
    expect(await read('<a><!-- <b>', (document) => document.passTo(/<b>/))).toBeNull();
  });

  it.each([
    ['a tag', '', '<b>'],
    ['the start of a comment', '', '<!-- <b> --><b>'],
    ['the end of a comment', '<!--', '--><b>'],
    ['the end of a CDATA section', '<![CDATA[ <b> ', ']]><b>'],
    ['a character', '', 'é東🚀<b>'],
  ])('sees %s that is split between two reads', async (_what, before, after) => {
    for (let cut = 1; cut < Buffer.byteLength(after); cut++) {
      const filler = 'x'.repeat(CHUNK - Buffer.byteLength(before) - cut);
      const xml = `${filler}${before}${after}tail`;
      const found = await read(xml, async (document) => {
        const { text, end } = await document.collect(/<b>/, CHUNK * 2);
        return text + end;
      });
      expect(found).toBe(xml.slice(0, -'tail'.length));
    }
  });
});
