import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFInvalidObject, PDFName, PDFRawStream, PDFString } from 'pdf-lib';

import { PdfFormatExtractor } from '../../../metadata/extractors/pdf-format.extractor';
import { createBookWriteFieldMask } from '../../file-write.constants';
import type { BookWritePayload } from '../../interfaces/book-write-payload.interface';
import { PdfFormatWriter } from './pdf-format-writer';

// The pages of the fixture hold no text, and a scan would start an external tool to look for an ISBN.
vi.mock('../../../metadata/lib/pdf-isbn-scan', () => ({ readPdfIsbnHits: vi.fn().mockResolvedValue([]) }));

/** Everything a publisher, Acrobat, Calibre or an archive adds that BookOrbit has no field for, as it is usually laid out. */
const FULL_PACKET = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 9.1-c001 79.675d0f7, 2023/06/11-19:21:16        ">
   <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description rdf:about=""
            xmlns:dc="http://purl.org/dc/elements/1.1/"
            xmlns:xap="http://ns.adobe.com/xap/1.0/"
            xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
            pdf:Trapped="False">
         <dc:format>application/pdf</dc:format>
         <dc:title><rdf:Alt><rdf:li xml:lang="x-default">A Paper &amp; More</rdf:li><rdf:li xml:lang="fr">Un article</rdf:li></rdf:Alt></dc:title>
         <dc:creator><rdf:Seq><rdf:li>First Author</rdf:li><rdf:li>Second Author</rdf:li></rdf:Seq></dc:creator>
         <dc:contributor><rdf:Bag><rdf:li>Editor One</rdf:li></rdf:Bag></dc:contributor>
         <dc:description><rdf:Alt><rdf:li xml:lang="x-default">About &#x201C;physics&#x201D;.</rdf:li></rdf:Alt></dc:description>
         <dc:publisher><rdf:Bag><rdf:li>Publisher One</rdf:li><rdf:li>Publisher Two</rdf:li></rdf:Bag></dc:publisher>
         <dc:date><rdf:Seq><rdf:li>1991-07</rdf:li></rdf:Seq></dc:date>
         <dc:language><rdf:Bag><rdf:li>en</rdf:li><rdf:li>fr</rdf:li></rdf:Bag></dc:language>
         <dc:subject><rdf:Bag><rdf:li>Physics</rdf:li><rdf:li>Astronomy</rdf:li></rdf:Bag></dc:subject>
         <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">CC BY 4.0</rdf:li></rdf:Alt></dc:rights>
         <dc:identifier>doi:10.1000/182</dc:identifier>
         <dc:source>0012</dc:source>
         <xap:CreatorTool>LaTeX with hyperref</xap:CreatorTool>
         <xap:CreateDate>2020-01-02T03:04:05Z</xap:CreateDate>
         <xap:ModifyDate>2020-01-02T03:04:05Z</xap:ModifyDate>
         <xap:MetadataDate>2020-01-02T03:04:05Z</xap:MetadataDate>
         <pdf:Producer>pdfTeX-1.40.21</pdf:Producer>
         <pdf:Keywords>alpha, beta</pdf:Keywords>
      </rdf:Description>
      <rdf:Description rdf:about="" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#">
         <!-- history -->
         <xmpMM:DocumentID>uuid:2f0d8a52-9b6e-4a0e-8f6f-0d4b1f6a7c11</xmpMM:DocumentID>
         <xmpMM:History><rdf:Seq><rdf:li rdf:parseType="Resource"><stEvt:action>converted</stEvt:action></rdf:li></rdf:Seq></xmpMM:History>
      </rdf:Description>
      <rdf:Description rdf:about="" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/" prism:doi='10.1000/"182"' prism:publicationName="Journal"/>
      <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
      <rdf:Description rdf:about="" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/"><xmpRights:Marked>True</xmpRights:Marked></rdf:Description>
      <rdf:Description rdf:about="" xmlns:calibre="http://calibre-ebook.com/xmp-namespace"><calibre:timestamp>2021-01-01</calibre:timestamp></rdf:Description>
   </rdf:RDF>
