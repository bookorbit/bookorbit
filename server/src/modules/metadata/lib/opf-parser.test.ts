import { parseOpf } from './opf-parser';

// Minimal valid EPUB2 OPF wrapper
function epub2Opf(metadataBody: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    ${metadataBody}
  </metadata>
</package>`;
}

function epub3Opf(metadataBody: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    ${metadataBody}
  </metadata>
</package>`;
}

function epub2OpfFull(parts: { metadata?: string; manifest?: string; guide?: string }): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    ${parts.metadata ?? ''}
  </metadata>
  ${parts.manifest != null ? `<manifest>${parts.manifest}</manifest>` : ''}
  ${parts.guide != null ? `<guide>${parts.guide}</guide>` : ''}
</package>`;
}

function epub3OpfFull(parts: { metadata?: string; manifest?: string }): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    ${parts.metadata ?? ''}
  </metadata>
  ${parts.manifest != null ? `<manifest>${parts.manifest}</manifest>` : ''}
</package>`;
}

describe('parseOpf', () => {
  describe('custom metadata', () => {
    it('parses BookOrbit custom metadata from named and property meta tags', () => {
      const xml = epub3Opf(`
        <meta property="bookorbit:custom:original_title">Le Comte de Monte-Cristo</meta>
        <meta name="bookorbit:custom:novel_source" content="https://example.test/novel" />
        <meta property="bookorbit:custom:bad-key">Ignored</meta>
      `);

      const r = parseOpf(xml);

      expect(r.customMetadata).toEqual({
        original_title: 'Le Comte de Monte-Cristo',
        novel_source: 'https://example.test/novel',
      });
    });
  });

  describe('title', () => {
    it('parses a single title', () => {
      const r = parseOpf(epub2Opf('<dc:title>Foundation</dc:title>'));
      expect(r.title).toBe('Foundation');
    });

    it('returns null when no title element', () => {
      const r = parseOpf(epub2Opf(''));
      expect(r.title).toBeNull();
    });

    it('parses EPUB3 subtitle via title-type refinement', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">Main Title</dc:title>
        <dc:title id="t2">The Subtitle</dc:title>
        <meta refines="#t2" property="title-type">subtitle</meta>
      `);
      const r = parseOpf(xml);
      expect(r.title).toBe('Main Title');
      expect(r.subtitle).toBe('The Subtitle');
    });

    it('returns null subtitle when no refinement present', () => {
      const r = parseOpf(epub2Opf('<dc:title>Only Title</dc:title>'));
      expect(r.subtitle).toBeNull();
    });

    it('reduces a windows-style path left in dc:title to the file stem', () => {
      const xml = epub2Opf('<dc:title>library\\imports\\Circe - Madeline Miller.epub</dc:title>');
      expect(parseOpf(xml).title).toBe('Circe - Madeline Miller');
    });

    it('reduces a bare filename left in dc:title', () => {
      const xml = epub2Opf('<dc:title>The_Hobbit.mobi</dc:title>');
      expect(parseOpf(xml).title).toBe('The Hobbit');
    });

    it('reduces a posix path left in dc:title', () => {
      const xml = epub2Opf('<dc:title>/path/to/library/Dune.azw3</dc:title>');
      expect(parseOpf(xml).title).toBe('Dune');
    });

    it('leaves a title that merely contains a slash or a dot alone', () => {
      expect(parseOpf(epub2Opf('<dc:title>And/Or</dc:title>')).title).toBe('And/Or');
      expect(parseOpf(epub2Opf('<dc:title>Vol. 1</dc:title>')).title).toBe('Vol. 1');
      expect(parseOpf(epub2Opf('<dc:title>Mr. Penumbra&apos;s 24-Hour Bookstore</dc:title>')).title).toBe("Mr. Penumbra's 24-Hour Bookstore");
    });

    it('decodes numeric character references in metadata text', () => {
      const xml = epub2Opf(`
        <dc:title>Shadow&#39;s Messenger</dc:title>
        <dc:description>Line one&#xA;Line two &#34;quoted&#34;</dc:description>
        <dc:creator>Author &#38; Co</dc:creator>
      `);

      expect(parseOpf(xml)).toMatchObject({
        title: "Shadow's Messenger",
        description: 'Line one\nLine two "quoted"',
        authors: [{ name: 'Author & Co', sortName: null }],
      });
    });

    it('uses first title as main title when multiple titles but no refinements', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">First Title</dc:title>
        <dc:title id="t2">Second Title</dc:title>
      `);
      const r = parseOpf(xml);
      expect(r.title).toBe('First Title');
      expect(r.subtitle).toBeNull();
    });
  });

  describe('authors', () => {
    it('parses a single EPUB2 author with opf:role and opf:file-as', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="aut" opf:file-as="Asimov, Isaac">Isaac Asimov</dc:creator>
      `);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(1);
      expect(r.authors[0].name).toBe('Isaac Asimov');
      expect(r.authors[0].sortName).toBe('Asimov, Isaac');
    });

    it('includes creator with no role (defaults to aut)', () => {
      const xml = epub2Opf(`<dc:creator>Jane Doe</dc:creator>`);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(1);
      expect(r.authors[0].name).toBe('Jane Doe');
    });

    it('skips non-author roles (editors, illustrators)', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="aut">Author Name</dc:creator>
        <dc:creator opf:role="edt">Editor Name</dc:creator>
        <dc:creator opf:role="ill">Illustrator Name</dc:creator>
      `);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(1);
      expect(r.authors[0].name).toBe('Author Name');
    });

    it('parses multiple authors', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="aut">Author One</dc:creator>
        <dc:creator opf:role="aut">Author Two</dc:creator>
      `);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(2);
    });

    it('parses EPUB3 role and file-as via refines', () => {
      const xml = epub3Opf(`
        <dc:creator id="cr1">Terry Pratchett</dc:creator>
        <meta refines="#cr1" property="role" scheme="marc:relators">aut</meta>
        <meta refines="#cr1" property="file-as">Pratchett, Terry</meta>
      `);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(1);
      expect(r.authors[0].name).toBe('Terry Pratchett');
      expect(r.authors[0].sortName).toBe('Pratchett, Terry');
    });

    it.each(
      [
        ['aut', 'ann', 'dto', 'ill', 'wpr'],
        ['ann', 'aut', 'dto', 'ill', 'wpr'],
        ['ann', 'dto', 'aut', 'ill', 'wpr'],
        ['ann', 'dto', 'ill', 'aut', 'wpr'],
        ['ann', 'dto', 'ill', 'wpr', 'aut'],
      ].map((roles) => ({ roles })),
    )('includes a multi-role author with roles $roles', ({ roles }) => {
      const xml = epub3Opf(`
        <dc:title>Flatland</dc:title>
        <dc:creator id="author">Edwin A. Abbott</dc:creator>
        <meta property="file-as" refines="#author">Abbott, Edwin A.</meta>
        ${roles.map((role) => `<meta property="role" refines="#author" scheme="marc:relators">${role}</meta>`).join('\n')}
      `);

      const r = parseOpf(xml);
      expect(r.title).toBe('Flatland');
      expect(r.authors).toEqual([{ name: 'Edwin A. Abbott', sortName: 'Abbott, Edwin A.' }]);
      expect(r.narrators).toEqual([]);
    });

    it.each([' AUT ', 'http://id.loc.gov/vocabulary/relators/aut', 'marc:aut'])('normalizes a later author role %s', (role) => {
      const xml = epub3Opf(`
        <dc:creator id="author">Author Name</dc:creator>
        <meta refines="#author" property="role">ann</meta>
        <meta refines="#author" property="role">${role}</meta>
      `);

      expect(parseOpf(xml).authors).toEqual([{ name: 'Author Name', sortName: null }]);
    });

    it.each([{ roles: ['ann', 'ill'] }, { roles: ['', 'edt'] }, { roles: ['edt', ''] }])(
      'excludes a creator with no author role among $roles',
      ({ roles }) => {
        const xml = epub3Opf(`
        <dc:creator id="person">Editor Name</dc:creator>
        ${roles.map((role) => `<meta refines="#person" property="role">${role}</meta>`).join('\n')}
      `);

        expect(parseOpf(xml).authors).toEqual([]);
        expect(parseOpf(xml).narrators).toEqual([]);
      },
    );

    it('keeps a creator whose role refinements are all empty as an author', () => {
      const xml = epub3Opf(`
        <dc:creator id="author">Author Name</dc:creator>
        <meta refines="#author" property="role"></meta>
        <meta refines="#author" property="role">   </meta>
      `);

      expect(parseOpf(xml).authors).toEqual([{ name: 'Author Name', sortName: null }]);
    });

    it.each([
      { attribute: 'edt', refinements: ['ann', 'aut'], isAuthor: true },
      { attribute: 'aut', refinements: ['ann', 'ill'], isAuthor: false },
      { attribute: 'edt', refinements: [], isAuthor: false },
      { attribute: 'aut', refinements: [], isAuthor: true },
      { attribute: 'edt', refinements: [''], isAuthor: true },
    ])('preserves role precedence for attribute $attribute and refinements $refinements', ({ attribute, refinements, isAuthor }) => {
      const xml = epub3Opf(`
        <dc:creator xmlns:opf="http://www.idpf.org/2007/opf" id="author" opf:role="${attribute}" opf:file-as="Name, Author">Author Name</dc:creator>
        ${refinements.map((role) => `<meta refines="#author" property="role">${role}</meta>`).join('\n')}
      `);

      expect(parseOpf(xml).authors).toEqual(isAuthor ? [{ name: 'Author Name', sortName: 'Name, Author' }] : []);
    });

    it('keeps roles scoped to their person and emits each creator once in document order', () => {
      const xml = epub3Opf(`
        <dc:creator id="editor">Editor Name</dc:creator>
        <dc:creator id="first">First Author</dc:creator>
        <dc:creator id="second">Second Author</dc:creator>
        <meta refines="#editor" property="role">edt</meta>
        <meta refines="#second" property="role">ill</meta>
        <meta refines="#first" property="role">ann</meta>
        <meta refines="#second" property="role">aut</meta>
        <meta refines="#first" property="role">aut</meta>
        <meta refines="#first" property="role">aut</meta>
        <meta refines="#first" property="file-as">Author, First</meta>
        <meta refines="#first" property="file-as">Unused Sort Name</meta>
      `);

      expect(parseOpf(xml).authors).toEqual([
        { name: 'First Author', sortName: 'Author, First' },
        { name: 'Second Author', sortName: null },
      ]);
    });

    it('accepts EPUB3 role values in full relator URI form', () => {
      const xml = epub3Opf(`
        <dc:creator id="cr1">Ursula Le Guin</dc:creator>
        <meta refines="#cr1" property="role">http://id.loc.gov/vocabulary/relators/aut</meta>
      `);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(1);
      expect(r.authors[0].name).toBe('Ursula Le Guin');
    });

    it('treats uppercase EPUB2 role codes as authors', () => {
      const xml = epub2Opf(`<dc:creator opf:role="AUT">Octavia Butler</dc:creator>`);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(1);
      expect(r.authors[0].name).toBe('Octavia Butler');
    });

    it('returns empty authors array when no creators', () => {
      const r = parseOpf(epub2Opf('<dc:title>Book</dc:title>'));
      expect(r.authors).toHaveLength(0);
    });

    it('skips creator entries with empty text', () => {
      const xml = epub2Opf(`<dc:creator opf:role="aut">  </dc:creator>`);
      const r = parseOpf(xml);
      expect(r.authors).toHaveLength(0);
    });
  });

  describe('narrators', () => {
    it('reads an EPUB2 creator with role nrt as a narrator, not an author', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="aut">Author Name</dc:creator>
        <dc:creator opf:role="nrt">Narrator Name</dc:creator>
      `);
      const r = parseOpf(xml);
      expect(r.narrators).toEqual(['Narrator Name']);
      expect(r.authors).toEqual([{ name: 'Author Name', sortName: null }]);
    });

    it('reads an EPUB2 contributor with role nrt as a narrator', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="aut">Author Name</dc:creator>
        <dc:contributor opf:role="nrt">Narrator Name</dc:contributor>
      `);
      const r = parseOpf(xml);
      expect(r.narrators).toEqual(['Narrator Name']);
      expect(r.authors).toEqual([{ name: 'Author Name', sortName: null }]);
    });

    it('reads an EPUB3 narrator declared through refines', () => {
      const xml = epub3Opf(`
        <dc:creator id="cr1">Neil Gaiman</dc:creator>
        <meta refines="#cr1" property="role" scheme="marc:relators">aut</meta>
        <dc:contributor id="ct1">Lenny Henry</dc:contributor>
        <meta refines="#ct1" property="role" scheme="marc:relators">nrt</meta>
      `);
      const r = parseOpf(xml);
      expect(r.narrators).toEqual(['Lenny Henry']);
      expect(r.authors).toEqual([{ name: 'Neil Gaiman', sortName: null }]);
    });

    it.each(['creator', 'contributor'])('recognizes a later narrator role on a %s', (element) => {
      const xml = epub3Opf(`
        <dc:${element} id="person">Narrator Name</dc:${element}>
        <meta refines="#person" property="role">ann</meta>
        <meta refines="#person" property="role">http://id.loc.gov/vocabulary/relators/nrt</meta>
      `);

      const r = parseOpf(xml);
      expect(r.narrators).toEqual(['Narrator Name']);
      expect(r.authors).toEqual([]);
    });

    it.each([{ roles: ['aut', 'nrt'] }, { roles: ['nrt', 'aut'] }])('records a self-narrating creator in both roles for $roles', ({ roles }) => {
      const xml = epub3Opf(`
        <dc:creator id="person">Author Narrator</dc:creator>
        <meta refines="#person" property="file-as">Narrator, Author</meta>
        ${roles.map((role) => `<meta refines="#person" property="role">${role}</meta>`).join('\n')}
      `);

      const r = parseOpf(xml);
      expect(r.authors).toEqual([{ name: 'Author Narrator', sortName: 'Narrator, Author' }]);
      expect(r.narrators).toEqual(['Author Narrator']);
    });

    it('does not skip authorship when a multi-role creator repeats a previously collected narrator', () => {
      const xml = epub3Opf(`
        <dc:creator id="narrator">Author Narrator</dc:creator>
        <dc:creator id="author">author narrator</dc:creator>
        <meta refines="#narrator" property="role">nrt</meta>
        <meta refines="#author" property="role">nrt</meta>
        <meta refines="#author" property="role">aut</meta>
        <meta refines="#author" property="role">narrator</meta>
      `);

      const r = parseOpf(xml);
      expect(r.authors).toEqual([{ name: 'author narrator', sortName: null }]);
      expect(r.narrators).toEqual(['Author Narrator']);
    });

    it.each([{ roles: [] }, { roles: [''] }, { roles: ['aut'] }, { roles: ['aut', 'nrt'] }])(
      'does not promote a contributor with roles $roles to an author',
      ({ roles }) => {
        const xml = epub3Opf(`
          <dc:contributor id="person">Contributor Name</dc:contributor>
          ${roles.map((role) => `<meta refines="#person" property="role">${role}</meta>`).join('\n')}
        `);

        const r = parseOpf(xml);
        expect(r.authors).toEqual([]);
        expect(r.narrators).toEqual(roles.includes('nrt') ? ['Contributor Name'] : []);
      },
    );

    it('accepts a narrator role in full relator URI form', () => {
      const xml = epub3Opf(`
        <dc:contributor id="ct1">Rosamund Pike</dc:contributor>
        <meta refines="#ct1" property="role">http://id.loc.gov/vocabulary/relators/nrt</meta>
      `);
      expect(parseOpf(xml).narrators).toEqual(['Rosamund Pike']);
    });

    it('accepts uppercase role codes and the spelled-out word', () => {
      expect(parseOpf(epub2Opf(`<dc:creator opf:role="NRT">Jim Dale</dc:creator>`)).narrators).toEqual(['Jim Dale']);
      expect(parseOpf(epub2Opf(`<dc:contributor opf:role="narrator">Stephen Fry</dc:contributor>`)).narrators).toEqual(['Stephen Fry']);
    });

    it('keeps multiple narrators in document order', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="nrt">First Narrator</dc:creator>
        <dc:contributor opf:role="nrt">Second Narrator</dc:contributor>
      `);
      expect(parseOpf(xml).narrators).toEqual(['First Narrator', 'Second Narrator']);
    });

    it('deduplicates a narrator repeated as both creator and contributor', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="nrt">Bahni Turpin</dc:creator>
        <dc:contributor opf:role="nrt">bahni turpin</dc:contributor>
      `);
      expect(parseOpf(xml).narrators).toEqual(['Bahni Turpin']);
    });

    it('ignores contributors that declare no role, so packaging tools never become people', () => {
      const xml = epub2Opf(`
        <dc:creator opf:role="aut">Author Name</dc:creator>
        <dc:contributor>Some Tool</dc:contributor>
        <dc:contributor opf:role="bkp">calibre (7.16.0)</dc:contributor>
      `);
      const r = parseOpf(xml);
      expect(r.narrators).toEqual([]);
      expect(r.authors).toEqual([{ name: 'Author Name', sortName: null }]);
    });

    it('skips narrator entries with empty text', () => {
      const xml = epub2Opf(`<dc:contributor opf:role="nrt">   </dc:contributor>`);
      expect(parseOpf(xml).narrators).toEqual([]);
    });

    it('returns an empty narrators array when the OPF declares none', () => {
      const xml = epub2Opf(`<dc:creator opf:role="aut">Author Name</dc:creator>`);
      expect(parseOpf(xml).narrators).toEqual([]);
    });
  });

  describe('ISBN parsing', () => {
    it('detects bare ISBN-13 from unique identifier with no scheme', () => {
      const xml = epub3Opf(`<dc:identifier id="bookid">9780008337193</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.isbn13).toBe('9780008337193');
    });

    it('detects bare ISBN-10 from identifier with no scheme', () => {
      const xml = epub2Opf(`<dc:identifier id="bookid">0441013597</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.isbn10).toBe('0441013597');
    });

    it('does not treat a short numeric id with no scheme as an ISBN', () => {
      const xml = epub2Opf(`<dc:identifier id="bookid">12345</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.isbn10).toBeNull();
      expect(r.isbn13).toBeNull();
    });

    it('parses ISBN-13 from identifier with scheme isbn', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="ISBN">9780441013593</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn13).toBe('9780441013593');
      expect(r.isbn10).toBeNull();
    });

    it('parses ISBN-10 from identifier', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="ISBN">0441013597</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn10).toBe('0441013597');
      expect(r.isbn13).toBeNull();
    });

    it('detects ISBN from identifier value containing "isbn" prefix', () => {
      const xml = epub2Opf(`
        <dc:identifier id="uid">isbn:9780441013593</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn13).toBe('9780441013593');
    });

    it('handles ISBN with hyphens', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="ISBN">978-0-441-01359-3</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn13).toBe('9780441013593');
    });

    it('returns null for both ISBNs when not present', () => {
      const r = parseOpf(epub2Opf(''));
      expect(r.isbn10).toBeNull();
      expect(r.isbn13).toBeNull();
    });

    it('ignores identifier with wrong length', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="ISBN">12345</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn10).toBeNull();
      expect(r.isbn13).toBeNull();
    });
  });

  describe('series', () => {
    it('parses Calibre EPUB2 series from named meta tags', () => {
      const xml = epub2Opf(`
        <meta name="calibre:series" content="The Foundation Series"/>
        <meta name="calibre:series_index" content="1"/>
      `);
      const r = parseOpf(xml);
      expect(r.seriesName).toBe('The Foundation Series');
      expect(r.seriesIndex).toBe('1');
    });

    it.each([
      ['1.0', '1'],
      ['2.0', '2'],
      ['10.0', '10'],
      ['0.0', '0'],
      ['01.0', '01'],
      ['1', '1'],
      ['1.5', '1.5'],
      ['5.10', '5.10'],
      ['5.01', '5.01'],
      ['1.00', '1.00'],
      [' 1.0 ', '1'],
      ['-1.0', null],
      ['1e2', null],
      ['1.0.0', null],
    ])('maps Calibre series index %s to %s', (embedded, expected) => {
      const xml = epub2Opf(`
        <meta name="calibre:series" content="Discworld"/>
        <meta name="calibre:series_index" content="${embedded}"/>
      `);

      expect(parseOpf(xml).seriesIndex).toBe(expected);
    });

    it('parses EPUB3 belongs-to-collection series', () => {
      const xml = epub3Opf(`
        <meta id="series" property="belongs-to-collection">Dune Chronicles</meta>
        <meta refines="#series" property="collection-type">series</meta>
        <meta refines="#series" property="group-position">1</meta>
      `);
      const r = parseOpf(xml);
      expect(r.seriesName).toBe('Dune Chronicles');
      expect(r.seriesIndex).toBe('1');
    });

    it('preserves an exact EPUB3 group-position ending in .0', () => {
      const xml = epub3Opf(`
        <meta id="series" property="belongs-to-collection">Dune Chronicles</meta>
        <meta refines="#series" property="collection-type">series</meta>
        <meta refines="#series" property="group-position">1.0</meta>
      `);

      expect(parseOpf(xml).seriesIndex).toBe('1.0');
    });

    it('Calibre series takes precedence over EPUB3 belongs-to-collection', () => {
      const xml = epub3Opf(`
        <meta name="calibre:series" content="Calibre Series"/>
        <meta name="calibre:series_index" content="2"/>
        <meta property="belongs-to-collection">EPUB3 Series</meta>
      `);
      const r = parseOpf(xml);
      expect(r.seriesName).toBe('Calibre Series');
    });

    it('preserves series index 0 (valid for prequels)', () => {
      const xml = epub2Opf(`
        <meta name="calibre:series" content="Prequel Series"/>
        <meta name="calibre:series_index" content="0"/>
      `);
      const r = parseOpf(xml);
      expect(r.seriesName).toBe('Prequel Series');
      expect(r.seriesIndex).toBe('0');
    });

    it('returns null for series when not present', () => {
      const r = parseOpf(epub2Opf('<dc:title>Standalone</dc:title>'));
      expect(r.seriesName).toBeNull();
      expect(r.seriesIndex).toBeNull();
    });
  });

  describe('other metadata fields', () => {
    it('parses publisher', () => {
      const xml = epub2Opf(`<dc:publisher>Ace Books</dc:publisher>`);
      expect(parseOpf(xml).publisher).toBe('Ace Books');
    });

    it('parses language', () => {
      const xml = epub2Opf(`<dc:language>en</dc:language>`);
      expect(parseOpf(xml).language).toBe('en');
    });

    it('takes the first language and publisher of a file that names several', () => {
      const xml = epub2Opf(
        '<dc:language>en</dc:language><dc:language>fr</dc:language><dc:publisher>Ace Books</dc:publisher><dc:publisher>Orion</dc:publisher>',
      );
      expect(parseOpf(xml)).toMatchObject({ language: 'en', publisher: 'Ace Books' });
    });

    it('parses published year from date element', () => {
      const xml = epub2Opf(`<dc:date>1965-08-01</dc:date>`);
      expect(parseOpf(xml).publishedYear).toBe(1965);
    });

    it('parses year from a bare 4-digit date', () => {
      const xml = epub2Opf(`<dc:date>1951</dc:date>`);
      expect(parseOpf(xml).publishedYear).toBe(1951);
    });

    it('parses description', () => {
      const xml = epub2Opf(`<dc:description>A science fiction classic.</dc:description>`);
      expect(parseOpf(xml).description).toBe('A science fiction classic.');
    });

    it('parses genres from subject elements', () => {
      const xml = epub2Opf(`
        <dc:subject>Science Fiction</dc:subject>
        <dc:subject>Space Opera</dc:subject>
      `);
      const r = parseOpf(xml);
      expect(r.genres).toEqual(['Science Fiction', 'Space Opera']);
      expect(r.tags).toHaveLength(0);
    });

    it('returns empty tags array when no bookorbit:tags meta', () => {
      const r = parseOpf(epub2Opf(''));
      expect(r.tags).toHaveLength(0);
    });

    it('parses bookorbit:tags from an EPUB3 property meta with a JSON array value', () => {
      const xml = epub3Opf(`
        <meta property="bookorbit:tags">["Science Fiction", "Classic"]</meta>
      `);
      const r = parseOpf(xml);
      expect(r.tags).toEqual(['Science Fiction', 'Classic']);
    });
  });

  describe('provider identifiers', () => {
    it('parses Google Books ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="GOOGLE">RPyFDwAAQBAJ</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.googleBooksId).toBe('RPyFDwAAQBAJ');
    });

    it('parses Amazon ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="AMAZON">198893706X</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.amazonId).toBe('198893706X');
    });

    it('parses Goodreads ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="GOODREADS">42129393</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.goodreadsId).toBe('42129393');
    });

    it('parses OpenLibrary ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="OPENLIBRARY">OL20652610W</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.openLibraryId).toBe('OL20652610W');
    });

    it('parses Hardcover ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="HARDCOVER">new-orleans-rush</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.hardcoverId).toBe('new-orleans-rush');
    });

    it('parses Hardcover edition ID from opf:scheme, urn, and prefix formats', () => {
      expect(parseOpf(epub2Opf(`<dc:identifier opf:scheme="HARDCOVER_EDITION">8941973</dc:identifier>`)).hardcoverEditionId).toBe('8941973');
      expect(parseOpf(epub2Opf(`<dc:identifier>urn:hardcover_edition:8941974</dc:identifier>`)).hardcoverEditionId).toBe('8941974');
      expect(parseOpf(epub3Opf(`<dc:identifier>hardcover-edition:8941975</dc:identifier>`)).hardcoverEditionId).toBe('8941975');
    });

    it('parses iTunes ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="ITUNES">123456789</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.itunesId).toBe('123456789');
    });

    it('parses RanobeDB ID from opf:scheme attribute', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="RANOBEDB">ranobe-1</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.ranobedbId).toBe('ranobe-1');
    });

    it('parses provider IDs from legacy urn: format (backward compat)', () => {
      const xml = epub2Opf(`
        <dc:identifier>urn:google:RPyFDwAAQBAJ</dc:identifier>
        <dc:identifier>urn:amazon:198893706X</dc:identifier>
        <dc:identifier>urn:goodreads:42129393</dc:identifier>
        <dc:identifier>urn:openlibrary:OL20652610W</dc:identifier>
        <dc:identifier>urn:ranobedb:ranobe-legacy</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.googleBooksId).toBe('RPyFDwAAQBAJ');
      expect(r.amazonId).toBe('198893706X');
      expect(r.goodreadsId).toBe('42129393');
      expect(r.openLibraryId).toBe('OL20652610W');
      expect(r.ranobedbId).toBe('ranobe-legacy');
    });

    it('normalizes urn-prefixed provider IDs when opf:scheme is present', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="GOOGLE">urn:google:RPyFDwAAQBAJ</dc:identifier>
        <dc:identifier opf:scheme="AMAZON">urn:amazon:0345415000</dc:identifier>
        <dc:identifier opf:scheme="GOODREADS">urn:goodreads:42129393</dc:identifier>
        <dc:identifier opf:scheme="HARDCOVER">urn:hardcover:new-orleans-rush</dc:identifier>
        <dc:identifier opf:scheme="OPENLIBRARY">urn:openlibrary:OL20652610W</dc:identifier>
        <dc:identifier opf:scheme="RANOBEDB">urn:ranobedb:ranobe-legacy</dc:identifier>
        <dc:identifier opf:scheme="KOBO">urn:kobo:kobo-123</dc:identifier>
        <dc:identifier opf:scheme="LUBIMYCZYTAC">urn:lubimyczytac:lub-99999</dc:identifier>
        <dc:identifier opf:scheme="ALADIN">urn:aladin:9791190090018</dc:identifier>
        <dc:identifier opf:scheme="ITUNES">urn:itunes:123456789</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.googleBooksId).toBe('RPyFDwAAQBAJ');
      expect(r.amazonId).toBe('0345415000');
      expect(r.goodreadsId).toBe('42129393');
      expect(r.hardcoverId).toBe('new-orleans-rush');
      expect(r.openLibraryId).toBe('OL20652610W');
      expect(r.ranobedbId).toBe('ranobe-legacy');
      expect(r.koboId).toBe('kobo-123');
      expect(r.lubimyczytacId).toBe('lub-99999');
      expect(r.aladinId).toBe('9791190090018');
      expect(r.itunesId).toBe('123456789');
    });

    it('normalizes the real-world Amazon URN value that exceeds the amazon_id column when untrimmed', () => {
      const r = parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">urn:amazon:0345415000</dc:identifier>`));
      expect(r.amazonId).toBe('0345415000');
      expect(r.amazonId).toHaveLength(10);
    });

    // Regression: an identifier wider than its column used to be handed on verbatim, which failed
    // the metadata write with a Postgres 22001 and made the next manual save 400 on a field the
    // user never touched. See issue #1015.
    it('drops a scheme identifier that cannot fit its column instead of truncating it', () => {
      const r = parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">https://www.amazon.com/dp/0345415000</dc:identifier>`));
      expect(r.amazonId).toBeNull();
    });

    it('drops an over-long identifier left by a urn: or Calibre prefix', () => {
      expect(parseOpf(epub2Opf(`<dc:identifier>urn:amazon:${'A'.repeat(21)}</dc:identifier>`)).amazonId).toBeNull();
      expect(parseOpf(epub2Opf(`<dc:identifier>asin:${'A'.repeat(21)}</dc:identifier>`)).amazonId).toBeNull();
    });

    it('keeps an identifier sitting exactly on the column bound', () => {
      expect(parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">${'A'.repeat(20)}</dc:identifier>`)).amazonId).toBe('A'.repeat(20));
      expect(parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">${'A'.repeat(21)}</dc:identifier>`)).amazonId).toBeNull();
    });

    it('applies each provider its own bound rather than one shared limit', () => {
      const wide = 'B'.repeat(60);
      const r = parseOpf(
        epub2Opf(`
        <dc:identifier opf:scheme="GOOGLE">${wide}</dc:identifier>
        <dc:identifier opf:scheme="HARDCOVER">${wide}</dc:identifier>
      `),
      );
      // google_books_id is varchar(50); hardcover_id is varchar(255).
      expect(r.googleBooksId).toBeNull();
      expect(r.hardcoverId).toBe(wide);
    });

    it('lets a shorter identifier win when the preferred one is dropped for length', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="AMAZON">https://www.amazon.com/dp/0345415000</dc:identifier>
        <dc:identifier>urn:amazon:0345415000</dc:identifier>
      `);
      expect(parseOpf(xml).amazonId).toBe('0345415000');
    });

    it('does not let an over-long value block the ISBN parsed from the same file', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="ISBN">9781635766271</dc:identifier>
        <dc:identifier opf:scheme="AMAZON">${'A'.repeat(64)}</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn13).toBe('9781635766271');
      expect(r.amazonId).toBeNull();
    });

    it('normalizes provider URN prefixes case-insensitively', () => {
      const xml = epub2Opf(`
        <dc:identifier>URN:GOOGLE:CaseSensitiveGoogleId</dc:identifier>
        <dc:identifier>URN:AMAZON:B0G3YRNY6Y</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.googleBooksId).toBe('CaseSensitiveGoogleId');
      expect(r.amazonId).toBe('B0G3YRNY6Y');
    });

    it('normalizes Amazon alias prefixes when opf:scheme is present', () => {
      expect(parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">amazon:B0G3YRNY6Y</dc:identifier>`)).amazonId).toBe('B0G3YRNY6Y');
      expect(parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">asin:B0G3YRNY6Y</dc:identifier>`)).amazonId).toBe('B0G3YRNY6Y');
      expect(parseOpf(epub2Opf(`<dc:identifier opf:scheme="AMAZON">mobi-asin:B0ABCDEFGH</dc:identifier>`)).amazonId).toBe('B0ABCDEFGH');
    });

    it('opf:scheme format wins over urn: when both are present for the same provider', () => {
      // urn: appears first in document order; scheme should still win.
      const xml = epub2Opf(`
        <dc:identifier>urn:google:OLD_URN_VALUE</dc:identifier>
        <dc:identifier opf:scheme="GOOGLE">SCHEME_VALUE</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.googleBooksId).toBe('SCHEME_VALUE');
    });

    it('opf:scheme wins even when urn: appears after it in document order', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="AMAZON">SCHEME_ASIN</dc:identifier>
        <dc:identifier>urn:amazon:URN_ASIN</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.amazonId).toBe('SCHEME_ASIN');
    });

    it('parses all providers together from a mixed real-world file (opf:scheme format)', () => {
      const xml = epub2Opf(`
        <dc:identifier opf:scheme="ISBN">9781635766271</dc:identifier>
        <dc:identifier opf:scheme="GOOGLE">RPyFDwAAQBAJ</dc:identifier>
        <dc:identifier opf:scheme="AMAZON">198893706X</dc:identifier>
        <dc:identifier opf:scheme="GOODREADS">42129393</dc:identifier>
        <dc:identifier opf:scheme="OPENLIBRARY">OL20652610W</dc:identifier>
        <dc:identifier opf:scheme="RANOBEDB">ranobe-1</dc:identifier>
      `);
      const r = parseOpf(xml);
      expect(r.isbn13).toBe('9781635766271');
      expect(r.googleBooksId).toBe('RPyFDwAAQBAJ');
      expect(r.amazonId).toBe('198893706X');
      expect(r.goodreadsId).toBe('42129393');
      expect(r.openLibraryId).toBe('OL20652610W');
      expect(r.ranobedbId).toBe('ranobe-1');
    });

    it('is case-insensitive for opf:scheme values', () => {
      const xml = epub2Opf(`<dc:identifier opf:scheme="google">lowercaseId</dc:identifier>`);
      const r = parseOpf(xml);
      expect(r.googleBooksId).toBe('lowercaseId');
    });

    it('returns null for all provider IDs when no identifiers present', () => {
      const r = parseOpf(epub2Opf(''));
      expect(r.googleBooksId).toBeNull();
      expect(r.amazonId).toBeNull();
      expect(r.goodreadsId).toBeNull();
      expect(r.hardcoverId).toBeNull();
      expect(r.hardcoverEditionId).toBeNull();
      expect(r.openLibraryId).toBeNull();
      expect(r.ranobedbId).toBeNull();
      expect(r.itunesId).toBeNull();
    });

    describe('Calibre prefix:value identifiers (opf3 fallback)', () => {
      it('parses every known provider prefix from bare prefix:value text', () => {
        const xml = epub3Opf(`
          <dc:identifier>amazon:B0G3YRNY6Y</dc:identifier>
          <dc:identifier>goodreads:244564568</dc:identifier>
          <dc:identifier>google:ABCD1234</dc:identifier>
          <dc:identifier>openlibrary:OL99999999W</dc:identifier>
          <dc:identifier>hardcover:test-book-slug</dc:identifier>
          <dc:identifier>hardcover_edition:8941973</dc:identifier>
          <dc:identifier>kobo:test-kobo-id</dc:identifier>
          <dc:identifier>itunes:987654321</dc:identifier>
          <dc:identifier>lubimyczytac:lub-99999</dc:identifier>
          <dc:identifier>ranobedb:ranobe-999</dc:identifier>
        `);
        const r = parseOpf(xml);
        expect(r.amazonId).toBe('B0G3YRNY6Y');
        expect(r.goodreadsId).toBe('244564568');
        expect(r.googleBooksId).toBe('ABCD1234');
        expect(r.openLibraryId).toBe('OL99999999W');
        expect(r.hardcoverId).toBe('test-book-slug');
        expect(r.hardcoverEditionId).toBe('8941973');
        expect(r.koboId).toBe('test-kobo-id');
        expect(r.itunesId).toBe('987654321');
        expect(r.lubimyczytacId).toBe('lub-99999');
        expect(r.ranobedbId).toBe('ranobe-999');
      });

      it('maps both asin: and mobi-asin: to amazonId', () => {
        expect(parseOpf(epub3Opf(`<dc:identifier>asin:B0G3YRNY6Y</dc:identifier>`)).amazonId).toBe('B0G3YRNY6Y');
        expect(parseOpf(epub3Opf(`<dc:identifier>mobi-asin:B0ABCDEFGH</dc:identifier>`)).amazonId).toBe('B0ABCDEFGH');
      });

      it('lets opf:scheme win over prefix:value for the same provider', () => {
        const xml = epub2Opf(`
          <dc:identifier>amazon:PREFIX_ASIN</dc:identifier>
          <dc:identifier opf:scheme="AMAZON">SCHEME_ASIN</dc:identifier>
        `);
        expect(parseOpf(xml).amazonId).toBe('SCHEME_ASIN');
      });

      it('lets urn: win over prefix:value for the same provider', () => {
        const xml = epub2Opf(`
          <dc:identifier>amazon:PREFIX_ASIN</dc:identifier>
          <dc:identifier>urn:amazon:URN_ASIN</dc:identifier>
        `);
        expect(parseOpf(xml).amazonId).toBe('URN_ASIN');
      });

      it('uses prefix:value only as a fallback when scheme and urn are absent', () => {
        const xml = epub3Opf(`<dc:identifier>amazon:ONLY_PREFIX</dc:identifier>`);
        expect(parseOpf(xml).amazonId).toBe('ONLY_PREFIX');
      });

      it('ignores unknown prefixes', () => {
        const xml = epub3Opf(`
          <dc:identifier>uuid:123e4567-e89b-12d3-a456-426614174000</dc:identifier>
          <dc:identifier>calibre:12345</dc:identifier>
          <dc:identifier>doi:10.1000/xyz123</dc:identifier>
        `);
        const r = parseOpf(xml);
        expect(r.amazonId).toBeNull();
        expect(r.googleBooksId).toBeNull();
        expect(r.goodreadsId).toBeNull();
        expect(r.openLibraryId).toBeNull();
      });

      it('still parses isbn:VALUE as an ISBN, not a provider id', () => {
        const r = parseOpf(epub3Opf(`<dc:identifier>isbn:9780441013593</dc:identifier>`));
        expect(r.isbn13).toBe('9780441013593');
        expect(r.amazonId).toBeNull();
        expect(r.googleBooksId).toBeNull();
      });

      it('splits on the first colon only, keeping colons in the id', () => {
        const r = parseOpf(epub3Opf(`<dc:identifier>hardcover:some:slug</dc:identifier>`));
        expect(r.hardcoverId).toBe('some:slug');
      });

      it('matches the prefix case-insensitively while preserving the id case', () => {
        const r = parseOpf(epub3Opf(`<dc:identifier>AMAZON:B0G3YRNY6Y</dc:identifier>`));
        expect(r.amazonId).toBe('B0G3YRNY6Y');
      });

      it('ignores a known prefix with an empty value', () => {
        const r = parseOpf(epub3Opf(`<dc:identifier>amazon:</dc:identifier>`));
        expect(r.amazonId).toBeNull();
      });

      it('ignores a bare identifier with no colon', () => {
        const r = parseOpf(epub3Opf(`<dc:identifier>SOMEBAREID</dc:identifier>`));
        expect(r.amazonId).toBeNull();
        expect(r.googleBooksId).toBeNull();
      });

      it('parses a full real-world Calibre 9.x opf3 identifier block', () => {
        const xml = epub3Opf(`
          <dc:identifier>urn:uuid:5f3c2b1a-0000-4444-8888-aaaabbbbcccc</dc:identifier>
          <dc:identifier>amazon:B0G3YRNY6Y</dc:identifier>
          <dc:identifier>goodreads:244564568</dc:identifier>
          <dc:identifier>google:ABCD1234</dc:identifier>
        `);
        const r = parseOpf(xml);
        expect(r.amazonId).toBe('B0G3YRNY6Y');
        expect(r.goodreadsId).toBe('244564568');
        expect(r.googleBooksId).toBe('ABCD1234');
      });
    });
  });

  describe('Calibre user_metadata (pageCount & subtitle)', () => {
    it('parses page count from a #pagecount custom column', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#pagecount":{"#value#":353}}</meta>`);
      expect(parseOpf(xml).pageCount).toBe(353);
    });

    it('parses page count from a #page_count custom column', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#page_count":{"#value#":400}}</meta>`);
      expect(parseOpf(xml).pageCount).toBe(400);
    });

    it('parses a string numeric page count value', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#page_count":{"#value#":"400"}}</meta>`);
      expect(parseOpf(xml).pageCount).toBe(400);
    });

    it('parses subtitle from a #subtitle custom column', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#subtitle":{"#value#":"A Subtitle"}}</meta>`);
      expect(parseOpf(xml).subtitle).toBe('A Subtitle');
    });

    it('parses page count and subtitle together from one blob (issue sample)', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#pagecount":{"#value#":353},"#subtitle":{"#value#":"TEST-SUBTITLE"}}</meta>`);
      const r = parseOpf(xml);
      expect(r.pageCount).toBe(353);
      expect(r.subtitle).toBe('TEST-SUBTITLE');
    });

    it('prefers bookorbit:page_count over the Calibre user_metadata page count', () => {
      const xml = epub3Opf(`
        <meta property="bookorbit:page_count">100</meta>
        <meta property="calibre:user_metadata">{"#pagecount":{"#value#":353}}</meta>
      `);
      expect(parseOpf(xml).pageCount).toBe(100);
    });

    it('prefers the EPUB3 title-type subtitle over the Calibre user_metadata subtitle', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">Main Title</dc:title>
        <dc:title id="t2">Real Subtitle</dc:title>
        <meta refines="#t2" property="title-type">subtitle</meta>
        <meta property="calibre:user_metadata">{"#subtitle":{"#value#":"Calibre Subtitle"}}</meta>
      `);
      expect(parseOpf(xml).subtitle).toBe('Real Subtitle');
    });

    it('ignores a malformed user_metadata JSON blob without throwing', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{not valid json}</meta>`);
      const r = parseOpf(xml);
      expect(r.pageCount).toBeNull();
      expect(r.subtitle).toBeNull();
    });

    it('ignores a zero or negative page count value', () => {
      expect(parseOpf(epub3Opf(`<meta property="calibre:user_metadata">{"#pagecount":{"#value#":0}}</meta>`)).pageCount).toBeNull();
      expect(parseOpf(epub3Opf(`<meta property="calibre:user_metadata">{"#pagecount":{"#value#":-5}}</meta>`)).pageCount).toBeNull();
    });

    it('ignores a non-string subtitle value', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#subtitle":{"#value#":42}}</meta>`);
      expect(parseOpf(xml).subtitle).toBeNull();
    });

    it('leaves fields null when the blob has only unrelated columns', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#myrating":{"#value#":5}}</meta>`);
      const r = parseOpf(xml);
      expect(r.pageCount).toBeNull();
      expect(r.subtitle).toBeNull();
    });

    it('ignores a blob that is a JSON array rather than an object', () => {
      const r = parseOpf(epub3Opf(`<meta property="calibre:user_metadata">[1,2,3]</meta>`));
      expect(r.pageCount).toBeNull();
      expect(r.subtitle).toBeNull();
    });

    it('ignores a column whose value is not an object with a #value# key', () => {
      const r = parseOpf(epub3Opf(`<meta property="calibre:user_metadata">{"#pagecount":353,"#subtitle":{}}</meta>`));
      expect(r.pageCount).toBeNull();
      expect(r.subtitle).toBeNull();
    });

    it('ignores a non-numeric page count value', () => {
      const r = parseOpf(epub3Opf(`<meta property="calibre:user_metadata">{"#pagecount":{"#value#":"lots"}}</meta>`));
      expect(r.pageCount).toBeNull();
    });

    it('parses extra tags from a #extra_tags column with a JSON array value', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#extra_tags":{"#value#":["Horror","Historical Fiction"]}}</meta>`);
      expect(parseOpf(xml).tags).toEqual(['Horror', 'Historical Fiction']);
    });

    it('parses extra tags from a #extra_tags column with a pipe-delimited string value', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#extra_tags":{"#value#":"Horror|Historical Fiction"}}</meta>`);
      expect(parseOpf(xml).tags).toEqual(['Horror', 'Historical Fiction']);
    });

    it('parses extra tags from a #extra_tags column with a comma-delimited string value (Calibre tags column format)', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#extra_tags":{"#value#":"Horror, Historical Fiction"}}</meta>`);
      expect(parseOpf(xml).tags).toEqual(['Horror', 'Historical Fiction']);
    });

    it('prefers pipe over comma when both are present in a #extra_tags string value', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#extra_tags":{"#value#":"History, Modern|Fantasy"}}</meta>`);
      expect(parseOpf(xml).tags).toEqual(['History, Modern', 'Fantasy']);
    });

    it('merges #extra_tags with bookorbit:tags and deduplicates', () => {
      const xml = epub3Opf(`
        <meta property="bookorbit:tags">["Horror","Classic"]</meta>
        <meta property="calibre:user_metadata">{"#extra_tags":{"#value#":["Classic","Historical Fiction"]}}</meta>
      `);
      expect(parseOpf(xml).tags).toEqual(['Horror', 'Classic', 'Historical Fiction']);
    });

    it('contributes nothing when #extra_tags value is an empty array', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#extra_tags":{"#value#":[]}}</meta>`);
      expect(parseOpf(xml).tags).toHaveLength(0);
    });

    it('ignores a non-string, non-array #extra_tags value', () => {
      const xml = epub3Opf(`<meta property="calibre:user_metadata">{"#extra_tags":{"#value#":42}}</meta>`);
      expect(parseOpf(xml).tags).toHaveLength(0);
    });
  });

  describe('graceful handling of bad input', () => {
    it('returns empty result for empty metadata', () => {
      const r = parseOpf(epub2Opf(''));
      expect(r.title).toBeNull();
      expect(r.authors).toHaveLength(0);
      expect(r.tags).toHaveLength(0);
    });

    it('returns empty result for minimal valid XML', () => {
      const r = parseOpf('<package/>');
      expect(r.title).toBeNull();
      expect(r.authors).toHaveLength(0);
    });
  });

  describe('coverHref', () => {
    it('returns null when no guide, manifest cover-image, or calibre cover meta is present', () => {
      const r = parseOpf(epub2Opf('<dc:title>No Cover</dc:title>'));
      expect(r.coverHref).toBeNull();
    });

    it('extracts href from EPUB2 guide reference with type="cover"', () => {
      const xml = epub2OpfFull({
        metadata: '<dc:title>Test</dc:title>',
        guide: '<reference type="cover" title="Cover" href="cover.jpg"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('cover.jpg');
    });

    it('is case-insensitive for the guide reference type attribute', () => {
      const xml = epub2OpfFull({
        guide: '<reference type="Cover" href="COVER.JPG"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('COVER.JPG');
    });

    it('ignores guide references whose type is not "cover"', () => {
      const xml = epub2OpfFull({
        guide: '<reference type="toc" href="toc.html"/>',
      });
      expect(parseOpf(xml).coverHref).toBeNull();
    });

    it('skips guide references with an empty href and continues to next source', () => {
      const xml = epub2OpfFull({
        guide: '<reference type="cover" href=""/>',
        manifest: '<item id="cover-img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('images/cover.jpg');
    });

    it('extracts href from EPUB3 manifest item with properties="cover-image"', () => {
      const xml = epub3OpfFull({
        manifest: '<item id="cover-img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('images/cover.jpg');
    });

    it('extracts href when "cover-image" is one of multiple space-separated manifest item properties', () => {
      const xml = epub3OpfFull({
        manifest: '<item id="cover-img" href="cover.png" media-type="image/png" properties="cover-image mathml"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('cover.png');
    });

    it('resolves Calibre meta name="cover" through manifest item id lookup', () => {
      const xml = epub2OpfFull({
        metadata: '<meta name="cover" content="cover-image-id"/>',
        manifest: '<item id="cover-image-id" href="images/cover.jpg" media-type="image/jpeg"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('images/cover.jpg');
    });

    it('returns null when Calibre cover meta points to a manifest item id that does not exist', () => {
      const xml = epub2OpfFull({
        metadata: '<meta name="cover" content="missing-id"/>',
        manifest: '<item id="other-id" href="other.jpg" media-type="image/jpeg"/>',
      });
      expect(parseOpf(xml).coverHref).toBeNull();
    });

    it('guide reference takes priority over EPUB3 manifest cover-image', () => {
      const xml = epub2OpfFull({
        manifest: '<item id="cover-img" href="manifest-cover.jpg" media-type="image/jpeg" properties="cover-image"/>',
        guide: '<reference type="cover" href="guide-cover.jpg"/>',
      });
      expect(parseOpf(xml).coverHref).toBe('guide-cover.jpg');
    });

    it('manifest cover-image takes priority over Calibre meta lookup', () => {
      const xml = epub3OpfFull({
        metadata: '<meta name="cover" content="calibre-img"/>',
        manifest: `
          <item id="calibre-img" href="calibre-cover.jpg" media-type="image/jpeg"/>
          <item id="epub3-cover" href="epub3-cover.jpg" media-type="image/jpeg" properties="cover-image"/>
        `,
      });
      expect(parseOpf(xml).coverHref).toBe('epub3-cover.jpg');
    });
  });

  describe('rendition layout', () => {
    it('parses the pre-paginated declaration a comic converter writes', () => {
      const xml = epub3Opf(`
        <dc:title>Manga Vol. 1</dc:title>
        <meta property="rendition:spread">landscape</meta>
        <meta property="rendition:layout">pre-paginated</meta>
      `);
      expect(parseOpf(xml).renditionLayout).toBe('pre-paginated');
    });

    it('parses a reflowable declaration without confusing it for a fixed layout', () => {
      const xml = epub3Opf(`
        <dc:title>Novel</dc:title>
        <meta property="rendition:layout">reflowable</meta>
      `);
      expect(parseOpf(xml).renditionLayout).toBe('reflowable');
    });

    it('is null when the OPF declares no layout at all', () => {
      expect(parseOpf(epub3Opf('<dc:title>Novel</dc:title>')).renditionLayout).toBeNull();
    });

    it('reads the declaration through a namespace-prefixed meta element', () => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="3.0">
  <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Manga Vol. 2</dc:title>
    <opf:meta property="rendition:layout">pre-paginated</opf:meta>
  </opf:metadata>
</opf:package>`;
      expect(parseOpf(xml).renditionLayout).toBe('pre-paginated');
    });

    it('ignores a spine-level fixed-layout override so a mostly reflowable book stays reflowable', () => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Novel</dc:title></metadata>
  <spine><itemref idref="map" properties="rendition:layout-pre-paginated"/></spine>
</package>`;
      expect(parseOpf(xml).renditionLayout).toBeNull();
    });
  });

  describe('sort title', () => {
    it('reads the EPUB 3 file-as refinement of the main title', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#t1" property="file-as">Hobbit, The</meta>
      `);
      expect(parseOpf(xml)).toMatchObject({ title: 'The Hobbit', sortTitle: 'Hobbit, The' });
    });

    it('reads the refinement whatever order the attributes and elements come in', () => {
      const xml = epub3Opf(`
        <meta property="file-as" refines="#t1">Hobbit, The</meta>
        <dc:title id="t1">The Hobbit</dc:title>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('reads the refinement beside other refinements of the title', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#t1" property="title-type">main</meta>
        <meta refines="#t1" property="display-seq">1</meta>
        <meta refines="#t1" property="file-as">Hobbit, The</meta>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it("reads Calibre's calibre:title_sort from an EPUB 2 package", () => {
      const xml = epub2Opf(`
        <dc:title>The Hobbit</dc:title>
        <meta name="calibre:title_sort" content="Hobbit, The"/>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it("reads Calibre's meta from an EPUB 3 package that has no refinement", () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta name="calibre:title_sort" content="Hobbit, The"/>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('prefers the correctly targeted refinement when both are present', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#t1" property="file-as">Hobbit, The</meta>
        <meta name="calibre:title_sort" content="Hobbit"/>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('falls back to the Calibre meta when the refinement is blank', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#t1" property="file-as">   </meta>
        <meta name="calibre:title_sort" content="Hobbit, The"/>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('trims the value', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#t1" property="file-as">
          Hobbit, The
        </meta>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
      expect(parseOpf(epub2Opf('<dc:title>X</dc:title><meta name="calibre:title_sort" content="  Hobbit, The  "/>')).sortTitle).toBe('Hobbit, The');
    });

    it('is null when the file carries none, or only blank ones', () => {
      expect(parseOpf(epub2Opf('<dc:title>The Hobbit</dc:title>')).sortTitle).toBeNull();
      expect(parseOpf(epub2Opf('<dc:title>The Hobbit</dc:title><meta name="calibre:title_sort" content="  "/>')).sortTitle).toBeNull();
      expect(parseOpf(epub2Opf('<dc:title>The Hobbit</dc:title><meta name="calibre:title_sort"/>')).sortTitle).toBeNull();
      expect(parseOpf(epub3Opf('<dc:title id="t1">The Hobbit</dc:title><meta refines="#t1" property="file-as"></meta>')).sortTitle).toBeNull();
      expect(parseOpf(epub2Opf('')).sortTitle).toBeNull();
    });

    it('never takes the refinement of the subtitle', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">Main Title</dc:title>
        <dc:title id="t2">The Subtitle</dc:title>
        <meta refines="#t2" property="title-type">subtitle</meta>
        <meta refines="#t2" property="file-as">Subtitle, The</meta>
      `);
      expect(parseOpf(xml)).toMatchObject({ title: 'Main Title', subtitle: 'The Subtitle', sortTitle: null });
    });

    it('takes the main title refinement when the subtitle element comes first', () => {
      const xml = epub3Opf(`
        <dc:title id="t2">The Subtitle</dc:title>
        <dc:title id="t1">Main Title</dc:title>
        <meta refines="#t2" property="title-type">subtitle</meta>
        <meta refines="#t2" property="file-as">Subtitle, The</meta>
        <meta refines="#t1" property="title-type">main</meta>
        <meta refines="#t1" property="file-as">Main Title</meta>
      `);
      expect(parseOpf(xml)).toMatchObject({ title: 'Main Title', subtitle: 'The Subtitle', sortTitle: 'Main Title' });
    });

    it('takes the refinement of the main title and ignores the subtitle one beside it', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <dc:title id="t2">There and Back Again</dc:title>
        <meta refines="#t1" property="file-as">Hobbit, The</meta>
        <meta refines="#t2" property="title-type">subtitle</meta>
        <meta refines="#t2" property="file-as">There and Back Again</meta>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('ignores a refinement of the one title when that title is itself marked a subtitle', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">Only Title</dc:title>
        <meta refines="#t1" property="title-type">subtitle</meta>
        <meta refines="#t1" property="file-as">Title, Only</meta>
      `);
      expect(parseOpf(xml).sortTitle).toBeNull();
    });

    it('never takes the file-as of a creator', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <dc:creator id="author">J. R. R. Tolkien</dc:creator>
        <meta refines="#author" property="file-as">Tolkien, J. R. R.</meta>
      `);
      const r = parseOpf(xml);
      expect(r.sortTitle).toBeNull();
      expect(r.authors).toEqual([{ name: 'J. R. R. Tolkien', sortName: 'Tolkien, J. R. R.' }]);
    });

    it('ignores a refinement that points at nothing, at a title without an id, or without a fragment target', () => {
      expect(
        parseOpf(epub3Opf('<dc:title id="t1">The Hobbit</dc:title><meta refines="#missing" property="file-as">Hobbit, The</meta>')).sortTitle,
      ).toBeNull();
      expect(parseOpf(epub3Opf('<dc:title>The Hobbit</dc:title><meta refines="#" property="file-as">Hobbit, The</meta>')).sortTitle).toBeNull();
      expect(parseOpf(epub3Opf('<dc:title>The Hobbit</dc:title><meta property="file-as">Hobbit, The</meta>')).sortTitle).toBeNull();
      expect(
        parseOpf(epub3Opf('<dc:title id="t1">The Hobbit</dc:title><meta refines="" property="file-as">Hobbit, The</meta>')).sortTitle,
      ).toBeNull();
    });

    it('falls back to the Calibre meta when the refinement is malformed', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#missing" property="file-as">Wrong</meta>
        <meta name="calibre:title_sort" content="Hobbit, The"/>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('ignores a refinement when the title shares its id with another element', () => {
      const xml = epub3Opf(`
        <dc:title id="shared">The Hobbit</dc:title>
        <dc:creator id="shared">J. R. R. Tolkien</dc:creator>
        <meta refines="#shared" property="file-as">Tolkien, J. R. R.</meta>
      `);
      expect(parseOpf(xml).sortTitle).toBeNull();
    });

    it('ignores a refinement when the main title and the subtitle share an id', () => {
      const xml = epub3Opf(`
        <dc:title id="t">The Hobbit</dc:title>
        <dc:title id="t">There and Back Again</dc:title>
        <meta refines="#t" property="file-as">Hobbit, The</meta>
      `);
      expect(parseOpf(xml).sortTitle).toBeNull();
    });

    it('takes the first non-blank file-as when the title is refined more than once', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The Hobbit</dc:title>
        <meta refines="#t1" property="file-as"></meta>
        <meta refines="#t1" property="file-as">Hobbit, The</meta>
        <meta refines="#t1" property="file-as">Another</meta>
      `);
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('reads a sort title through namespace-prefixed meta elements', () => {
      const xml = `<?xml version="1.0" encoding="utf-8"?>
<opf:package xmlns:opf="http://www.idpf.org/2007/opf" version="3.0">
  <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title id="t1">The Hobbit</dc:title>
    <opf:meta refines="#t1" property="file-as">Hobbit, The</opf:meta>
  </opf:metadata>
</opf:package>`;
      expect(parseOpf(xml).sortTitle).toBe('Hobbit, The');
    });

    it('does not take the file-as of a title when a title-less package only carries a refinement', () => {
      expect(parseOpf(epub3Opf('<meta refines="#t1" property="file-as">Hobbit, The</meta>')).sortTitle).toBeNull();
    });

    it('reads the sort title of a title that is also a file name, without rewriting it', () => {
      const xml = epub3Opf(`
        <dc:title id="t1">The_Hobbit.epub</dc:title>
        <meta refines="#t1" property="file-as">Hobbit, The</meta>
      `);
      expect(parseOpf(xml)).toMatchObject({ title: 'The Hobbit', sortTitle: 'Hobbit, The' });
    });
  });
});
