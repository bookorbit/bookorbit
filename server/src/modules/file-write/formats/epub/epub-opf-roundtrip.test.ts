import { ZipArchive } from 'archiver';
import { createWriteStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { XMLParser } from 'fast-xml-parser';
import * as unzipper from 'unzipper';

import { EpubFormatExtractor } from '../../../metadata/extractors/epub-format.extractor';
import { createBookWriteFieldMask } from '../../file-write.constants';
import type { BookWritePayload } from '../../interfaces/book-write-payload.interface';
import { EpubFormatWriter } from './epub-format-writer';

const OPF_PATH = 'OPS/content.opf';
const CONTAINER_XML = `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="${OPF_PATH}" media-type="application/oebps-package+xml" /></rootfiles>
</container>`;

/** People who are not the author, identifiers BookOrbit has no field for, a date without a day. */
const EPUB_2_METADATA = `
  <dc:title>Little Nemo</dc:title>
  <dc:creator opf:role="aut" opf:file-as="McCay, Winsor">Winsor McCay</dc:creator>
  <dc:creator>Second Author</dc:creator>
  <dc:creator opf:role="ill" opf:file-as="One, Illustrator">Illustrator One</dc:creator>
  <dc:creator opf:role="nrt">Narrator One</dc:creator>
  <dc:contributor opf:role="bkp">calibre (7.2.0) [https://calibre-ebook.com]</dc:contributor>
  <dc:contributor opf:role="edt">Editor One</dc:contributor>
  <dc:identifier id="uid" opf:scheme="uuid">2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c11</dc:identifier>
  <dc:identifier opf:scheme="calibre">2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c12</dc:identifier>
  <dc:identifier opf:scheme="DOI">10.1000/182</dc:identifier>
  <dc:identifier opf:scheme="MOBI-ASIN">B000FC1PJI</dc:identifier>
  <dc:identifier opf:scheme="ISBN">9780441172719</dc:identifier>
  <dc:identifier opf:scheme="ISBN">9780575081505</dc:identifier>
  <dc:identifier opf:scheme="ISBN">0441172717</dc:identifier>
  <dc:identifier opf:scheme="GOODREADS">44767458</dc:identifier>
  <dc:identifier>amazon:B00B7NPRY8</dc:identifier>
  <dc:date opf:event="publication">1991-07</dc:date>
  <dc:date opf:event="modification">2012-05-01</dc:date>
  <dc:publisher>Publisher One</dc:publisher>
  <dc:language>en</dc:language>
  <dc:language>fr</dc:language>
  <dc:subject>Fantasy</dc:subject>
  <dc:subject>Comics &amp; Dreams</dc:subject>
  <dc:description>&lt;p&gt;A dream.&lt;/p&gt;</dc:description>
  <dc:rights>Public domain</dc:rights>
  <dc:source>https://www.example.com/nemo</dc:source>
  <meta name="calibre:series" content="Nemo" />
  <meta name="calibre:series_index" content="3.0" />
  <meta name="calibre:title_sort" content="Little Nemo" />
  <meta name="cover" content="cover" />`;

const EPUB_3_METADATA = `
  <dc:identifier id="pub-id">urn:uuid:2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c11</dc:identifier>
  <meta refines="#pub-id" property="identifier-type" scheme="xsd:string">uuid</meta>
  <dc:identifier id="doi">doi:10.1000/182</dc:identifier>
  <meta refines="#doi" property="identifier-type" scheme="onix:codelist5">06</meta>
  <dc:identifier id="isbn">urn:isbn:9780441172719</dc:identifier>
  <meta refines="#isbn" property="identifier-type" scheme="onix:codelist5">15</meta>
  <dc:identifier>goodreads:44767458</dc:identifier>
  <dc:identifier>calibre:17</dc:identifier>
  <dc:title id="title">The Little Nemo</dc:title>
  <meta refines="#title" property="title-type">main</meta>
  <meta refines="#title" property="display-seq">1</meta>
  <meta refines="#title" property="file-as">Little Nemo, The</meta>
  <dc:title id="subtitle">In Slumberland</dc:title>
  <meta refines="#subtitle" property="title-type">subtitle</meta>
  <dc:title id="collection">Complete Works</dc:title>
  <meta refines="#collection" property="title-type">collection</meta>
  <dc:creator id="author">Winsor McCay</dc:creator>
  <meta refines="#author" property="role" scheme="marc:relators">aut</meta>
  <meta refines="#author" property="role" scheme="marc:relators">ive</meta>
  <meta refines="#author" property="file-as">McCay, Winsor</meta>
  <meta refines="#author" property="display-seq">1</meta>
  <meta refines="#author" property="alternate-script" xml:lang="ja">ウィンザー・マッケイ</meta>
  <dc:creator id="illustrator">Illustrator One</dc:creator>
  <meta refines="#illustrator" property="role" scheme="marc:relators">ill</meta>
  <meta refines="#illustrator" property="file-as">One, Illustrator</meta>
  <meta refines="#illustrator" property="display-seq">2</meta>
  <dc:creator id="narrator">Narrator One</dc:creator>
  <meta refines="#narrator" property="role" scheme="marc:relators">nrt</meta>
  <dc:contributor id="translator">Translator One</dc:contributor>
  <meta refines="#translator" property="role" scheme="marc:relators">trl</meta>
  <dc:date>1991-07</dc:date>
  <dc:publisher id="publisher">Publisher One</dc:publisher>
  <meta refines="#publisher" property="file-as">One, Publisher</meta>
  <dc:language id="language">en</dc:language>
  <meta refines="#language" property="display-seq">1</meta>
  <dc:language>fr</dc:language>
  <dc:subject id="subject">Fantasy</dc:subject>
  <meta refines="#subject" property="authority">BISAC</meta>
  <meta refines="#subject" property="term">FIC009000</meta>
  <dc:description id="description">A dream.</dc:description>
  <meta refines="#description" property="alternate-script" xml:lang="fr">Un rêve.</meta>
  <dc:rights>Public domain</dc:rights>
  <meta property="belongs-to-collection" id="series">Nemo</meta>
  <meta refines="#series" property="collection-type">series</meta>
  <meta refines="#series" property="group-position">3</meta>
  <meta refines="#series" property="dcterms:identifier">urn:issn:1234-5679</meta>
  <meta property="belongs-to-collection" id="set">Complete Works</meta>
  <meta refines="#set" property="collection-type">set</meta>
  <meta property="rendition:layout">reflowable</meta>`;

const PACKAGES = [
  { version: '2.0', uid: 'uid', metadata: EPUB_2_METADATA },
  { version: '3.0', uid: 'pub-id', metadata: EPUB_3_METADATA },
] as const;

const inspector = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  preserveOrder: true,
  textNodeName: '#text',
  parseTagValue: false,
  htmlEntities: true,
});