</x:xmpmeta>
                                                                                                    
<?xpacket end="w"?>`;

const FULL_INFO = {
  Title: 'A Paper & More',
  Author: 'First Author; Second Author',
  Subject: 'Journal, vol. 1',
  Keywords: 'gamma, delta',
  Creator: 'LaTeX with hyperref',
  Producer: 'pdfTeX-1.40.21',
  CreationDate: 'D:20200102030405Z',
  ModDate: 'D:20200102030405Z',
  DOI: '10.1000/182',
  'PTEX.Fullbanner': 'This is pdfTeX',
};

const inspector = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  preserveOrder: true,
  textNodeName: '#text',
  parseTagValue: false,
  htmlEntities: true,
});

type OrderedNode = Record<string, unknown>;

let testRoot: string;

beforeEach(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'bookorbit-pdf-write-'));
});

afterEach(async () => {
  await rm(testRoot, { recursive: true, force: true });
});

async function createPdf({ info, packet }: { info?: Record<string, string>; packet?: string | Buffer }): Promise<string> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 200]);
  if (info) {
    const dict = doc.context.obj({});
    for (const [key, value] of Object.entries(info))
      dict.set(PDFName.of(key), value.startsWith('D:') ? PDFString.of(value) : PDFHexString.fromText(value));
    doc.context.trailerInfo.Info = doc.context.register(dict);
  }
  if (packet !== undefined) {
    const stream = doc.context.stream(Buffer.from(packet as string), { Type: 'Metadata', Subtype: 'XML' });
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(stream));
  }
  const filePath = join(testRoot, 'paper.pdf');
  await writeFile(filePath, await doc.save());
  return filePath;
}

async function open(filePath: string): Promise<PDFDocument> {
  return PDFDocument.load(await readFile(filePath), { updateMetadata: false });
}

async function packetOf(filePath: string): Promise<string> {
  const doc = await open(filePath);
  const stream = doc.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream;
  return Buffer.from(stream.contents).toString('utf-8');
}

async function infoOf(filePath: string): Promise<Record<string, string>> {
  const doc = await open(filePath);
  const dict = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  return Object.fromEntries(dict.entries().map(([key, value]) => [key.decodeText(), (value as PDFString).decodeText()]));
}

function describeNode(node: OrderedNode): string {
  const tag = Object.keys(node).find((key) => key !== ':@') ?? '';
  if (tag === '#text') return String(node['#text']);
  const attrs = Object.entries((node[':@'] ?? {}) as Record<string, string>).map(([name, value]) => `${name}=${value}`);
  return `${[tag, ...attrs].join(' ')}(${(node[tag] as OrderedNode[]).map(describeNode).join(' ')})`;
}

/** Every property of the packet, in document order, whether it is written as an element or as an attribute. */
function propertiesOf(packet: string): string[] {
  expect(XMLValidator.validate(packet.slice(packet.indexOf('<x:xmpmeta'), packet.lastIndexOf('</x:xmpmeta>') + 12))).toBe(true);
  const find = (nodes: OrderedNode[], tag: string) => nodes.filter((node) => tag in node);
  const rdf = find(find(inspector.parse(packet) as OrderedNode[], 'x:xmpmeta')[0]['x:xmpmeta'] as OrderedNode[], 'rdf:RDF')[0][
    'rdf:RDF'
  ] as OrderedNode[];
  return find(rdf, 'rdf:Description').flatMap((description) => [
    ...Object.entries((description[':@'] ?? {}) as Record<string, string>)
      .filter(([name]) => !name.startsWith('@xmlns') && name !== '@rdf:about')
      .map(([name, value]) => `${name}=${value}`),
    ...(description['rdf:Description'] as OrderedNode[]).map(describeNode),
  ]);
}

function without(info: Record<string, string>, ...keys: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(info).filter(([key]) => !keys.includes(key)));
}

const CHANGES_ON_EVERY_SAVE = /^(xap|xmp):(ModifyDate|MetadataDate)|^bookorbit:pageCount/;

async function tagsOf(filePath: string): Promise<{ xmp: string[]; info: Record<string, string> }> {
  return {
    xmp: propertiesOf(await packetOf(filePath)).filter((property) => !CHANGES_ON_EVERY_SAVE.test(property)),
    info: without(await infoOf(filePath), 'ModDate'),
  };
}

/** What a scan stores for the file, in the shape write-back loads it again. */
async function scan(filePath: string): Promise<BookWritePayload> {
  const data = (await new PdfFormatExtractor().extract(filePath, { cover: false }))!;
  return { ...(data as BookWritePayload), genres: [...data.genres].sort(), tags: [...data.tags].sort() };
}

async function write(filePath: string, payload: BookWritePayload): Promise<void> {
  const result = await new PdfFormatWriter().write(filePath, payload, { fieldMask: createBookWriteFieldMask(), dryRun: false });
  expect(result.status).toBe('success');
}

// Keep the input spelling verbatim. PDFName.of would decode the escapes before the writer sees them.
function rawName(name: string): PDFInvalidObject {
  return PDFInvalidObject.of(Buffer.from(`/${name}`));
}

async function roundTripFont(doc: PDFDocument, font: PDFDict, useObjectStreams: boolean): Promise<PDFDict> {
  const key = PDFName.of('F1');
  doc.addPage().node.setFontDictionary(key, doc.context.register(font));
  const filePath = join(testRoot, 'font.pdf');
  await writeFile(filePath, await doc.save({ useObjectStreams }));

  const result = await new PdfFormatWriter().write(filePath, { title: 'Revised' }, { fieldMask: new Set(['title']), dryRun: false });
  expect(result.status).toBe('success');

  const saved = await open(filePath);
  expect(saved.getTitle()).toBe('Revised');
  return saved.getPage(0).node.Resources()!.lookup(PDFName.Font, PDFDict).lookup(key, PDFDict);
}

describe('PDF metadata round trip', () => {
  it.each(['Identity-H', 'Identity#2DH', 'Identity#2dH'])('preserves the font encoding /%s when editing the title', async (encoding) => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = doc.context.obj({ Type: 'Font', Subtype: 'Type0', Encoding: rawName(encoding) });

    const savedFont = await roundTripFont(doc, font, false);

    expect(savedFont.lookup(PDFName.of('Encoding'), PDFName).decodeText()).toBe('Identity-H');
  });

  it('decodes glyph name escapes exactly once in compressed objects', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const encoding = doc.context.obj({ Type: 'Encoding', Differences: [0, rawName('#2enotdef'), rawName('f#5fi'), rawName('f#235fi')] });
    const font = doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: encoding });

    const savedFont = await roundTripFont(doc, font, true);

    const differences = savedFont.lookup(PDFName.of('Encoding'), PDFDict).lookup(PDFName.of('Differences'), PDFArray);
    expect(differences.asArray().map(String)).toEqual(['0', '/.notdef', '/f_i', '/f#235fi']);
  });

  it('changes nothing in a fully tagged PDF when nothing was edited', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });
    const before = await tagsOf(filePath);

    await write(filePath, await scan(filePath));

    expect(await tagsOf(filePath)).toEqual(before);
  });

  it('keeps every Info entry of a PDF without XMP when nothing was edited', async () => {
    const filePath = await createPdf({ info: FULL_INFO });

    await write(filePath, await scan(filePath));

    const info = await infoOf(filePath);
    expect(without(info, 'ModDate')).toEqual(without(FULL_INFO, 'ModDate'));
    expect(info.ModDate).not.toBe(FULL_INFO.ModDate);
  });

  it('replaces only the edited title', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });
    const before = await tagsOf(filePath);

    await write(filePath, { ...(await scan(filePath)), title: 'A "New" Title <1>' });

    const after = await tagsOf(filePath);
    expect(after.info).toEqual({ ...before.info, Title: 'A "New" Title <1>' });
    expect(after.xmp).toEqual(
      before.xmp.map((property) =>
        property.startsWith('dc:title(') ? 'dc:title(rdf:Alt(rdf:li @xml:lang=x-default(A "New" Title <1>)))' : property,
      ),
    );
  });

  it('reads every edit back, gives the same file again on the next save and keeps what it does not store', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });
    const edited: BookWritePayload = {
      ...(await scan(filePath)),
      title: 'A New Title',
      subtitle: 'A New Subtitle',
      authors: [
        { name: 'New Author', sortName: null },
        { name: 'First Author', sortName: null },
      ],
      description: 'Another abstract.',
      publisher: 'Publisher Three',
      publishedDate: '1992-08-09',
      publishedYear: 1992,
      language: 'de',
      genres: ['Geology', 'Physics'],
      tags: ['alpha', 'epsilon'],
      isbn10: '0306406152',
      isbn13: '9780306406157',
      pageCount: 12,
      rating: 4,
      goodreadsId: '1',
      seriesName: 'Papers',
      seriesIndex: '7',
    };

    await write(filePath, edited);
    const first = await tagsOf(filePath);
    const size = (await readFile(filePath)).length;
    const stored = await scan(filePath);
    await write(filePath, stored);

    expect(stored).toEqual(edited);
    expect(await tagsOf(filePath)).toEqual(first);
    expect((await readFile(filePath)).length).toBe(size);
    expect(first.info).toEqual({
      ...FULL_INFO,
      ModDate: undefined,
      Title: 'A New Title',
      Author: 'New Author, First Author',
      Subject: 'Another abstract.',
      Keywords: 'gamma, delta, Geology, Physics, alpha, epsilon',
    });
    expect(first.xmp).toEqual(
      expect.arrayContaining([
        'dc:publisher(rdf:Bag(rdf:li(Publisher Three) rdf:li(Publisher Two)))',
        'dc:language(rdf:Bag(rdf:li(de) rdf:li(fr)))',
        'dc:subject(rdf:Bag(rdf:li(Physics) rdf:li(Geology)))',
        'pdf:Keywords(alpha, epsilon)',
        'dc:rights(rdf:Alt(rdf:li @xml:lang=x-default(CC BY 4.0)))',
        'dc:identifier(doi:10.1000/182)',
        '@prism:doi=10.1000/"182"',
        'xap:CreatorTool(LaTeX with hyperref)',
        'pdfaid:part(2)',
      ]),
    );
  });

  it('removes everything BookOrbit stores once it is cleared, and nothing else', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });
    const isStored = (property: string) => /^(dc:(title|creator|description|publisher|date|language|subject)|pdf:Keywords)\(/.test(property);
    const before = await tagsOf(filePath);

    await write(filePath, {});

    const after = await tagsOf(filePath);
    expect(after.xmp).toEqual(before.xmp.filter((property) => !isStored(property)));
    // The journal was never the description a scan took from the packet, nor were the keywords its tags.
    expect(after.info).toEqual(without(before.info, 'Title', 'Author'));
    expect(await scan(filePath)).toMatchObject({
      authors: [],
      description: null,
      publisher: null,
      publishedYear: null,
      genres: [],
      tags: [],
      pageCount: null,
    });
  });

  it('clears what a scan took from the Info entries of a PDF without XMP', async () => {
    const filePath = await createPdf({ info: FULL_INFO });

    await write(filePath, {});

    expect(without(await infoOf(filePath), 'ModDate')).toEqual(without(FULL_INFO, 'ModDate', 'Title', 'Author', 'Subject', 'Keywords'));
  });

  it('does not count the pages again after the page count was cleared', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });
    const scanned = await scan(filePath);
    expect(scanned.pageCount).toBe(1);

    await write(filePath, { ...scanned, pageCount: null });
    expect((await scan(filePath)).pageCount).toBeNull();

    await write(filePath, await scan(filePath));
    expect((await scan(filePath)).pageCount).toBeNull();
  });

  it('writes one date of change, under the prefix the packet uses', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });

    await write(filePath, await scan(filePath));

    const packet = await packetOf(filePath);
    const modified = (await open(filePath)).getModificationDate()!;
    expect(packet).not.toContain('xmp:ModifyDate');
    const written = /<xap:ModifyDate>([^<]+)</.exec(packet)![1];
    expect(Math.floor(new Date(written).getTime() / 1000)).toBe(modified.getTime() / 1000);
    expect(/<xap:MetadataDate>([^<]+)</.exec(packet)![1]).toBe(written);
  });

  it('keeps a creation date but moves one that an earlier version replaced with the publication date', async () => {
    const packet = FULL_PACKET.replace('1991-07<', '1991-07-15<');
    const creationDateAfter = async (info: Record<string, string>, payload: BookWritePayload) => {
      const filePath = await createPdf({ info, packet });
      await write(filePath, { ...(await scan(filePath)), ...payload });
      return (await infoOf(filePath)).CreationDate;
    };
    const overwritten = { Creator: 'bookorbit', CreationDate: 'D:19910715000000Z' };

    expect(await creationDateAfter(FULL_INFO, { publishedDate: '1992-08-09', publishedYear: 1992 })).toBe(FULL_INFO.CreationDate);
    expect(await creationDateAfter(overwritten, {})).toBe(overwritten.CreationDate);
    expect(await creationDateAfter(overwritten, { publishedDate: '1992-08-09', publishedYear: 1992 })).toBe('D:19920809000000Z');
    expect(await creationDateAfter(overwritten, { publishedDate: null, publishedYear: null })).toBeUndefined();
    expect(await creationDateAfter(overwritten, { publishedDate: '1928-07-01', publishedDatePrecision: 'month', publishedYear: 1928 })).toBe(
      'D:19280701000000Z',
    );
  });

  it('states a date known to the month without a day, once and the same on every save', async () => {
    const filePath = await createPdf({ info: FULL_INFO, packet: FULL_PACKET });
    const issue = { ...(await scan(filePath)), publishedDate: '1928-07-01', publishedDatePrecision: 'month' as const, publishedYear: 1928 };

    await write(filePath, issue);
    const first = await packetOf(filePath);
    await write(filePath, issue);

    for (const packet of [first, await packetOf(filePath)]) {
      expect(packet).toContain('>1928-07<');
      expect(packet).not.toContain('1928-07-01');
    }
    expect((await scan(filePath)).publishedYear).toBe(1928);
  });

  describe('packets in unusual shape', () => {
    const wrap = (body: string) =>
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${body}</rdf:RDF></x:xmpmeta>`;

    it('keeps the properties of a UTF-16 packet', async () => {
      const filePath = await createPdf({ packet: Buffer.from(`\uFEFF<?xml version="1.0" encoding="UTF-16"?>${FULL_PACKET}`, 'utf16le') });
      const scanned = await scan(filePath);
      expect(scanned.title).toBe('A Paper & More');

      await write(filePath, scanned);

      expect((await tagsOf(filePath)).xmp).toContain('dc:identifier(doi:10.1000/182)');
      expect(await packetOf(filePath)).not.toContain('UTF-16');
      expect(await scan(filePath)).toEqual(scanned);
    });

    it('moves a property from an attribute to an element once BookOrbit has a value for it', async () => {
      const filePath = await createPdf({
        packet: wrap(
          '<rdf:Description rdf:about="uuid:1" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" dc:title="Old" dc:source="journal" xmp:ModifyDate="2020-01-01T00:00:00Z"/>',
        ),
      });

      await write(filePath, { title: 'New' });

      const packet = await packetOf(filePath);
      expect(packet.match(/dc:title/g)).toHaveLength(2);
      expect(packet).toContain('dc:source="journal"');
      expect(packet).not.toContain('2020-01-01');
      expect(packet.match(/xmp:ModifyDate/g)).toHaveLength(1);
      expect(packet.match(/rdf:about="uuid:1"/g)).toHaveLength(2);
      expect((await scan(filePath)).title).toBe('New');
    });

    it('finds a property under another prefix and writes it under the one a scan reads', async () => {
      const filePath = await createPdf({
        packet: wrap(
          '<rdf:Description rdf:about="" xmlns:ns1="http://purl.org/dc/elements/1.1/"><ns1:title>Old</ns1:title><ns1:rights>CC BY</ns1:rights></rdf:Description>',
        ),
      });

      await write(filePath, { title: 'New' });

      const properties = (await tagsOf(filePath)).xmp;
      expect(properties).toEqual(expect.arrayContaining(['ns1:rights(CC BY)']));
      expect(properties.filter((property) => property.includes('title'))).toEqual([expect.stringMatching(/^dc:title.*\(New\)$/)]);
      expect((await scan(filePath)).title).toBe('New');
    });

    it('repairs a lone ampersand and keeps the rest', async () => {
      const filePath = await createPdf({ packet: FULL_PACKET.replace('CC BY 4.0', 'Black & White') });

      await write(filePath, await scan(filePath));

      expect((await tagsOf(filePath)).xmp).toContain('dc:rights(rdf:Alt(rdf:li @xml:lang=x-default(Black & White)))');
    });

    it.each([
      ['cut off', FULL_PACKET.slice(0, FULL_PACKET.indexOf('</rdf:RDF>'))],
      ['not well formed', wrap('<rdf:Description><dc:title>Old</dc:creator></rdf:Description>')],
      ['empty', ''],
      ['not XML at all', 'PK\u0003\u0004'],
      ['nested far too deep', wrap(`<rdf:Description>${'<a>'.repeat(5000)}${'</a>'.repeat(5000)}</rdf:Description>`)],
      ['far too large', wrap(`<rdf:Description>${'<a>history</a>'.repeat(700_000)}</rdf:Description>`)],
    ])('starts a new packet in place of one that is %s', async (_, packet) => {
      const filePath = await createPdf({ info: FULL_INFO, packet });

      await write(filePath, { title: 'New', authors: [{ name: 'New Author', sortName: null }] });

      expect(propertiesOf(await packetOf(filePath))).toEqual(expect.arrayContaining(['dc:title(New)', 'dc:creator(rdf:Seq(rdf:li(New Author)))']));
      expect(await scan(filePath)).toMatchObject({ title: 'New', authors: [{ name: 'New Author', sortName: null }] });
    });
  });

  it('keeps a PDF/A-1 file free of object streams, which that standard does not allow', async () => {
    const hasObjectStreams = async (part: string) => {
      const filePath = await createPdf({ packet: FULL_PACKET.replace('<pdfaid:part>2<', `<pdfaid:part>${part}<`) });
      await write(filePath, await scan(filePath));
      return (await readFile(filePath, 'latin1')).includes('/ObjStm');
    };

    expect(await hasObjectStreams('1')).toBe(false);
    expect(await hasObjectStreams('2')).toBe(true);
  });

  it('writes a PDF whose Info entries have the wrong type', async () => {
    const filePath = await createPdf({ info: FULL_INFO });
    const doc = await open(filePath);
    doc.context.lookup(doc.context.trailerInfo.Info, PDFDict).set(PDFName.of('Keywords'), PDFName.of('broken'));
    await writeFile(filePath, await doc.save());

    await write(filePath, { title: 'New', tags: ['one'] });

    expect(await infoOf(filePath)).toMatchObject({ Title: 'New', Keywords: 'one' });
  });
});
