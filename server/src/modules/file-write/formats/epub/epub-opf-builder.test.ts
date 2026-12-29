import { XMLParser } from 'fast-xml-parser';

import type { BookWritePayload } from '../../interfaces/book-write-payload.interface';
import { build } from './epub-opf-builder';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: false,
  preserveOrder: true,
  textNodeName: '#text',
  isArray: (name) => ['dc:creator', 'dc:identifier', 'dc:subject', 'dc:title', 'meta'].includes(name),
});

const inspector = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  preserveOrder: true,
  textNodeName: '#text',
  parseTagValue: false,
});

const OPF_NS = 'http://www.idpf.org/2007/opf';
const DC_NS = 'http://purl.org/dc/elements/1.1/';

type OrderedNode = Record<string, unknown>;

interface MetadataElement {
  tag: string;
  attrs: Record<string, string>;
  text: string;
}

function tagOf(node: OrderedNode): string {
  return Object.keys(node).find((key) => key !== ':@') ?? '';
}

function childrenOf(nodes: OrderedNode[], localName: string): OrderedNode[] {
  const node = nodes.find((candidate) => tagOf(candidate).split(':').at(-1) === localName);
  if (!node) throw new Error(`Missing <${localName}> in OPF`);
  return node[tagOf(node)] as OrderedNode[];
}

function metadataElements(opfXml: string): MetadataElement[] {
  const packageChildren = childrenOf(inspector.parse(opfXml) as OrderedNode[], 'package');
  return childrenOf(packageChildren, 'metadata').map((node) => {
    const tag = tagOf(node);
    const text = (node[tag] as OrderedNode[]).map((child) => (typeof child['#text'] === 'string' ? child['#text'] : '')).join('');
    return { tag, attrs: (node[':@'] ?? {}) as Record<string, string>, text };
  });
}

function duplicatedElements(elements: MetadataElement[]): string[] {
  const serialized = elements.map((element) => JSON.stringify(element));
  return serialized.filter((element, index) => serialized.indexOf(element) !== index);
}

// `prefix` is what the file binds the OPF namespace to; '' is the usual default namespace.
function opfDocument(version: '2.0' | '3.0', prefix: string, metadata: (p: string) => string, packageAttrs = `xmlns:dc="${DC_NS}"`): string {
  const p = prefix ? `${prefix}:` : '';
  const opfBinding = prefix ? `xmlns:${prefix}` : 'xmlns';
  return `<?xml version="1.0" encoding="utf-8"?>
<${p}package ${opfBinding}="${OPF_NS}" ${packageAttrs} version="${version}" unique-identifier="uid">
  <${p}metadata>${metadata(p)}
  </${p}metadata>
  <${p}manifest><${p}item id="cover-image" href="cover.jpg" media-type="image/jpeg" /></${p}manifest>
</${p}package>`;
}

function sourceMetadata(p: string): string {
  return `
    <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
    <dc:title>Old title</dc:title>
    <dc:creator>Old Author</dc:creator>
    <dc:language>pt</dc:language>
    <${p}meta name="cover" content="cover-image" />
    <${p}meta name="calibre:timestamp" content="2020-01-01T00:00:00+00:00" />`;
}

function saveRepeatedly(opfXml: string, payload: BookWritePayload, saves: number): string[] {
  const outputs: string[] = [];
  let current = opfXml;
  for (let save = 0; save < saves; save += 1) {
    current = build(current, payload).newOpfXml;
    outputs.push(current);
  }
  return outputs;
}

const FULL_PAYLOAD: BookWritePayload = {
  title: 'Dune',
  subtitle: 'Book One',
  description: 'Arrakis',
  publisher: 'Ace',
  publishedDate: '1965-08-01',
  language: 'en',
  pageCount: 412,
  seriesName: 'Dune Chronicles',
  seriesIndex: '1',
  isbn10: '0441172717',
  isbn13: '9780441172719',
  rating: 5,
  authors: [
    { name: 'Frank Herbert', sortName: 'Herbert, Frank' },
    { name: 'Brian Herbert', sortName: null },
  ],
  genres: ['Science Fiction', 'Classic'],
  tags: ['space', 'desert'],
  goodreadsId: '44767458',
  customMetadata: [{ fieldId: 1, key: 'original_title', label: 'Original Title', type: 'text', displayOrder: 0, value: 'Dune' }],
};

