import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import iconv from 'iconv-lite';

import { parseFb2File, readFb2IsbnHits } from './fb2-parser';

let folder: string;
let book: string;

function fb2Buffer(titleInfo: string, publishInfo = '', description = ''): Buffer {
  return Buffer.from(makeFb2(titleInfo, publishInfo, description), 'utf8');
}

function makeFb2(titleInfo: string, publishInfo = '', description = ''): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
  <description>
    <title-info>
      ${titleInfo}
    </title-info>
    ${publishInfo ? `<publish-info>${publishInfo}</publish-info>` : ''}
  </description>
  ${description}
</FictionBook>`;
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fb2-parser-'));
  book = join(folder, 'book.fb2');
});
afterAll(() => rm(folder, { recursive: true, force: true }));

describe('parseFb2File', () => {
  describe('title', () => {
    it('extracts book title', async () => {
      await writeFile(book, fb2Buffer('<book-title>War and Peace</book-title>'));
      const r = await parseFb2File(book);
      expect(r?.title).toBe('War and Peace');
    });

    it('returns null title when book-title element is absent (other fields present)', async () => {
      // title-info with only a lang tag — titleInfo is truthy but book-title is missing
      await writeFile(book, fb2Buffer('<lang>en</lang>'));
      const r = await parseFb2File(book);
      expect(r?.title).toBeNull();
    });
  });

  describe('authors', () => {
    it('constructs author name from first + last name', async () => {
      await writeFile(
        book,
        fb2Buffer(`
          <author>
            <first-name>Leo</first-name>
            <last-name>Tolstoy</last-name>
          </author>
        `),
      );
      const r = await parseFb2File(book);
      expect(r?.authors).toHaveLength(1);
      expect(r?.authors[0].name).toBe('Leo Tolstoy');
      expect(r?.authors[0].sortName).toBe('Tolstoy, Leo');
    });

    it('includes middle name in display name', async () => {
      await writeFile(
        book,
        fb2Buffer(`
          <author>
            <first-name>John</first-name>
            <middle-name>Ronald Reuel</middle-name>
            <last-name>Tolkien</last-name>
          </author>
        `),
      );
      const r = await parseFb2File(book);
      expect(r?.authors[0].name).toBe('John Ronald Reuel Tolkien');
      // sortName: last, first (middle not included)
      expect(r?.authors[0].sortName).toBe('Tolkien, John');
    });

    it('falls back to nickname when no name parts', async () => {
      await writeFile(
        book,
        fb2Buffer(`
          <author>
            <nickname>Voltaire</nickname>
          </author>
        `),
      );
      const r = await parseFb2File(book);
      expect(r?.authors[0].name).toBe('Voltaire');
      expect(r?.authors[0].sortName).toBeNull();
    });

    it('parses multiple authors', async () => {
      await writeFile(
        book,
        fb2Buffer(`
          <author><first-name>Author</first-name><last-name>One</last-name></author>
          <author><first-name>Author</first-name><last-name>Two</last-name></author>
        `),
      );
      const r = await parseFb2File(book);
      expect(r?.authors).toHaveLength(2);
    });

    it('returns empty authors array when no author elements', async () => {
      await writeFile(book, fb2Buffer('<book-title>Anon</book-title>'));
      const r = await parseFb2File(book);
      expect(r?.authors).toHaveLength(0);
    });
  });

  describe('genres', () => {
    it('extracts single genre', async () => {
      await writeFile(book, fb2Buffer('<genre>sci-fi</genre>'));
      const r = await parseFb2File(book);
      expect(r?.genres).toContain('sci-fi');
    });

    it('extracts multiple genres', async () => {
      await writeFile(book, fb2Buffer('<genre>sci-fi</genre><genre>adventure</genre>'));
      const r = await parseFb2File(book);
      expect(r?.genres).toEqual(['sci-fi', 'adventure']);
    });
  });

  describe('language', () => {
    it('extracts language code', async () => {
      await writeFile(book, fb2Buffer('<lang>ru</lang>'));
      expect((await parseFb2File(book))?.language).toBe('ru');
    });
  });

  describe('series', () => {
    it('extracts series name and index from sequence element', async () => {
      await writeFile(book, fb2Buffer('<sequence name="The Dark Tower" number="1"/>'));
      const r = await parseFb2File(book);
      expect(r?.seriesName).toBe('The Dark Tower');
      expect(r?.seriesIndex).toBe('1');
    });

    it('parses float series index', async () => {
      await writeFile(book, fb2Buffer('<sequence name="Series" number="5.10"/>'));
      expect((await parseFb2File(book))?.seriesIndex).toBe('5.10');
    });

    it('returns null seriesName when no sequence element', async () => {
      await writeFile(book, fb2Buffer('<book-title>Standalone</book-title>'));
      const r = await parseFb2File(book);
      expect(r?.seriesName).toBeNull();
      expect(r?.seriesIndex).toBeNull();
    });
  });

  describe('publishedYear', () => {
    it('extracts year from publish-info/year', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>', '<year>1869</year>'));
      expect((await parseFb2File(book))?.publishedYear).toBe(1869);
    });

    it('rejects years outside 1000-2200 range', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>', '<year>900</year>'));
      expect((await parseFb2File(book))?.publishedYear).toBeNull();
    });

    it('rejects years above 2200', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>', '<year>2500</year>'));
      expect((await parseFb2File(book))?.publishedYear).toBeNull();
    });

    it('falls back to title-info/date when publish-info/year absent', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title><date>1984</date>'));
      expect((await parseFb2File(book))?.publishedYear).toBe(1984);
    });

    it('parses year from title-info/date value attribute', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title><date value="1984-01-01"/>'));
      expect((await parseFb2File(book))?.publishedYear).toBe(1984);
    });
  });

  describe('description (annotation)', () => {
    it('extracts plain string annotation', async () => {
      await writeFile(book, fb2Buffer('<annotation>Plain description text.</annotation>'));
      expect((await parseFb2File(book))?.description).toBe('Plain description text.');
    });

    it('extracts text from structured annotation with paragraph tags', async () => {
      // Bug regression: previously JSON.stringify was used, producing {"p":"text"}
      await writeFile(book, fb2Buffer('<annotation><p>Description with paragraph.</p></annotation>'));
      const r = await parseFb2File(book);
      expect(r?.description).not.toContain('{');
      expect(r?.description).not.toContain('"p":');
      expect(r?.description).toContain('Description with paragraph.');
    });

    it('returns null description when annotation absent', async () => {
      await writeFile(book, fb2Buffer('<book-title>No Desc</book-title>'));
      expect((await parseFb2File(book))?.description).toBeNull();
    });
  });

  describe('publishedDate', () => {
    it('prefers a full date in title-info over a bare publish-info year', async () => {
      await writeFile(book, fb2Buffer('<date value="2018-03-14">2018-03-14</date>', '<year>2018</year>'));
      const r = await parseFb2File(book);
      expect(r?.publishedDate).toBe('2018-03-14');
      expect(r?.publishedYear).toBe(2018);
    });

    it('keeps the publish-info year when the years disagree', async () => {
      await writeFile(book, fb2Buffer('<date value="2018-03-14">2018-03-14</date>', '<year>1975</year>'));
      const r = await parseFb2File(book);
      expect(r?.publishedDate).toBe('2018-03-14');
      expect(r?.publishedYear).toBe(1975);
    });

    it('returns a null date when only a year is recorded', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>', '<year>1999</year>'));
      const r = await parseFb2File(book);
      expect(r?.publishedDate).toBeNull();
      expect(r?.publishedYear).toBe(1999);
    });

    it('reads a full date from title-info when publish-info is absent', async () => {
      await writeFile(book, fb2Buffer('<date value="2001-02-03">2001-02-03</date>'));
      expect((await parseFb2File(book))?.publishedDate).toBe('2001-02-03');
    });
  });

  describe('publish-info fields', () => {
    it('extracts publisher and isbn', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>', '<publisher>Kensington Books</publisher><isbn>9781729419007</isbn>'));
      const r = await parseFb2File(book);
      expect(r?.publisher).toBe('Kensington Books');
      expect(r?.isbn13).toBe('9781729419007');
    });

    it('returns nulls when publish-info is absent', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>'));
      const r = await parseFb2File(book);
      expect(r?.publisher).toBeNull();
      expect(r?.isbn13).toBeNull();
    });
  });

  describe('tags (keywords)', () => {
    it('splits keywords on commas', async () => {
      await writeFile(book, fb2Buffer('<keywords>favourite, to-reread ,  sci-fi</keywords>'));
      expect((await parseFb2File(book))?.tags).toEqual(['favourite', 'to-reread', 'sci-fi']);
    });

    it('returns an empty list when keywords are absent', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>'));
      expect((await parseFb2File(book))?.tags).toEqual([]);
    });
  });

  describe('custom-info', () => {
    function withCustomInfo(entries: string): Buffer {
      return Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
  <description>
    <title-info><book-title>Book</book-title></title-info>
    ${entries}
  </description>
</FictionBook>`,
        'utf8',
      );
    }

    it('reads namespaced fields written by BookOrbit', async () => {
      await writeFile(
        book,
        withCustomInfo(
          [
            '<custom-info info-type="bookorbit:subtitle">A Subtitle</custom-info>',
            '<custom-info info-type="bookorbit:rating">4.5</custom-info>',
            '<custom-info info-type="bookorbit:pageCount">412</custom-info>',
            '<custom-info info-type="bookorbit:goodreadsId">12345</custom-info>',
            '<custom-info info-type="bookorbit:isbn10">1729419001</custom-info>',
          ].join('\n    '),
        ),
      );
      const r = await parseFb2File(book);
      expect(r?.custom).toEqual({
        subtitle: 'A Subtitle',
        rating: '4.5',
        pageCount: '412',
        goodreadsId: '12345',
        isbn10: '1729419001',
      });
    });

    it('ignores custom-info written by other tools', async () => {
      await writeFile(book, withCustomInfo('<custom-info info-type="calibre-uuid">abc-123</custom-info>'));
      expect((await parseFb2File(book))?.custom).toEqual({});
    });

    it('ignores namespaced keys it does not recognise', async () => {
      await writeFile(book, withCustomInfo('<custom-info info-type="bookorbit:notAField">x</custom-info>'));
      expect((await parseFb2File(book))?.custom).toEqual({});
    });

    it('returns an empty object when there is no custom-info', async () => {
      await writeFile(book, fb2Buffer('<book-title>Book</book-title>'));
      expect((await parseFb2File(book))?.custom).toEqual({});
    });
  });

  describe('encodings', () => {
    it('decodes a windows-1251 document using its declared encoding', async () => {
      const xml = `<?xml version="1.0" encoding="windows-1251"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0">
  <description><title-info>
    <author><first-name>Михаил</first-name><last-name>Булгаков</last-name></author>
    <book-title>Мастер и Маргарита</book-title>
  </title-info></description>
</FictionBook>`;
      await writeFile(book, iconv.encode(xml, 'win1251'));
      const r = await parseFb2File(book);
      expect(r?.title).toBe('Мастер и Маргарита');
      expect(r?.authors[0]?.name).toBe('Михаил Булгаков');
    });

    it('decodes a koi8-r document', async () => {
      const xml = `<?xml version="1.0" encoding="koi8-r"?>
<FictionBook><description><title-info><book-title>Пикник</book-title></title-info></description></FictionBook>`;
      await writeFile(book, iconv.encode(xml, 'koi8-r'));
      expect((await parseFb2File(book))?.title).toBe('Пикник');
    });

    it('still reads utf-8 documents', async () => {
      await writeFile(book, fb2Buffer('<book-title>Über den Bergen</book-title>'));
      expect((await parseFb2File(book))?.title).toBe('Über den Bergen');
    });
  });

  describe('error handling', () => {
    it('returns null when file read throws', async () => {
      expect(await parseFb2File(join(folder, 'missing.fb2'))).toBeNull();
    });

    it('returns null when XML has no FictionBook root', async () => {
      await writeFile(book, Buffer.from('<notfiction/>'));
      expect(await parseFb2File(book)).toBeNull();
    });

    it('returns null when title-info is missing', async () => {
      await writeFile(book, Buffer.from('<FictionBook><description></description></FictionBook>'));
      expect(await parseFb2File(book)).toBeNull();
    });
  });
});