type OrderedNode = Record<string, unknown>;

let testRoot: string;

beforeEach(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'bookorbit-epub-opf-'));
});

afterEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

async function writeEpub({ version, uid, metadata }: { version: string; uid: string; metadata: string }): Promise<string> {
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package version="${version}" unique-identifier="${uid}" xmlns="http://www.idpf.org/2007/opf" xmlns:opf="http://www.idpf.org/2007/opf">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata>
<manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" /></manifest>
<spine><itemref idref="chapter" /></spine>
</package>`;
  const filePath = join(testRoot, 'book.epub');
  const output = createWriteStream(filePath);
  const archive = new ZipArchive({ zlib: { level: 6 } });

  await new Promise<void>((resolve, reject) => {
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.append('application/epub+zip', { name: 'mimetype', store: true });
    archive.append(CONTAINER_XML, { name: 'META-INF/container.xml' });
    archive.append(opf, { name: OPF_PATH });
    archive.append('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Text</p></body></html>', { name: 'OPS/chapter.xhtml' });
    void archive.finalize();
  });
  return filePath;
}

function tagOf(node: OrderedNode): string {
  return Object.keys(node).find((key) => key !== ':@') ?? '';
}

/** Every metadata element in document order, without the one a save always has to change. */
async function metadataOf(filePath: string): Promise<string[]> {
  const zip = await unzipper.Open.file(filePath);
  const opfXml = (await zip.files.find((entry) => entry.path === OPF_PATH)!.buffer()).toString('utf-8');
  const childrenOf = (nodes: OrderedNode[], name: string) => nodes.find((node) => tagOf(node) === name)![name] as OrderedNode[];
  return childrenOf(childrenOf(inspector.parse(opfXml) as OrderedNode[], 'package'), 'metadata')
    .map((node) => {
      const attrs = Object.entries((node[':@'] ?? {}) as Record<string, string>).map(([name, value]) => ` ${name}="${value}"`);
      const text = (node[tagOf(node)] as OrderedNode[]).map((child) => String(child['#text'])).join('');
      return `<${tagOf(node)}${attrs.join('')}>${text}`;
    })
    .filter((element) => !element.includes('dcterms:modified'));
}

/** What a scan stores for the file, in the shape write-back loads it again. */
async function scan(filePath: string): Promise<BookWritePayload> {
  const data = (await new EpubFormatExtractor().extract(filePath, { cover: false }))!;
  return { ...(data as BookWritePayload), genres: [...data.genres].sort() };
}

async function write(filePath: string, payload: BookWritePayload): Promise<void> {
  await new EpubFormatWriter().write(filePath, payload, { fieldMask: createBookWriteFieldMask(), dryRun: false });
}

describe('EPUB package metadata round trip', () => {
  it.each(PACKAGES)('changes nothing in an EPUB $version when nothing was edited', async (source) => {
    const filePath = await writeEpub(source);
    const before = await metadataOf(filePath);

    await write(filePath, await scan(filePath));

    expect(await metadataOf(filePath)).toEqual(before);
  });

  it('changes nothing but the edited title in an EPUB 2', async () => {
    const filePath = await writeEpub(PACKAGES[0]);
    const before = await metadataOf(filePath);

    await write(filePath, { ...(await scan(filePath)), title: 'A New Title', sortTitle: 'A New Title' });

    expect(await metadataOf(filePath)).toEqual([
      '<dc:title>A New Title',
      ...before
        .filter((element) => element !== '<dc:title>Little Nemo')
        .map((element) =>
          element.startsWith('<meta name="calibre:title_sort"') ? '<meta name="calibre:title_sort" content="A New Title">' : element,
        ),
    ]);
  });

  it('changes nothing but the edited title in an EPUB 3', async () => {
    const filePath = await writeEpub(PACKAGES[1]);
    const before = await metadataOf(filePath);
    const ofOldTitle = (element: string) => /id="(title|collection)"|refines="#(title|collection)"/.test(element);

    await write(filePath, { ...(await scan(filePath)), title: 'A New Title', sortTitle: 'A New Title' });

    expect(await metadataOf(filePath)).toEqual([
      '<dc:title id="t-main">A New Title',
      '<meta refines="#t-main" property="title-type">main',
      '<meta refines="#t-main" property="file-as">A New Title',
      ...before.filter((element) => !ofOldTitle(element)),
    ]);
  });

  it.each(PACKAGES)('removes everything BookOrbit stores from an EPUB $version once it is cleared, and nothing else', async (source) => {
    const filePath = await writeEpub(source);

    await write(filePath, { title: 'Little Nemo' });

    const cleared = await scan(filePath);
    expect(cleared).toMatchObject({
      title: 'Little Nemo',
      subtitle: null,
      authors: [],
      narrators: ['Narrator One'],
      description: null,
      genres: [],
      publishedDate: null,
      publishedYear: null,
      isbn10: null,
      isbn13: null,
      goodreadsId: null,
      amazonId: null,
      seriesName: null,
      seriesIndex: null,
    });
    const remaining = (await metadataOf(filePath)).join('\n');
    for (const kept of ['10.1000/182', 'calibre', 'Illustrator One', 'Narrator One', 'Public domain', '2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c11']) {
      expect(remaining).toContain(kept);
    }
    expect(remaining).not.toContain('McCay');
  });

  it.each(PACKAGES)('reads every edit back from an EPUB $version and stays the same on the next save', async (source) => {
    const filePath = await writeEpub(source);
    const edited: BookWritePayload = {
      ...(await scan(filePath)),
      title: 'A New Title',
      subtitle: 'A New Subtitle',
      authors: [
        { name: 'New Author', sortName: 'Author, New' },
        { name: 'Winsor McCay', sortName: 'McCay, W.' },
      ],
      description: 'Another dream.',
      publisher: 'Publisher Two',
      publishedDate: '1992-08-09',
      publishedYear: 1992,
      language: 'de',
      genres: ['Comics', 'Fantasy'],
      tags: ['dream'],
      isbn10: '0306406152',
      isbn13: '9780306406157',
      goodreadsId: '1',
      amazonId: 'B000000001',
      seriesName: 'Slumberland',
      seriesIndex: '7',
    };

    await write(filePath, edited);
    const first = await metadataOf(filePath);
    const stored = await scan(filePath);
    await write(filePath, stored);

    expect(stored).toEqual(edited);
    expect(await metadataOf(filePath)).toEqual(first);
    expect(new Set(first).size).toBe(first.length);
    const ids = first.flatMap((element) => /^<[^>]* id="([^"]+)"/.exec(element)?.[1] ?? []);
    const refined = first.flatMap((element) => / refines="#([^"]+)"/.exec(element)?.[1] ?? []);
    expect(new Set(ids).size).toBe(ids.length);
    expect(refined.filter((id) => !ids.includes(id))).toEqual([]);
  });
});

describe('EPUB Sort Title round trip', () => {
  const manual: Pick<BookWritePayload, 'sortTitleSource'> = { sortTitleSource: 'manual' };

  it.each(PACKAGES)('reads back the Sort Title it wrote into an EPUB $version', async (source) => {
    const filePath = await writeEpub(source);

    await write(filePath, { ...(await scan(filePath)), sortTitle: 'Nemo, Little', ...manual });

    expect((await scan(filePath)).sortTitle).toBe('Nemo, Little');
    expect(await new EpubFormatExtractor().extract(filePath, { cover: false })).toMatchObject({
      title: expect.any(String),
      sortTitle: 'Nemo, Little',
    });
  });

  it.each(PACKAGES)('stays the same on the next save of an EPUB $version, with nothing duplicated', async (source) => {
    const filePath = await writeEpub(source);
    await write(filePath, { ...(await scan(filePath)), sortTitle: 'Nemo, Little', ...manual });
    const first = await metadataOf(filePath);

    await write(filePath, { ...(await scan(filePath)), sortTitle: 'Nemo, Little', ...manual });

    expect(await metadataOf(filePath)).toEqual(first);
    expect(first.filter((element) => /title_sort|property="file-as">Nemo, Little/.test(element))).toHaveLength(1);
  });

  it('keeps every other refinement of the EPUB 3 title when it replaces the Sort Title', async () => {
    const filePath = await writeEpub(PACKAGES[1]);
    const before = await metadataOf(filePath);

    await write(filePath, { ...(await scan(filePath)), sortTitle: 'Nemo, The Little', ...manual });

    const after = await metadataOf(filePath);
    expect(after.filter((element) => element.includes('refines="#title"'))).toEqual([
      '<meta refines="#title" property="title-type">main',
      '<meta refines="#title" property="display-seq">1',
      '<meta refines="#title" property="file-as">Nemo, The Little',
    ]);
    expect(after.filter((element) => !element.includes('refines="#title"'))).toEqual(
      before.filter((element) => !element.includes('refines="#title"')),
    );
  });

  it('writes both forms into an EPUB 3 whose title has no id and carries no Sort Title', async () => {
    const filePath = await writeEpub({
      version: '3.0',
      uid: 'pub-id',
      metadata: '<dc:identifier id="pub-id">urn:uuid:abc</dc:identifier><dc:title xml:lang="en">The Hobbit</dc:title><dc:language>en</dc:language>',
    });

    await write(filePath, { title: 'The Hobbit', sortTitle: 'Hobbit, The', sortTitleSource: 'auto', language: 'en' });

    expect(await metadataOf(filePath)).toEqual(
      expect.arrayContaining([
        '<meta name="calibre:title_sort" content="Hobbit, The">',
        '<dc:title xml:lang="en" id="t-main">The Hobbit',
        '<meta refines="#t-main" property="file-as">Hobbit, The',
      ]),
    );
    expect((await scan(filePath)).sortTitle).toBe('Hobbit, The');
  });

  it('does not overwrite a Sort Title the file carries when the stored one is automatic', async () => {
    const filePath = await writeEpub(PACKAGES[1]);
    const before = await metadataOf(filePath);

    await write(filePath, { ...(await scan(filePath)), sortTitle: 'Nemo, The Little', sortTitleSource: 'auto' });

    expect(await metadataOf(filePath)).toEqual(before);
    expect((await scan(filePath)).sortTitle).toBe('Little Nemo, The');
  });

  it('writes an embedded Sort Title over the file own', async () => {
    const filePath = await writeEpub(PACKAGES[0]);

    await write(filePath, { ...(await scan(filePath)), sortTitle: 'Nemo, Little', sortTitleSource: 'embedded' });

    expect((await scan(filePath)).sortTitle).toBe('Nemo, Little');
  });

  it.each(PACKAGES)('leaves the Sort Title of an EPUB $version alone when the stored one is blank', async (source) => {
    const filePath = await writeEpub(source);
    const before = await metadataOf(filePath);

    await write(filePath, { ...(await scan(filePath)), sortTitle: '  ', sortTitleSource: 'manual' });
    expect(await metadataOf(filePath)).toEqual(before);

    await write(filePath, { ...(await scan(filePath)), sortTitle: null, sortTitleSource: 'manual' });
    expect(await metadataOf(filePath)).toEqual(before);
  });
});