describe('epub-opf-builder', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('throws on unsupported package version', () => {
    const opf = `<package version="1.0"><metadata></metadata></package>`;

    expect(() => build(opf, { title: 'Book' })).toThrow('Unsupported EPUB version: "1.0"');
  });

  it('rewrites metadata for EPUB3, preserves UID, and appends required namespace prefix', () => {
    const opf = `
      <package version="3.0" unique-identifier="uid">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <dc:title>Old</dc:title>
          <dc:creator id="creator-old">Old Author</dc:creator>
          <meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>
          <meta name="calibre:series" content="Old Series" />
        </metadata>
      </package>
    `;

    const result = build(opf, {
      title: 'New Title',
      subtitle: 'Sub',
      authors: [{ name: 'Frank Herbert', sortName: 'Herbert, Frank' }],
      genres: ['Sci-Fi'],
      seriesName: 'Dune',
      seriesIndex: '5.10',
      tags: ['Classic'],
    });

    expect(result.newOpfXml).toContain('bookorbit: https://bookorbit.app/metadata/1.0/');
    expect(result.newOpfXml).toContain('urn:uuid:abc');
    expect(result.newOpfXml).toContain('New Title');
    expect(result.newOpfXml).toContain('Frank Herbert');
    expect(result.newOpfXml).toContain('belongs-to-collection');
    expect(result.newOpfXml).toContain('content="5.10"');
    expect(result.newOpfXml).toContain('>5.10</meta>');
    expect(result.newOpfXml).toContain('dcterms:modified');
    expect(result.newOpfXml).toContain('2026-01-02T03:04:05.000Z');
    expect(result.newOpfXml).not.toContain('Old Author');
    expect(result.newOpfXml).not.toContain('Old Series');
    expect(result.fieldsWritten).toEqual(['title', 'subtitle', 'authors', 'genres', 'seriesName', 'seriesIndex', 'tags']);
  });

  it('writes provider IDs using opf:scheme attribute format', () => {
    const opf = `
      <package version="2.0" unique-identifier="uid">
        <metadata xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
        </metadata>
      </package>
    `;

    const result = build(opf, {
      googleBooksId: 'RPyFDwAAQBAJ',
      amazonId: '198893706X',
      goodreadsId: '42129393',
      openLibraryId: 'OL20652610W',
      hardcoverId: 'new-orleans-rush',
      hardcoverEditionId: '8941973',
      ranobedbId: 'ranobe-1',
      itunesId: '123456789',
    });

    expect(result.newOpfXml).toContain('opf:scheme="GOOGLE"');
    expect(result.newOpfXml).toContain('>RPyFDwAAQBAJ<');
    expect(result.newOpfXml).toContain('opf:scheme="AMAZON"');
    expect(result.newOpfXml).toContain('>198893706X<');
    expect(result.newOpfXml).toContain('opf:scheme="GOODREADS"');
    expect(result.newOpfXml).toContain('opf:scheme="OPENLIBRARY"');
    expect(result.newOpfXml).toContain('opf:scheme="HARDCOVER"');
    expect(result.newOpfXml).toContain('opf:scheme="HARDCOVER_EDITION"');
    expect(result.newOpfXml).toContain('>8941973<');
    expect(result.newOpfXml).toContain('opf:scheme="RANOBEDB"');
    expect(result.newOpfXml).toContain('>ranobe-1<');
    expect(result.newOpfXml).toContain('opf:scheme="ITUNES"');
    // Must not use old urn: prefix style
    expect(result.newOpfXml).not.toContain('urn:google:');
    expect(result.newOpfXml).not.toContain('urn:amazon:');
    expect(result.newOpfXml).not.toContain('urn:goodreads:');
  });

  it('adds xmlns:opf to <package> when not already declared', () => {
    const opf = `
      <package version="3.0" unique-identifier="uid">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
        </metadata>
      </package>
    `;

    const result = build(opf, { googleBooksId: 'testId' });

    expect(result.newOpfXml).toContain('xmlns:opf="http://www.idpf.org/2007/opf"');
  });

  it('does not duplicate xmlns:opf when already present on <package>', () => {
    const opf = `
      <package version="2.0" unique-identifier="uid" xmlns:opf="http://www.idpf.org/2007/opf">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
        </metadata>
      </package>
    `;

    const result = build(opf, { googleBooksId: 'testId' });

    const count = (result.newOpfXml.match(/xmlns:opf/g) ?? []).length;
    expect(count).toBe(1);
  });

  it('adds xmlns:dc to <package> when source declarations are scoped to replaced metadata elements', () => {
    const opf = `
      <package version="3.0" unique-identifier="uid" xmlns="http://www.idpf.org/2007/opf">
        <metadata xmlns:opf="http://www.idpf.org/2007/opf">
          <dc:identifier xmlns:dc="http://purl.org/dc/elements/1.1/" id="uid">urn:uuid:abc</dc:identifier>
          <dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Old title</dc:title>
          <dc:publisher xmlns:dc="http://purl.org/dc/elements/1.1/">Old publisher</dc:publisher>
        </metadata>
      </package>
    `;

    const result = build(opf, { title: 'Replacement', publisher: 'New publisher', language: 'en' });
    const packageTag = result.newOpfXml.match(/<package\b[^>]*>/)?.[0];

    expect(packageTag).toContain('xmlns:dc="http://purl.org/dc/elements/1.1/"');
    expect(result.newOpfXml).toContain('<dc:title id="t-main">Replacement</dc:title>');
    expect(result.newOpfXml).toContain('<dc:publisher>New publisher</dc:publisher>');
    expect(result.newOpfXml).toContain('<dc:language>en</dc:language>');
  });

  it('does not duplicate xmlns:dc when already declared on <package>', () => {
    const opf = `
      <package version="3.0" unique-identifier="uid" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <dc:title>Old title</dc:title>
        </metadata>
      </package>
    `;

    const result = build(opf, { title: 'Replacement' });

    expect(result.newOpfXml.match(/xmlns:dc=/g)).toHaveLength(1);
  });

  it('preserves an existing xmlns:dc binding on <package>', () => {
    const opf = `
      <package version="2.0" unique-identifier="uid" xmlns:dc="urn:publisher:dc">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <dc:title>Old title</dc:title>
        </metadata>
      </package>
    `;

    const result = build(opf, { title: 'Replacement' });
    const packageTag = result.newOpfXml.match(/<package\b[^>]*>/)?.[0];

    expect(packageTag).toContain('xmlns:dc="urn:publisher:dc"');
    expect(packageTag).not.toContain('xmlns:dc="http://purl.org/dc/elements/1.1/"');
  });

  it('strips legacy urn: provider identifiers and replaces with opf:scheme format', () => {
    const opf = `
      <package version="2.0" unique-identifier="uid" xmlns:opf="http://www.idpf.org/2007/opf">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <dc:identifier>urn:google:OLD_VALUE</dc:identifier>
          <dc:identifier>urn:amazon:OLD_ASIN</dc:identifier>
        </metadata>
      </package>
    `;

    const result = build(opf, { googleBooksId: 'NEW_GOOGLE', amazonId: 'NEW_ASIN' });

    expect(result.newOpfXml).toContain('opf:scheme="GOOGLE"');
    expect(result.newOpfXml).toContain('>NEW_GOOGLE<');
    expect(result.newOpfXml).not.toContain('urn:google:');
    expect(result.newOpfXml).not.toContain('OLD_VALUE');
    expect(result.newOpfXml).not.toContain('OLD_ASIN');
  });

  it('supports OPF documents with opf:metadata element', () => {
    const opf = `
      <package version="2.0" unique-identifier="uid">
        <opf:metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <dc:title>Old</dc:title>
        </opf:metadata>
      </package>
    `;

    const result = build(opf, { title: 'Replacement' });

    expect(result.newOpfXml).toContain('<opf:metadata>');
    expect(result.newOpfXml).toContain('Replacement');
    expect(result.newOpfXml).toContain('urn:uuid:abc');

    const parsed = parser.parse(result.newOpfXml) as Record<string, unknown>[];
    expect(parsed.length).toBeGreaterThan(0);
  });

  it('preserves explicit OPF prefixes when the whole package is namespaced', () => {
    const opf = `
      <opf:package xmlns:opf="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0" unique-identifier="uid">
        <opf:metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <dc:title>Old</dc:title>
          <opf:meta name="cover" content="cover" />
        </opf:metadata>
        <opf:manifest><opf:item id="cover" href="cover.jpg" media-type="image/jpeg" /></opf:manifest>
      </opf:package>
    `;

    const result = build(opf, { title: 'Replacement', subtitle: 'Subtitle' });

    expect(result.newOpfXml).toContain('<opf:package');
    expect(result.newOpfXml).toContain('<opf:metadata>');
    expect(result.newOpfXml).toContain('<opf:meta name="bookorbit:subtitle" content="Subtitle"></opf:meta>');
    expect(result.newOpfXml).toContain('<opf:meta name="cover" content="cover"></opf:meta>');
    expect(result.newOpfXml).toContain('<opf:manifest><opf:item');
    expect(result.newOpfXml).not.toContain('<meta name="bookorbit:subtitle"');
  });

  it('writes EPUB2-only BookOrbit metadata fields and preserves omitted values', () => {
    const opf = `
      <package version="2.0" unique-identifier="uid">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
        </metadata>
      </package>
    `;

    const result = build(opf, {
      subtitle: 'Book One',
      isbn10: '0441172717',
      isbn13: '9780441172719',
      pageCount: 412,
      rating: 5,
      tags: ['classic', 'space'],
      publishedYear: 1965,
      language: 'en',
      publisher: 'Ace',
      description: 'Arrakis',
    });

    expect(result.newOpfXml).toContain('meta name="bookorbit:subtitle" content="Book One"');
    expect(result.newOpfXml).toContain('meta name="bookorbit:isbn10" content="0441172717"');
    expect(result.newOpfXml).toContain('meta name="bookorbit:page_count" content="412"');
    expect(result.newOpfXml).toContain('meta name="bookorbit:rating" content="5"');
    expect(result.newOpfXml).toContain('classic');
    expect(result.newOpfXml).toContain('urn:isbn:9780441172719');
    expect(result.fieldsWritten).toEqual(
      expect.arrayContaining([
        'subtitle',
        'description',
        'publisher',
        'publishedYear',
        'language',
        'pageCount',
        'isbn10',
        'isbn13',
        'rating',
        'tags',
      ]),
    );
    expect(result.fieldsWritten).toHaveLength(10);
  });

  it('writes stable custom metadata tags and reports written custom fields', () => {
    const opf = `
      <package version="3.0" unique-identifier="uid">
        <metadata>
          <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
          <meta property="bookorbit:custom:old_field">Old</meta>
        </metadata>
      </package>
    `;

    const result = build(opf, {
      customMetadata: [
        { fieldId: 1, key: 'original_title', label: 'Original Title', type: 'text', displayOrder: 0, value: 'Le Comte de Monte-Cristo' },
        { fieldId: 2, key: 'translated', label: 'Translated', type: 'boolean', displayOrder: 1, value: false },
        { fieldId: 3, key: 'empty_field', label: 'Empty Field', type: 'text', displayOrder: 2, value: null },
      ],
    });

    expect(result.newOpfXml).toContain('property="bookorbit:custom:original_title"');
    expect(result.newOpfXml).toContain('Le Comte de Monte-Cristo');
    expect(result.newOpfXml).toContain('property="bookorbit:custom:translated"');
    expect(result.newOpfXml).toContain('>false<');
    expect(result.newOpfXml).not.toContain('old_field');
    expect(result.newOpfXml).not.toContain('empty_field');
    expect(result.fieldsWritten).toEqual(['customMetadata:original_title', 'customMetadata:translated']);
  });

  describe('repeated saves', () => {
    const shapes = [
      { shape: 'an unprefixed EPUB 2 package', version: '2.0', prefix: '' },
      { shape: 'an opf-prefixed EPUB 2 package', version: '2.0', prefix: 'opf' },
      { shape: 'an ns0-prefixed EPUB 2 package', version: '2.0', prefix: 'ns0' },
      { shape: 'an unprefixed EPUB 3 package', version: '3.0', prefix: '' },
      { shape: 'an opf-prefixed EPUB 3 package', version: '3.0', prefix: 'opf' },
      { shape: 'an ns0-prefixed EPUB 3 package', version: '3.0', prefix: 'ns0' },
    ] as const;

    it.each(shapes)('writes the same document on every save of $shape', ({ version, prefix }) => {
      const [first, second, third] = saveRepeatedly(opfDocument(version, prefix, sourceMetadata), FULL_PAYLOAD, 3);

      expect(second).toBe(first);
      expect(third).toBe(first);
    });

    it.each(shapes)('writes every value once into $shape', ({ version, prefix }) => {
      const elements = metadataElements(saveRepeatedly(opfDocument(version, prefix, sourceMetadata), FULL_PAYLOAD, 3)[2]);

      expect(duplicatedElements(elements)).toEqual([]);
      expect(elements.filter((element) => element.attrs.name === 'cover')).toHaveLength(1);
      expect(elements.filter((element) => element.attrs.name === 'calibre:timestamp')).toHaveLength(1);
    });

    it('keeps one bookorbit:isbn10 entry while unrelated fields are saved one after another', () => {
      const titleFix: BookWritePayload = { title: 'Titulo', publisher: 'Editora', language: 'pt', isbn10: '9722623702', genres: ['Romance'] };
      const authorFix: BookWritePayload = { ...titleFix, authors: [{ name: 'Autor', sortName: null }] };
      const descriptionFix: BookWritePayload = { ...authorFix, description: 'Sinopse' };

      let opf = opfDocument('2.0', 'ns0', sourceMetadata);
      for (const payload of [titleFix, authorFix, descriptionFix]) {
        opf = build(opf, payload).newOpfXml;

        expect(metadataElements(opf).filter((element) => element.attrs.name === 'bookorbit:isbn10')).toEqual([
          { tag: 'ns0:meta', attrs: { name: 'bookorbit:isbn10', content: '9722623702' }, text: '' },
        ]);
      }
    });

    it('keeps one title-type refinement per title on EPUB 3', () => {
      const [, , third] = saveRepeatedly(opfDocument('3.0', '', sourceMetadata), { title: 'Dune', subtitle: 'Book One' }, 3);

      expect(metadataElements(third).filter((element) => element.attrs.property === 'title-type')).toEqual([
        { tag: 'meta', attrs: { refines: '#t-main', property: 'title-type' }, text: 'main' },
        { tag: 'meta', attrs: { refines: '#t-sub', property: 'title-type' }, text: 'subtitle' },
      ]);
    });

    it('removes the subtitle refinement once the subtitle is cleared', () => {
      const withSubtitle = build(opfDocument('3.0', '', sourceMetadata), { title: 'Dune', subtitle: 'Book One' }).newOpfXml;
      const withoutSubtitle = build(withSubtitle, { title: 'Dune', subtitle: null }).newOpfXml;

      expect(metadataElements(withoutSubtitle).filter((element) => element.attrs.refines === '#t-sub')).toEqual([]);
    });

    it('collapses bookorbit entries duplicated by earlier saves', () => {
      const duplicated = '<ns0:meta name="bookorbit:isbn10" content="9722623702"></ns0:meta>'.repeat(3);
      const damaged = opfDocument('2.0', 'ns0', (p) => `${sourceMetadata(p)}${duplicated}`);

      const repaired = build(damaged, { title: 'Titulo', isbn10: '9722623702' }).newOpfXml;

      expect(metadataElements(repaired).filter((element) => element.attrs.name === 'bookorbit:isbn10')).toHaveLength(1);
    });

    it('collapses title refinements accumulated by earlier saves', () => {
      const accumulated = '<meta refines="#t-main" property="title-type">main</meta>'.repeat(3);
      const damaged = opfDocument(
        '3.0',
        '',
        () => `<dc:identifier id="uid">urn:uuid:abc</dc:identifier><dc:title id="t-main">Dune</dc:title>${accumulated}`,
      );

      const repaired = build(damaged, { title: 'Dune' }).newOpfXml;

      expect(metadataElements(repaired).filter((element) => element.attrs.property === 'title-type')).toHaveLength(1);
    });

    describe('subtitle refinements an earlier save left without a subtitle', () => {
      const orphaned = '<meta refines="#t-sub" property="title-type">subtitle</meta>'.repeat(3);
      const damaged = opfDocument(
        '3.0',
        '',
        () => `<dc:identifier id="uid">urn:uuid:abc</dc:identifier><dc:title id="t-main">Dune</dc:title>${orphaned}`,
      );

      it('do not attach to a subtitle that is written again', () => {
        const [first, second] = saveRepeatedly(damaged, { title: 'Dune', subtitle: 'Book One' }, 2);

        expect(metadataElements(first).filter((element) => element.attrs.refines === '#t-sub')).toEqual([
          { tag: 'meta', attrs: { refines: '#t-sub', property: 'title-type' }, text: 'subtitle' },
        ]);
        expect(second).toBe(first);
      });

      it('are removed when there is still no subtitle', () => {
        const repaired = build(damaged, { title: 'Dune' }).newOpfXml;

        expect(metadataElements(repaired).filter((element) => element.attrs.refines === '#t-sub')).toEqual([]);
      });
    });
  });

  describe('refinements', () => {
    const source = opfDocument(
      '3.0',
      '',
      () => `
      <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
      <meta refines="#uid" property="identifier-type" scheme="onix:codelist5">22</meta>
      <dc:title id="title">Old title</dc:title>
      <meta refines="#title" property="title-type">main</meta>
      <meta refines="#title" property="file-as">Old title, The</meta>
      <dc:subject id="subject-1">Old subject</dc:subject>
      <meta refines="#subject-1" property="authority">BISAC</meta>
      <meta refines="subject-1" property="term">FIC000000</meta>
      <dc:contributor id="translator">Translator</dc:contributor>
      <meta refines="#translator" property="role" scheme="marc:relators">trl</meta>
      <meta refines="#chapter-overlay" property="media:duration">0:01:00</meta>
      <meta property="media:duration">0:10:00</meta>`,
    );

    function refinementsOf(opfXml: string, target: string): MetadataElement[] {
      return metadataElements(opfXml).filter((element) => element.attrs.refines === target);
    }

    it('drops refinements of the elements it replaces', () => {
      const result = build(source, { title: 'Dune', genres: ['Classic'] }).newOpfXml;

      expect(refinementsOf(result, '#title')).toEqual([]);
      expect(refinementsOf(result, '#subject-1')).toEqual([]);
      expect(refinementsOf(result, 'subject-1')).toEqual([]);
    });

    it('keeps refinements of the elements it leaves in place', () => {
      const result = build(source, { title: 'Dune', genres: ['Classic'] }).newOpfXml;

      expect(refinementsOf(result, '#uid')).toEqual([
        { tag: 'meta', attrs: { refines: '#uid', property: 'identifier-type', scheme: 'onix:codelist5' }, text: '22' },
      ]);
      expect(refinementsOf(result, '#translator')).toEqual([
        { tag: 'meta', attrs: { refines: '#translator', property: 'role', scheme: 'marc:relators' }, text: 'trl' },
      ]);
      expect(refinementsOf(result, '#chapter-overlay')).toHaveLength(1);
      expect(metadataElements(result).filter((element) => element.attrs.property === 'media:duration')).toHaveLength(2);
    });
  });

  describe('elements the writer does not own', () => {
    const source = opfDocument(
      '3.0',
      '',
      () => `
      <dc:identifier id="uid">0441172717</dc:identifier>
      <meta refines="#uid" property="identifier-type" scheme="onix:codelist5">02</meta>
      <dc:title>Old title</dc:title>
      <dc:rights>&#169; 2020 Caf&#xE9; &amp; Bar</dc:rights>
      <dc:type>&amp;#233; &amp;amp;</dc:type>
      <dc:source>0x1F</dc:source>
      <dc:coverage>1.50</dc:coverage>
      <dc:relation>1e5</dc:relation>
      <meta property="schema:numberOfPages">0320</meta>
      <meta name="calibre:title_sort" content="Caf&#233; &amp; Bar" />`,
    );

    it('keeps their text exactly as written instead of reading it as a number', () => {
      const elements = metadataElements(build(source, { title: 'Dune' }).newOpfXml);
      const texts = Object.fromEntries(elements.map((element) => [element.attrs.property ?? element.tag, element.text]));

      expect(texts).toMatchObject({
        'dc:identifier': '0441172717',
        'identifier-type': '02',
        'dc:source': '0x1F',
        'dc:coverage': '1.50',
        'dc:relation': '1e5',
        'schema:numberOfPages': '0320',
      });
    });

    it('keeps character references readable instead of escaping them a second time', () => {
      const result = build(source, { title: 'Dune' }).newOpfXml;

      expect(result).toContain('<dc:rights>© 2020 Café &amp; Bar</dc:rights>');
      expect(result).toContain('<meta name="calibre:title_sort" content="Café &amp; Bar"></meta>');
    });

    it('keeps an escaped ampersand escaped', () => {
      const result = build(source, { title: 'Dune' }).newOpfXml;

      expect(result).toContain('<dc:type>&amp;#233; &amp;amp;</dc:type>');
    });

    it('leaves them unchanged on every later save', () => {
      const [first, second, third] = saveRepeatedly(source, { title: 'Dune' }, 3);

      expect(second).toBe(first);
      expect(third).toBe(first);
    });
  });

  describe('packages that bind namespaces to other prefixes', () => {
    function textsOf(opfXml: string, localName: string): string[] {
      return metadataElements(opfXml)
        .filter((element) => element.tag.split(':').at(-1) === localName)
        .map((element) => element.text);
    }

    it('replaces calibre series entries and keeps unrelated ones under a foreign OPF prefix', () => {
      const source = opfDocument(
        '2.0',
        'ns0',
        (p) => `${sourceMetadata(p)}
        <${p}meta name="calibre:series" content="Old Series" />
        <${p}meta name="calibre:series_index" content="3" />`,
      );

      const [, second] = saveRepeatedly(source, { title: 'Dune', seriesName: 'Dune Chronicles', seriesIndex: '1' }, 2);
      const contentsOf = (name: string) =>
        metadataElements(second)
          .filter((element) => element.attrs.name === name)
          .map((element) => element.attrs.content);

      expect(contentsOf('calibre:series')).toEqual(['Dune Chronicles']);
      expect(contentsOf('calibre:series_index')).toEqual(['1']);
      expect(contentsOf('cover')).toEqual(['cover-image']);
      expect(contentsOf('calibre:timestamp')).toEqual(['2020-01-01T00:00:00+00:00']);
    });

    it('replaces Dublin Core elements bound to a foreign prefix', () => {
      const source = opfDocument(
        '2.0',
        'ns0',
        () => `
        <ns1:identifier id="uid">urn:uuid:abc</ns1:identifier>
        <ns1:title>Old title</ns1:title>
        <ns1:creator>Old Author</ns1:creator>
        <ns1:rights>All rights reserved</ns1:rights>`,
        `xmlns:ns1="${DC_NS}"`,
      );

      const [, second] = saveRepeatedly(source, { title: 'Dune', authors: [{ name: 'Frank Herbert', sortName: null }] }, 2);

      expect(textsOf(second, 'title')).toEqual(['Dune']);
      expect(textsOf(second, 'creator')).toEqual(['Frank Herbert']);
      expect(textsOf(second, 'identifier')).toEqual(['urn:uuid:abc']);
      expect(textsOf(second, 'rights')).toEqual(['All rights reserved']);
    });

    it('replaces Dublin Core elements that declare the namespace on themselves', () => {
      const source = opfDocument(
        '2.0',
        '',
        () => `
        <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
        <x:title xmlns:x="${DC_NS}">Old title</x:title>
        <y:creator xmlns:y="${DC_NS}">Old Author</y:creator>
        <publisher xmlns="${DC_NS}">Old publisher</publisher>`,
      );

      const [, second] = saveRepeatedly(source, { title: 'Dune', publisher: 'Ace', authors: [{ name: 'Frank Herbert', sortName: null }] }, 2);

      expect(textsOf(second, 'title')).toEqual(['Dune']);
      expect(textsOf(second, 'creator')).toEqual(['Frank Herbert']);
      expect(textsOf(second, 'publisher')).toEqual(['Ace']);
    });

    it('leaves same-named elements from other namespaces in place', () => {
      const source = opfDocument(
        '2.0',
        '',
        () => `
        <dc:identifier id="uid">urn:uuid:abc</dc:identifier>
        <dc:title>Old title</dc:title>
        <shelf:title xmlns:shelf="urn:example:shelf">Shelf label</shelf:title>`,
      );

      const result = build(source, { title: 'Dune' }).newOpfXml;

      expect(textsOf(result, 'title')).toEqual(['Dune', 'Shelf label']);
    });
  });

  describe('values the file already holds', () => {
    const UID = '<dc:identifier id="uid">urn:uuid:abc</dc:identifier>';

    function save(version: '2.0' | '3.0', metadata: string, payload: BookWritePayload): MetadataElement[] {
      const [first, second] = saveRepeatedly(
        opfDocument(version, '', () => `${UID}${metadata}`),
        payload,
        2,
      );
      expect(second).toBe(first);
      return metadataElements(first).filter((element) => element.attrs.property !== 'dcterms:modified' && element.attrs.id !== 'uid');
    }

    function textsOf(elements: MetadataElement[], tag: string): string[] {
      return elements.filter((element) => element.tag === tag).map((element) => element.text);
    }

    function refinementsOf(elements: MetadataElement[], id: string): string[] {
      return elements.filter((element) => element.attrs.refines === `#${id}`).map((element) => `${element.attrs.property}=${element.text}`);
    }

    describe('creators', () => {
      const CREATORS = `
        <dc:creator id="a">First Author</dc:creator>
        <meta refines="#a" property="role">aut</meta>
        <meta refines="#a" property="display-seq">1</meta>
        <dc:creator id="b">Second Author</dc:creator>
        <meta refines="#b" property="role">aut</meta>
        <meta refines="#b" property="role">ill</meta>
        <meta refines="#b" property="display-seq">2</meta>
        <dc:creator id="i">Illustrator One</dc:creator>
        <meta refines="#i" property="role">ill</meta>
        <meta refines="#i" property="file-as">One, Illustrator</meta>`;
      const author = (name: string, sortName: string | null = null) => ({ name, sortName });

      it('keeps the other credits when every author is replaced', () => {
        const elements = save('3.0', CREATORS, { authors: [author('New Author', 'Author, New')] });

        expect(textsOf(elements, 'dc:creator')).toEqual(['New Author', 'Illustrator One']);
        expect(refinementsOf(elements, 'i')).toEqual(['role=ill', 'file-as=One, Illustrator']);
        expect([...refinementsOf(elements, 'a'), ...refinementsOf(elements, 'b')]).toEqual([]);
      });

      it('writes a new author where the book lists it, and drops the old numbering', () => {
        const elements = save('3.0', CREATORS, { authors: [author('First Author'), author('New Author'), author('Second Author')] });

        expect(textsOf(elements, 'dc:creator')).toEqual(['First Author', 'New Author', 'Second Author', 'Illustrator One']);
        expect(refinementsOf(elements, 'a')).toEqual(['role=aut']);
        expect(refinementsOf(elements, 'b')).toEqual(['role=aut', 'role=ill']);
      });

      it('follows a changed author order', () => {
        const elements = save('3.0', CREATORS, { authors: [author('Second Author'), author('First Author')] });

        expect(textsOf(elements, 'dc:creator')).toEqual(['Second Author', 'First Author', 'Illustrator One']);
      });

      it('lists an illustrator who becomes an author as both', () => {
        const elements = save('3.0', CREATORS, { authors: [author('Illustrator One')] });

        expect(textsOf(elements, 'dc:creator')).toEqual(['Illustrator One', 'Illustrator One']);
        expect(refinementsOf(elements, 'creator-illustrator-one')).toEqual(['role=aut', 'file-as=Illustrator One']);
        expect(refinementsOf(elements, 'i')).toEqual(['role=ill', 'file-as=One, Illustrator']);
      });

      it('changes a name or sort name on the element that has it', () => {
        const elements = save('3.0', CREATORS, { authors: [author('FIRST AUTHOR', 'Author, First'), author('Second Author')] });

        expect(textsOf(elements, 'dc:creator')).toEqual(['FIRST AUTHOR', 'Second Author', 'Illustrator One']);
        expect(refinementsOf(elements, 'a')).toEqual(['file-as=Author, First', 'role=aut', 'display-seq=1']);
      });

      it('keeps the sort name of the file when BookOrbit has none', () => {
        const elements = save('2.0', '<dc:creator opf:role="aut" opf:file-as="Herbert, Frank">Frank Herbert</dc:creator>', {
          authors: [author('Frank Herbert')],
        });

        expect(elements).toEqual([{ tag: 'dc:creator', attrs: { 'opf:role': 'aut', 'opf:file-as': 'Herbert, Frank' }, text: 'Frank Herbert' }]);
      });

      it('adds a sort name to an author without one', () => {
        const payload = { authors: [author('Frank Herbert', 'Herbert, Frank')] };

        expect(save('2.0', '<dc:creator>Frank Herbert</dc:creator>', payload)).toEqual([
          { tag: 'dc:creator', attrs: { 'opf:file-as': 'Herbert, Frank' }, text: 'Frank Herbert' },
        ]);
        expect(refinementsOf(save('3.0', '<dc:creator>Frank Herbert</dc:creator>', payload), 'creator-frank-herbert')).toEqual([
          'role=aut',
          'file-as=Herbert, Frank',
        ]);
      });

      it('gives authors whose names have no Latin letters an id of their own', () => {
        const payload = { authors: [author('村上春樹', 'むらかみ'), author('天下霸唱', 'てんか')] };
        const damaged = `
          <dc:creator id="creator--">村上春樹</dc:creator>
          <meta refines="#creator--" property="file-as">むらかみ</meta>
          <dc:creator id="creator--">天下霸唱</dc:creator>
          <meta refines="#creator--" property="file-as">てんか</meta>`;

        for (const source of ['', damaged]) {
          const elements = save('3.0', source, payload);
          expect(refinementsOf(elements, 'creator--')).toEqual(['role=aut', 'file-as=むらかみ']);
          expect(refinementsOf(elements, 'creator---2')).toEqual(['role=aut', 'file-as=てんか']);
        }
      });
    });

    describe('identifiers', () => {
      const IDENTIFIERS = `
        <dc:identifier opf:scheme="calibre">17</dc:identifier>
        <dc:identifier>doi:10.1000/182</dc:identifier>
        <dc:identifier opf:scheme="ISBN">978-0-441-17271-9</dc:identifier>
        <dc:identifier opf:scheme="ISBN">9780575081505</dc:identifier>
        <dc:identifier>asin:B00B7NPRY8</dc:identifier>`;
      const isbn = (identifiers: string[]) => identifiers.filter((identifier) => identifier.replace(/\D/g, '').length >= 13);

      it('keeps the form an unchanged one is written in', () => {
        const elements = save('2.0', IDENTIFIERS, { isbn13: '9780441172719', amazonId: 'B00B7NPRY8' });

        expect(textsOf(elements, 'dc:identifier')).toEqual(['17', 'doi:10.1000/182', '978-0-441-17271-9', '9780575081505', 'asin:B00B7NPRY8']);
      });

      it('replaces only the one that was changed, and puts the new one first', () => {
        const elements = save('2.0', IDENTIFIERS, { isbn13: '9780306406157', amazonId: 'B00B7NPRY8' });

        expect(isbn(textsOf(elements, 'dc:identifier'))).toEqual(['urn:isbn:9780306406157', '9780575081505']);
        expect(textsOf(elements, 'dc:identifier')).toContain('asin:B00B7NPRY8');
      });

      it('removes every ISBN once it is cleared, since a scan would read the next one', () => {
        const elements = save('2.0', IDENTIFIERS, { isbn13: null });

        expect(textsOf(elements, 'dc:identifier')).toEqual(['17', 'doi:10.1000/182']);
      });

      it('lists an ISBN once when it becomes the first of several', () => {
        const elements = save('2.0', `${IDENTIFIERS}<dc:identifier opf:scheme="ISBN">9780306406157</dc:identifier>`, { isbn13: '9780306406157' });

        expect(isbn(textsOf(elements, 'dc:identifier'))).toEqual(['urn:isbn:9780306406157', '9780575081505']);
      });

      it('does not repeat an ISBN the unique identifier already holds, and writes a corrected one before it', () => {
        const opf = opfDocument('2.0', '', () => '<dc:identifier id="uid">urn:isbn:9780441172719</dc:identifier>');
        const identifiersFor = (isbn13: string) => textsOf(metadataElements(saveRepeatedly(opf, { isbn13 }, 2)[1]), 'dc:identifier');

        expect(identifiersFor('9780441172719')).toEqual(['urn:isbn:9780441172719']);
        expect(identifiersFor('9780306406157')).toEqual(['urn:isbn:9780306406157', 'urn:isbn:9780441172719']);
      });

      it('writes an ISBN-10 that replaces the one in an identifier', () => {
        const elements = save('2.0', '<dc:identifier opf:scheme="ISBN">0441172717</dc:identifier>', { isbn10: '0306406152' });

        expect(elements).toEqual([{ tag: 'meta', attrs: { name: 'bookorbit:isbn10', content: '0306406152' }, text: '' }]);
      });
    });

    describe('dates', () => {
      it.each(['1991', '1991-07', 'July 1991', '1991-07-00'])('keeps %s while the year stands', (date) => {
        expect(textsOf(save('3.0', `<dc:date>${date}</dc:date>`, { publishedDate: null, publishedYear: 1991 }), 'dc:date')).toEqual([date]);
      });

      it('keeps the time of an unchanged date', () => {
        const date = '1991-07-15T22:00:00+00:00';

        expect(textsOf(save('3.0', `<dc:date>${date}</dc:date>`, { publishedDate: '1991-07-15', publishedYear: 1991 }), 'dc:date')).toEqual([date]);
      });

      it('replaces a partial date once the year or the day is another', () => {
        expect(textsOf(save('3.0', '<dc:date>1991-07</dc:date>', { publishedYear: 1992 }), 'dc:date')).toEqual(['1992-01-01']);
        expect(textsOf(save('3.0', '<dc:date>1991-07</dc:date>', { publishedDate: '1991-07-15', publishedYear: 1991 }), 'dc:date')).toEqual([
          '1991-07-15',
        ]);
      });

      it('states a date known to the month without a day', () => {
        const july = { publishedDate: '1928-07-01', publishedDatePrecision: 'month' as const, publishedYear: 1928 };

        expect(textsOf(save('3.0', '', july), 'dc:date')).toEqual(['1928-07']);
        expect(textsOf(save('3.0', '<dc:date>1928-07-15</dc:date>', july), 'dc:date')).toEqual(['1928-07']);
      });

      it('replaces a full date when only its year is left', () => {
        expect(textsOf(save('3.0', '<dc:date>1991-07-15</dc:date>', { publishedDate: null, publishedYear: 1991 }), 'dc:date')).toEqual([
          '1991-01-01',
        ]);
      });

      it('keeps the dates of other events behind a new publication date and removes them with it', () => {
        const dates = '<dc:date opf:event="publication">1991-07-15</dc:date><dc:date opf:event="modification">2012-05-01</dc:date>';

        expect(textsOf(save('2.0', dates, { publishedDate: '1992-08-09', publishedYear: 1992 }), 'dc:date')).toEqual(['1992-08-09', '2012-05-01']);
        expect(textsOf(save('2.0', dates, { publishedDate: null, publishedYear: null }), 'dc:date')).toEqual([]);
      });
    });

    it.each(['language', 'publisher'] as const)('keeps a second %s when the first one is changed', (field) => {
      const tag = `dc:${field}`;
      const source = `<${tag}>One</${tag}><${tag}>Two</${tag}>`;

      expect(textsOf(save('3.0', source, { [field]: 'One' }), tag)).toEqual(['One', 'Two']);
      expect(textsOf(save('3.0', source, { [field]: 'Three' }), tag)).toEqual(['Three', 'Two']);
      expect(textsOf(save('3.0', source, { [field]: 'Two' }), tag)).toEqual(['Two', 'One']);
    });

    it.each(['language', 'publisher'] as const)('removes a cleared %s, unless the file names several', (field) => {
      const tag = `dc:${field}`;

      expect(textsOf(save('3.0', `<${tag}>One</${tag}>`, { [field]: null }), tag)).toEqual([]);
      expect(textsOf(save('3.0', `<${tag}>One</${tag}><${tag}>Two</${tag}>`, { [field]: null }), tag)).toEqual(['One', 'Two']);
    });

    it('keeps the classification of a genre that stays', () => {
      const source = `
        <dc:subject id="s1">Fantasy</dc:subject>
        <meta refines="#s1" property="authority">BISAC</meta>
        <dc:subject id="s2">Removed</dc:subject>
        <meta refines="#s2" property="authority">BISAC</meta>`;

      const elements = save('3.0', source, { genres: ['Added', 'fantasy'] });

      expect(textsOf(elements, 'dc:subject')).toEqual(['Added', 'fantasy']);
      expect(refinementsOf(elements, 's1')).toEqual(['authority=BISAC']);
      expect(refinementsOf(elements, 's2')).toEqual([]);
    });

    it('puts a new subtitle behind the title the file already has', () => {
      const source = `<dc:title id="title">Dune</dc:title><meta refines="#title" property="file-as">Dune</meta>`;

      const elements = save('3.0', source, { title: 'Dune', subtitle: 'Book One' });

      expect(textsOf(elements, 'dc:title')).toEqual(['Dune', 'Book One']);
      expect(refinementsOf(elements, 'title')).toEqual(['file-as=Dune']);
    });

    describe('sort title', () => {
      const TITLE = '<dc:title id="t">The Hobbit</dc:title><meta refines="#t" property="title-type">main</meta>';
      const sortTitleOf = (elements: MetadataElement[]) =>
        elements.filter((element) => element.attrs.name === 'calibre:title_sort').map((element) => element.attrs.content);
      const fileAsOf = (elements: MetadataElement[], id: string) =>
        elements.filter((element) => element.attrs.refines === `#${id}` && element.attrs.property === 'file-as').map((element) => element.text);
      const hobbit = (extra: Partial<BookWritePayload> = {}): BookWritePayload => ({
        title: 'The Hobbit',
        sortTitle: 'Hobbit, The',
        sortTitleSource: 'manual',
        ...extra,
      });

      it('writes the calibre meta and the main title refinement into an EPUB 3 that holds neither', () => {
        const elements = save('3.0', TITLE, hobbit());

        expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
      });

      it('writes only the calibre meta into an EPUB 2, which has no refinements', () => {
        const elements = save('2.0', '<dc:title>The Hobbit</dc:title>', hobbit());

        expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        expect(elements.some((element) => element.attrs.property === 'file-as')).toBe(false);
      });

      it('writes the refinement on a new main title with the id and title type it already gets', () => {
        const elements = save('3.0', '<dc:title>Old</dc:title>', hobbit());

        expect(textsOf(elements, 'dc:title')).toEqual(['The Hobbit']);
        expect(refinementsOf(elements, 't-main')).toEqual(['title-type=main', 'file-as=Hobbit, The']);
      });

      it('gives a kept title without an id one, and keeps its attributes', () => {
        const elements = save('3.0', '<dc:title xml:lang="en">The Hobbit</dc:title>', hobbit());

        expect(elements.find((element) => element.tag === 'dc:title')?.attrs).toEqual({ 'xml:lang': 'en', id: 't-main' });
        expect(fileAsOf(elements, 't-main')).toEqual(['Hobbit, The']);
      });

      it('does not give the title an id another element in the package already uses', () => {
        const opf = opfDocument('3.0', '', () => `${UID}<dc:title>The Hobbit</dc:title>`).replace(
          '<manifest>',
          '<manifest><item id="t-main" href="a.xhtml" />',
        );

        const elements = metadataElements(build(opf, hobbit()).newOpfXml);

        expect(elements.find((element) => element.tag === 'dc:title')?.attrs.id).toBe('t-main-2');
        expect(fileAsOf(elements, 't-main-2')).toEqual(['Hobbit, The']);
      });

      it('replaces the refinement and keeps the refinements beside it', () => {
        const source = `${TITLE}<meta refines="#t" property="display-seq">1</meta><meta refines="#t" property="file-as">Old, The</meta>`;

        const elements = save('3.0', source, hobbit());

        expect(refinementsOf(elements, 't')).toEqual(['title-type=main', 'display-seq=1', 'file-as=Hobbit, The']);
        expect(sortTitleOf(elements)).toEqual([]);
      });

      it('replaces the calibre meta in place and adds no refinement the file did not use', () => {
        const source = `${TITLE}<meta name="calibre:title_sort" content="Old, The" />`;

        const elements = save('3.0', source, hobbit());

        expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        expect(fileAsOf(elements, 't')).toEqual([]);
      });

      it('updates both forms a file holds and keeps one of each', () => {
        const source = `${TITLE}<meta refines="#t" property="file-as">Old, The</meta><meta name="calibre:title_sort" content="Older, The" />`;

        const elements = save('3.0', source, hobbit());

        expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
      });

      it('never touches the refinement of the subtitle or of an author', () => {
        const source = `
          <dc:title id="t">The Hobbit</dc:title>
          <dc:title id="s">There and Back Again</dc:title>
          <meta refines="#s" property="title-type">subtitle</meta>
          <meta refines="#s" property="file-as">Subtitle, The</meta>
          <dc:creator id="a">J. R. R. Tolkien</dc:creator>
          <meta refines="#a" property="role">aut</meta>
          <meta refines="#a" property="file-as">Tolkien, J. R. R.</meta>`;

        const elements = save(
          '3.0',
          source,
          hobbit({ subtitle: 'There and Back Again', authors: [{ name: 'J. R. R. Tolkien', sortName: 'Tolkien, J. R. R.' }] }),
        );

        expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
        expect(fileAsOf(elements, 's')).toEqual(['Subtitle, The']);
        expect(fileAsOf(elements, 'a')).toEqual(['Tolkien, J. R. R.']);
      });

      it('keeps the refinement with the title when a new subtitle moves the title', () => {
        const elements = save(
          '3.0',
          `${TITLE}<meta refines="#t" property="file-as">Hobbit, The</meta>`,
          hobbit({ subtitle: 'There and Back Again' }),
        );

        expect(textsOf(elements, 'dc:title')).toEqual(['The Hobbit', 'There and Back Again']);
        expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
      });

      it('does not refine a title whose id another element shares', () => {
        const source = '<dc:title id="x">The Hobbit</dc:title><dc:creator id="x">J. R. R. Tolkien</dc:creator>';

        const elements = save('3.0', source, hobbit());

        expect(fileAsOf(elements, 'x')).toEqual([]);
        expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
      });

      it.each([undefined, null, '', '   '])('writes nothing and removes nothing for the blank value %j', (blank) => {
        const source = `${TITLE}<meta refines="#t" property="file-as">Hobbit, The</meta><meta name="calibre:title_sort" content="Hobbit, The" />`;
        const payload = hobbit({ sortTitle: blank });

        const written = build(
          opfDocument('3.0', '', () => `${UID}${source}`),
          payload,
        );
        const elements = save('3.0', source, payload);

        expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
        expect(written.fieldsWritten).not.toContain('sortTitle');
      });

      it('lists the field as written only when it is', () => {
        const opf = opfDocument('3.0', '', () => `${UID}${TITLE}`);

        expect(build(opf, hobbit()).fieldsWritten).toContain('sortTitle');
        expect(build(opf, hobbit()).fieldsWritten).not.toContain('sortTitleSource');
        expect(build(opf, { title: 'The Hobbit' }).fieldsWritten).not.toContain('sortTitle');
      });

      describe('an automatic value the file never gave', () => {
        const curated = `${TITLE}<meta refines="#t" property="file-as">Hobbit, The (1937)</meta>`;
        const auto = (extra: Partial<BookWritePayload> = {}) => hobbit({ sortTitleSource: 'auto', ...extra });

        it('leaves a different Sort Title the file carries, in either form', () => {
          const refined = save('3.0', curated, auto());
          const calibre = save('3.0', `${TITLE}<meta name="calibre:title_sort" content="Hobbit, The (1937)" />`, auto());

          expect(fileAsOf(refined, 't')).toEqual(['Hobbit, The (1937)']);
          expect(sortTitleOf(refined)).toEqual([]);
          expect(sortTitleOf(calibre)).toEqual(['Hobbit, The (1937)']);
          expect(fileAsOf(calibre, 't')).toEqual([]);
        });

        it('leaves both forms alone when only one of them disagrees', () => {
          const source = `${curated}<meta name="calibre:title_sort" content="Hobbit, The" />`;

          const elements = save('3.0', source, auto());

          expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The (1937)']);
          expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        });

        it('does not list the field as written', () => {
          expect(
            build(
              opfDocument('3.0', '', () => `${UID}${curated}`),
              auto(),
            ).fieldsWritten,
          ).not.toContain('sortTitle');
        });

        it('writes a file that carries none', () => {
          expect(fileAsOf(save('3.0', TITLE, auto()), 't')).toEqual(['Hobbit, The']);
        });

        it('writes a file whose Sort Title is the same', () => {
          const elements = save('3.0', `${TITLE}<meta refines="#t" property="file-as">Hobbit, The</meta>`, auto());

          expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
          expect(
            build(
              opfDocument('3.0', '', () => `${UID}${TITLE}`),
              auto(),
            ).fieldsWritten,
          ).toContain('sortTitle');
        });

        it('treats a payload with no source as automatic', () => {
          const elements = save('3.0', curated, { title: 'The Hobbit', sortTitle: 'Hobbit, The' });

          expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The (1937)']);
        });

        it.each(['manual', 'embedded'] as const)('is replaced once the source is %s', (sortTitleSource) => {
          const elements = save('3.0', curated, auto({ sortTitleSource }));

          expect(fileAsOf(elements, 't')).toEqual(['Hobbit, The']);
        });

        it('replaces the Sort Title of a title that this save replaces, which no longer describes the book', () => {
          const source =
            '<dc:title id="t">Old Title</dc:title><meta refines="#t" property="file-as">Title, Old</meta><meta name="calibre:title_sort" content="Title, Old" />';

          const elements = save('3.0', source, auto({ title: 'The Hobbit' }));

          expect(fileAsOf(elements, 't-main')).toEqual(['Hobbit, The']);
          expect(fileAsOf(elements, 't')).toEqual([]);
          expect(sortTitleOf(elements)).toEqual(['Hobbit, The']);
        });

        it('keeps the refinement of a title that a save rewrites without changing it', () => {
          const source = '<dc:title id="t">The  Hobbit</dc:title><meta refines="#t" property="file-as">Hobbit, The (1937)</meta>';

          const elements = save('3.0', source, auto());

          expect(textsOf(elements, 'dc:title')).toEqual(['The Hobbit']);
          expect(fileAsOf(elements, 't-main')).toEqual(['Hobbit, The (1937)']);
        });
      });
    });

    describe('series', () => {
      const COLLECTIONS = `
        <meta property="belongs-to-collection" id="c1">Dune</meta>
        <meta refines="#c1" property="collection-type">series</meta>
        <meta refines="#c1" property="group-position">1</meta>
        <meta refines="#c1" property="dcterms:identifier" id="c1-id">urn:issn:1234-5679</meta>
        <meta refines="#c1-id" property="identifier-type">issn</meta>
        <meta property="belongs-to-collection" id="c2">Masterworks</meta>
        <meta refines="#c2" property="collection-type">set</meta>`;
      const collections = (elements: MetadataElement[]) =>
        elements.filter((element) => element.attrs.property === 'belongs-to-collection').map((element) => element.text);

      it('replaces the series and what refines it, and keeps another collection', () => {
        const elements = save('3.0', COLLECTIONS, { seriesName: 'Dune Chronicles', seriesIndex: '2' });

        expect(collections(elements)).toEqual(['Dune Chronicles', 'Masterworks']);
        expect(elements.filter((element) => /^#c1/.test(element.attrs.refines ?? ''))).toEqual([]);
        expect(refinementsOf(elements, 'c2')).toEqual(['collection-type=set']);
      });

      it('removes every collection once the series is cleared, since a scan would read the next one', () => {
        expect(save('3.0', COLLECTIONS, { seriesName: null, seriesIndex: null })).toEqual([]);
      });
    });

    it('does not give a new element an id the package already uses', () => {
      const opf = opfDocument('3.0', '', () => `${UID}<dc:title>Old title</dc:title>`).replace(
        '<manifest>',
        '<manifest><item id="t-main" href="title.xhtml" />',
      );

      const [first, second] = saveRepeatedly(opf, { title: 'Dune' }, 2);

      expect(first).toContain('<dc:title id="t-main-2">Dune</dc:title>');
      expect(first).toContain('refines="#t-main-2"');
      expect(second).toBe(first);
    });
  });

  // epubBuilder spells the package's default namespace `mlns`, so foliate found no <spine> once a
  // save bound opf: on <package> (bookorbit/bookorbit#1680).
  describe('packages without a default namespace', () => {
    function epubBuilderOpf(extraPackageAttrs = ''): string {
      return `<?xml version="1.0" encoding="UTF-8"?><package version="2.0" unique-identifier="PrimaryID" mlns="${OPF_NS}"${extraPackageAttrs}><metadata xmlns:dc="${DC_NS}" xmlns:opf="${OPF_NS}"><dc:title>鬼吹灯Ⅰ</dc:title><dc:creator opf:role="aut" opf:file-as="天下霸唱">天下霸唱</dc:creator><dc:identifier id="PrimaryID">urn:isbn:9787539628042</dc:identifier><meta name="cover" content="cover-image"></meta></metadata><manifest><item id="chapter1" href="chapter1.html" media-type="application/xhtml+xml"></item><item id="cover-image" href="images/cover.jpg" media-type="image/jpeg"></item></manifest><spine toc="ncx"><itemref idref="chapter1" linear="yes"></itemref></spine></package>`;
    }

    function packageAttributes(opfXml: string): Record<string, string> {
      const node = (inspector.parse(opfXml) as OrderedNode[]).find((candidate) => tagOf(candidate).split(':').at(-1) === 'package');
      if (!node) throw new Error('Missing <package> in OPF');
      return (node[':@'] ?? {}) as Record<string, string>;
    }

    function declarationsOnPackage(opfXml: string, declaration: string): number {
      const packageTag = opfXml.match(/<(?:\w+:)?package\b[^>]*>/)?.[0] ?? '';
      return packageTag.split(/\s+/).filter((token) => token.startsWith(`${declaration}=`)).length;
    }

    it('puts a package with a misspelled xmlns back in the OPF namespace', () => {
      const result = build(epubBuilderOpf(), { title: 'Replacement' }).newOpfXml;

      expect(packageAttributes(result)).toMatchObject({ xmlns: OPF_NS, 'xmlns:opf': OPF_NS, 'xmlns:dc': DC_NS, mlns: OPF_NS });
    });

    it('repairs a package an earlier save already bound opf: and dc: on', () => {
      const shipped = epubBuilderOpf(` xmlns:opf="${OPF_NS}" xmlns:dc="${DC_NS}"`);

      const result = build(shipped, { title: 'Replacement' }).newOpfXml;

      expect(packageAttributes(result).xmlns).toBe(OPF_NS);
      expect(declarationsOnPackage(result, 'xmlns:opf')).toBe(1);
      expect(declarationsOnPackage(result, 'xmlns:dc')).toBe(1);
    });

    it('leaves the manifest and spine exactly as written', () => {
      const result = build(epubBuilderOpf(), { title: 'Replacement' }).newOpfXml;

      expect(result).toContain(
        '<manifest><item id="chapter1" href="chapter1.html" media-type="application/xhtml+xml"></item><item id="cover-image" href="images/cover.jpg" media-type="image/jpeg"></item></manifest>',
      );
      expect(result).toContain('<spine toc="ncx"><itemref idref="chapter1" linear="yes"></itemref></spine>');
    });

    it('declares the namespace once across repeated saves', () => {
      const outputs = saveRepeatedly(epubBuilderOpf(), { title: 'Replacement' }, 3);

      expect(outputs.map((output) => declarationsOnPackage(output, 'xmlns'))).toEqual([1, 1, 1]);
    });

    it('keeps the default namespace a package already declares', () => {
      const result = build(opfDocument('2.0', '', sourceMetadata), { title: 'Replacement' }).newOpfXml;

      expect(packageAttributes(result).xmlns).toBe(OPF_NS);
      expect(declarationsOnPackage(result, 'xmlns')).toBe(1);
    });

    it('does not add a default namespace to a package qualified with a prefix', () => {
      const result = build(opfDocument('2.0', 'opf', sourceMetadata), { title: 'Replacement' }).newOpfXml;

      expect(packageAttributes(result)).not.toHaveProperty('xmlns');
      expect(result).toContain('<opf:package');
    });
  });
});