describe('ISBN from the body', () => {
  const titleInfo = '<book-title>Body Book</book-title>';
  const body = (text: string) => `<body><section><p>${text}</p></section></body>`;

  it('uses the one ISBN the body prints when the description has none', async () => {
    await writeFile(book, fb2Buffer(titleInfo, '', body('ISBN 978-0-306-40615-7')));
    const result = await parseFb2File(book);
    expect(result?.isbn13).toBe('9780306406157');
  });

  it('puts a body ISBN-10 into the ISBN-10 field', async () => {
    await writeFile(book, fb2Buffer(titleInfo, '', body('ISBN 0-306-40615-2')));
    const result = await parseFb2File(book);
    expect(result?.isbn13).toBeNull();
    expect(result?.custom.isbn10).toBe('0306406152');
  });

  it('fills nothing when the body prints several ISBNs', async () => {
    await writeFile(book, fb2Buffer(titleInfo, '', body('ISBN 978-0-306-40615-7 ISBN 978-1-63576-626-4')));
    expect((await parseFb2File(book))?.isbn13).toBeNull();
  });

  it('keeps the description ISBN without reading the body', async () => {
    await writeFile(book, fb2Buffer(titleInfo, '<isbn>978-1-63576-626-4</isbn>', body('ISBN 978-0-306-40615-7')));
    expect((await parseFb2File(book))?.isbn13).toBe('978-1-63576-626-4');
  });

  it('never reads embedded binaries', async () => {
    const xml = makeFb2(titleInfo, '', `${body('No identifiers here')}<binary id="x" content-type="text/plain">ISBN 978-0-306-40615-7</binary>`);
    await writeFile(book, xml);
    expect(await readFb2IsbnHits(book)).toEqual([]);
  });

  it('reads only the start and end of a long body', async () => {
    const filler = 'lorem ipsum '.repeat(30_000);
    const middle = makeFb2(titleInfo, '', body(`${filler} ISBN 978-0-306-40615-7 ${filler}`));
    await writeFile(book, middle);
    expect(await readFb2IsbnHits(book)).toEqual([]);
    const end = makeFb2(titleInfo, '', body(`${filler}${filler} ISBN 978-0-306-40615-7`));
    await writeFile(book, end);
    expect(await readFb2IsbnHits(book)).toMatchObject([{ value: '9780306406157' }]);
  });

  it('returns null from readFb2IsbnHits when the file cannot be read', async () => {
    expect(await readFb2IsbnHits(join(folder, 'missing.fb2'))).toBeNull();
  });
});
