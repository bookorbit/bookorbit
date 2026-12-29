import { XMLParser } from 'fast-xml-parser';

import type { BookWritePayload } from '../../interfaces/book-write-payload.interface';
import { buildComicInfoXml } from './comic-info-builder';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  parseTagValue: false,
});

describe('buildComicInfoXml', () => {
  it('maps payload fields to ComicInfo schema and normalizes values', () => {
    const xml = buildComicInfoXml(
      null,
      {
        title: 'Dune',
        description: '<p>Epic &amp; vast</p>',
        publisher: 'Ace',
        seriesName: 'Dune Saga',
        seriesIndex: '5.10',
        publishedYear: 1965,
        pageCount: 412,
        language: 'en',
        authors: [{ name: 'Frank Herbert', sortName: null }],
        genres: ['Sci-Fi'],
        tags: ['Classic'],
        rating: 8,
        isbn13: '9780441172719',
        goodreadsId: '44767458-dune',
        hardcoverEditionId: '8941973',
        ranobedbId: 'ranobe-1',
        subtitle: 'Anniversary Edition',
        isbn10: '0441172717',
      },
      new Set([
        'title',
        'description',
        'publisher',
        'seriesName',
        'seriesIndex',
        'publishedYear',
        'pageCount',
        'language',
        'authors',
        'genres',
        'tags',
        'rating',
        'isbn13',
        'goodreadsId',
        'hardcoverEditionId',
        'ranobedbId',
        'subtitle',
        'isbn10',
      ]),
    );

    const parsed = parser.parse(xml) as {
      ComicInfo: Record<string, string>;
    };

    expect(parsed.ComicInfo.Title).toBe('Dune');
    expect(parsed.ComicInfo.Summary).toBe('Epic & vast');
    expect(parsed.ComicInfo.Number).toBe('5.10');
    expect(parsed.ComicInfo.CommunityRating).toBe('4.0');
    expect(parsed.ComicInfo.Web).toBe('https://www.goodreads.com/book/show/44767458-dune');
    expect(parsed.ComicInfo.Notes).toContain('[bookorbit:subtitle] Anniversary Edition');
    expect(parsed.ComicInfo.Notes).toContain('[bookorbit:isbn10] 0441172717');
    expect(parsed.ComicInfo.Notes).toContain('[bookorbit:hardcoverEditionId] 8941973');
    expect(parsed.ComicInfo.Notes).toContain('[bookorbit:ranobedbId] ranobe-1');
    expect(parsed.ComicInfo['@_xmlns:xsi']).toBeDefined();
    expect(parsed.ComicInfo['@_xmlns:xsd']).toBeDefined();
  });

  it('writes comic-specific ComicInfo fields and prefers comic issue number', () => {
    const xml = buildComicInfoXml(
      null,
      {
        seriesIndex: '1',
        comicIssueNumber: '12A',
        comicVolumeName: '2',
        comicPencillers: ['Penciller A', 'Penciller B'],
        comicInkers: ['Inker A'],
        comicColorists: ['Colorist A'],
        comicLetterers: ['Letterer A'],
        comicCoverArtists: ['Cover Artist A'],
        comicCharacters: ['Character A'],
        comicTeams: ['Team A'],
        comicLocations: ['Location A'],
        comicStoryArcs: ['Arc A'],
      },
      new Set([
        'seriesIndex',
        'comicIssueNumber',
        'comicVolumeName',
        'comicPencillers',
        'comicInkers',
        'comicColorists',
        'comicLetterers',
        'comicCoverArtists',
        'comicCharacters',
        'comicTeams',
        'comicLocations',
        'comicStoryArcs',
      ]),
    );

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

    expect(parsed.ComicInfo.Number).toBe('12A');
    expect(parsed.ComicInfo.Volume).toBe('2');
    expect(parsed.ComicInfo.Penciller).toBe('Penciller A, Penciller B');
    expect(parsed.ComicInfo.Inker).toBe('Inker A');
    expect(parsed.ComicInfo.Colorist).toBe('Colorist A');
    expect(parsed.ComicInfo.Letterer).toBe('Letterer A');
    expect(parsed.ComicInfo.CoverArtist).toBe('Cover Artist A');
    expect(parsed.ComicInfo.Characters).toBe('Character A');
    expect(parsed.ComicInfo.Teams).toBe('Team A');
    expect(parsed.ComicInfo.Locations).toBe('Location A');
    expect(parsed.ComicInfo.StoryArc).toBe('Arc A');
  });

  describe('Series', () => {
    it.each([
      { volume: '2016', comicVolumeName: '2016' },
      { volume: '2', comicVolumeName: 'Batman' },
      { volume: undefined, comicVolumeName: 'Batman' },
    ])('keeps the file series when BookOrbit adds only a run year, with Volume $volume', ({ volume, comicVolumeName }) => {
      const existing = `<ComicInfo><Series>BATMAN</Series>${volume ? `<Volume>${volume}</Volume>` : ''}</ComicInfo>`;
      const xml = buildComicInfoXml(existing, { seriesName: 'Batman (2016)', comicVolumeName }, new Set(['seriesName', 'comicVolumeName']));
      const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

      expect(parsed.ComicInfo.Series).toBe('BATMAN');
      expect(parsed.ComicInfo.Volume).toBe(volume);
    });

    it('keeps the file series when it differs from the run-year name only by punctuation', () => {
      const existing = '<ComicInfo><Series>Star Ranger: Origins</Series><Volume>2019</Volume></ComicInfo>';
      const xml = buildComicInfoXml(existing, { seriesName: 'Star Ranger Origins (2019)' }, new Set(['seriesName']));
      const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

      expect(parsed.ComicInfo.Series).toBe('Star Ranger: Origins');
    });

    it.each([
      { existing: null, seriesName: 'Batman (2016)' },
      { existing: 'Batman (2016)', seriesName: 'Batman (2016)' },
      { existing: 'Batman (2011)', seriesName: 'Batman (2016)' },
      { existing: 'Batman', seriesName: 'Batman and Robin (2009)' },
      { existing: 'Batman', seriesName: null },
    ])('writes the requested series $seriesName over $existing', ({ existing, seriesName }) => {
      const existingXml = existing === null ? null : `<ComicInfo><Series>${existing}</Series><Volume>2016</Volume></ComicInfo>`;
      const xml = buildComicInfoXml(existingXml, { seriesName }, new Set(['seriesName']));
      const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

      expect(parsed.ComicInfo.Series).toBe(seriesName ?? undefined);
    });
  });

  describe('Volume', () => {
    function volumeOf(comicVolumeName: string, existing: string | null = null): string | undefined {
      const xml = buildComicInfoXml(existing, { comicVolumeName }, new Set(['comicVolumeName']));
      const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };
      return parsed.ComicInfo.Volume;
    }

    it('omits Volume when the ComicVine volume name is not an integer', () => {
      expect(volumeOf('Bone')).toBeUndefined();
      expect(volumeOf('Star Wars: Doctor Aphra')).toBeUndefined();
      expect(volumeOf('1.5')).toBeUndefined();
      expect(volumeOf('2019-2020')).toBeUndefined();
    });

    it('writes Volume when the volume name is an integer', () => {
      expect(volumeOf('2019')).toBe('2019');
      expect(volumeOf('  3  ')).toBe('3');
    });

    it('drops a non-integer Volume left behind by an earlier write', () => {
      const existing = `<?xml version="1.0"?><ComicInfo><Series>Bone</Series><Volume>Bone</Volume></ComicInfo>`;

      expect(volumeOf('Bone', existing)).toBeUndefined();
    });

    it('keeps the integer the file has when the volume name cannot replace it', () => {
      const existing = `<?xml version="1.0"?><ComicInfo><Series>Bone</Series><Volume>1991</Volume></ComicInfo>`;

      expect(volumeOf('Bone', existing)).toBe('1991');
      expect(volumeOf('3', existing)).toBe('3');
      expect(volumeOf('', existing)).toBeUndefined();
    });
  });

  describe('publication date', () => {
    function dateOf(existing: string, payload: Pick<BookWritePayload, 'publishedYear' | 'publishedDate' | 'publishedDatePrecision'>) {
      const xml = buildComicInfoXml(`<ComicInfo>${existing}</ComicInfo>`, payload, new Set(['publishedDate', 'publishedYear']));
      const { Year, Month, Day } = (parser.parse(xml) as { ComicInfo: Record<string, string> }).ComicInfo;
      return [Year, Month, Day];
    }

    it('keeps a month without a day while the year stands', () => {
      expect(dateOf('<Year>1991</Year><Month>7</Month>', { publishedYear: 1991 })).toEqual(['1991', '7', undefined]);
    });

    it('writes a month without a day for an issue known to the month, and removes the day of another date', () => {
      const july = { publishedDate: '1928-07-01', publishedYear: 1928 };
      const undated = '<Series>Edge</Series>';

      expect(dateOf(undated, { ...july, publishedDatePrecision: 'month' })).toEqual(['1928', '7', undefined]);
      expect(dateOf('<Year>1928</Year><Month>7</Month><Day>15</Day>', { ...july, publishedDatePrecision: 'month' })).toEqual([
        '1928',
        '7',
        undefined,
      ]);
      expect(dateOf(undated, { ...july, publishedDatePrecision: 'day' })).toEqual(['1928', '7', '1']);
      expect(dateOf(undated, { ...july, publishedDatePrecision: null })).toEqual(['1928', '7', '1']);
    });

    it('drops the month and day when the year changes or a full date was cut to its year', () => {
      expect(dateOf('<Year>1991</Year><Month>7</Month>', { publishedYear: 1992 })).toEqual(['1992', undefined, undefined]);
      expect(dateOf('<Year>1991</Year><Month>7</Month><Day>2</Day>', { publishedYear: 1991 })).toEqual(['1991', undefined, undefined]);
      expect(dateOf('<Year>1991</Year><Month>7</Month>', {})).toEqual([undefined, undefined, undefined]);
    });
  });

  describe('Web', () => {
    const METRON = 'https://metron.cloud/issue/bone-1991-39/';
    const COMIC_VINE = 'https://comicvine.gamespot.com/bone-39/4000-140529/';

    function webOf(existing: string, payload: Parameters<typeof buildComicInfoXml>[1]): string | undefined {
      const xml = buildComicInfoXml(`<ComicInfo><Web>${existing}</Web></ComicInfo>`, payload, new Set(['goodreadsId', 'comicvineId']));
      return (parser.parse(xml) as { ComicInfo: Record<string, string> }).ComicInfo.Web;
    }

    it('keeps a link BookOrbit does not manage, with or without a provider id', () => {
      expect(webOf(METRON, {})).toBe(METRON);
      expect(webOf(METRON, { comicvineId: '140529' })).toBe(`https://comicvine.gamespot.com/-/4000-140529/ ${METRON}`);
    });

    it('keeps the link the file has for a provider record that has not changed', () => {
      expect(webOf(`${COMIC_VINE} ${METRON}`, { comicvineId: '140529' })).toBe(`${COMIC_VINE} ${METRON}`);
    });

    it('drops only the link to a record the book no longer points at', () => {
      expect(webOf(`${COMIC_VINE} ${METRON}`, { comicvineId: null })).toBe(METRON);
      expect(webOf(`${COMIC_VINE} ${METRON}`, { comicvineId: '7' })).toBe(`https://comicvine.gamespot.com/-/4000-7/ ${METRON}`);
      expect(webOf(COMIC_VINE, { comicvineId: null })).toBeUndefined();
    });
  });

  it('keeps the rest of a document full of character references', () => {
    const review = '&quot;caf&#233;&quot; '.repeat(5_000).trim();

    const xml = buildComicInfoXml(`<ComicInfo><Editor>Editor</Editor><Review>${review}</Review></ComicInfo>`, { title: 'New' }, new Set(['title']));

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };
    expect(parsed.ComicInfo.Editor).toBe('Editor');
    expect(parsed.ComicInfo.Review).toHaveLength('"caf\u00e9" '.length * 5_000 - 1);
  });

  it('returns elements it does not manage exactly as they were', () => {
    const existing =
      '<ComicInfo><AlternateNumber>001</AlternateNumber><StoryArcNumber>1.10</StoryArcNumber><Review>a caf&#233; &amp; a bar</Review></ComicInfo>';

    const xml = buildComicInfoXml(existing, { title: 'New' }, new Set(['title']));

    expect(xml).toContain('<AlternateNumber>001</AlternateNumber>');
    expect(xml).toContain('<StoryArcNumber>1.10</StoryArcNumber>');
    expect(xml).toContain('<Review>a caf\u00e9 &amp; a bar</Review>');
  });

  it('emits elements in ComicInfo schema sequence order', () => {
    const existing = `<?xml version="1.0"?><ComicInfo><Summary>Old</Summary><Volume>9</Volume><Title>Old</Title><CustomThing>keep</CustomThing></ComicInfo>`;

    const xml = buildComicInfoXml(
      existing,
      {
        title: 'The Promise',
        seriesName: 'Bone',
        seriesIndex: '39',
        comicVolumeName: '3',
        description: 'The Bones make their way home',
        subtitle: 'Anniversary Edition',
        publisher: 'Cartoon Books',
        publishedDate: '2000-06-15',
        authors: [{ name: 'Jeff Smith', sortName: null }],
        genres: ['Fantasy'],
        tags: ['Classic'],
        goodreadsId: '111',
        pageCount: 24,
        language: 'en',
        rating: 8,
        isbn13: '9781888963144',
      },
      new Set([
        'title',
        'seriesName',
        'seriesIndex',
        'comicVolumeName',
        'description',
        'subtitle',
        'publisher',
        'publishedDate',
        'authors',
        'genres',
        'tags',
        'goodreadsId',
        'pageCount',
        'language',
        'rating',
        'isbn13',
      ]),
    );

    const elements = [...xml.matchAll(/^\s*<(\w+)>/gm)].map((match) => match[1]);

    expect(elements).toEqual([
      'Title',
      'Series',
      'Number',
      'Volume',
      'Summary',
      'Notes',
      'Year',
      'Month',
      'Day',
      'Writer',
      'Publisher',
      'Genre',
      'Tags',
      'Web',
      'PageCount',
      'LanguageISO',
      'CommunityRating',
      'GTIN',
      'CustomThing',
    ]);
  });

  it.each([
    [1, '1.0'],
    [4, '4.0'],
    [5, '5.0'],
  ])('writes a rating of %i stars as it is, since CommunityRating also goes to five', (rating, written) => {
    expect(buildComicInfoXml(null, { rating }, new Set(['rating']))).toContain(`<CommunityRating>${written}</CommunityRating>`);
  });

  it.each([
    [6, '3.0'],
    [7, '3.5'],
    [10, '5.0'],
  ])('halves a rating of %i, which an import can only have brought from a ten-point scale', (rating, written) => {
    expect(buildComicInfoXml(null, { rating }, new Set(['rating']))).toContain(`<CommunityRating>${written}</CommunityRating>`);
  });

  it('omits Month and Day when the published date carries no month or day', () => {
    const xml = buildComicInfoXml(null, { publishedDate: '1991' }, new Set(['publishedDate']));

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

    expect(parsed.ComicInfo.Year).toBe('1991');
    expect(parsed.ComicInfo.Month).toBeUndefined();
    expect(parsed.ComicInfo.Day).toBeUndefined();
  });

  it('clears selected comic-specific fields when payload values are empty', () => {
    const existing = `<?xml version="1.0"?><ComicInfo><Number>12</Number><Penciller>A</Penciller><Colorist>B</Colorist></ComicInfo>`;

    const xml = buildComicInfoXml(
      existing,
      { comicIssueNumber: '   ', comicPencillers: [], comicColorists: [] },
      new Set(['comicIssueNumber', 'comicPencillers', 'comicColorists']),
    );

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

    expect(parsed.ComicInfo.Number).toBeUndefined();
    expect(parsed.ComicInfo.Penciller).toBeUndefined();
    expect(parsed.ComicInfo.Colorist).toBeUndefined();
  });

  it('keeps existing non-bookorbit note lines while replacing managed lines', () => {
    const existing = `<?xml version="1.0"?><ComicInfo><Notes>Manual note\n[bookorbit:subtitle] old\n[bookorbit:goodreadsId] 1</Notes></ComicInfo>`;

    const xml = buildComicInfoXml(
      existing,
      {
        subtitle: 'new subtitle',
        goodreadsId: '2',
      },
      new Set(['subtitle', 'goodreadsId']),
    );

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };
    const notes = parsed.ComicInfo.Notes;

    expect(notes).toContain('Manual note');
    expect(notes).toContain('[bookorbit:subtitle] new subtitle');
    expect(notes).toContain('[bookorbit:goodreadsId] 2');
    expect(notes).not.toContain('[bookorbit:subtitle] old');
  });

  it('writes comicvineId into Web using the canonical 4000-<id> issue URL', () => {
    const xml = buildComicInfoXml(null, { comicvineId: '140529' }, new Set(['comicvineId']));

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

    expect(parsed.ComicInfo.Web).toBe('https://comicvine.gamespot.com/-/4000-140529/');
  });

  it('keeps comicvineId in Notes when another provider id owns the single Web slot', () => {
    const xml = buildComicInfoXml(null, { goodreadsId: '111', comicvineId: '140529' }, new Set(['goodreadsId', 'comicvineId']));

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

    expect(parsed.ComicInfo.Web).toBe('https://www.goodreads.com/book/show/111');
    expect(parsed.ComicInfo.Notes).toContain('[bookorbit:comicvineId] 140529');
  });

  it('does not overwrite provider-derived Web/Notes when provider fields are excluded from field mask', () => {
    const existing = `<?xml version="1.0"?><ComicInfo><Web>https://www.goodreads.com/book/show/111</Web><Notes>[bookorbit:goodreadsId] 111</Notes></ComicInfo>`;

    const xml = buildComicInfoXml(
      existing,
      {
        title: 'Only Title Change',
        goodreadsId: '222',
      },
      new Set(['title']),
    );

    const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };

    expect(parsed.ComicInfo.Web).toBe('https://www.goodreads.com/book/show/111');
    expect(parsed.ComicInfo.Notes).toContain('[bookorbit:goodreadsId] 111');
    expect(parsed.ComicInfo.Notes).not.toContain('[bookorbit:goodreadsId] 222');
  });

  describe('stripHtml (via description field)', () => {
    function summaryOf(description: string): string {
      const xml = buildComicInfoXml(null, { description }, new Set(['description']));
      const parsed = parser.parse(xml) as { ComicInfo: Record<string, string> };
      return parsed.ComicInfo.Summary ?? '';
    }

    it('strips plain HTML tags', () => {
      expect(summaryOf('<p>Hello <b>world</b></p>')).toBe('Hello world');
    });

    it('decodes &amp; entity in plain text', () => {
      expect(summaryOf('Rock &amp; Roll')).toBe('Rock & Roll');
    });

    it('decodes entity-encoded tags before stripping - prevents double-escaping bypass', () => {
      // Old (buggy) order: strip tags first, then decode -> &lt;b&gt;text&lt;/b&gt; survives
      // New (correct) order: decode first -> <b>text</b>, then strip -> text
      expect(summaryOf('&lt;b&gt;bold text&lt;/b&gt;')).toBe('bold text');
    });

    it('removes entity-encoded script tags to prevent bypass', () => {
      const result = summaryOf('&lt;script src="evil.js"&gt;alert(1)&lt;/script&gt; safe');
      expect(result).not.toContain('<script');
      expect(result).not.toContain('</script');
      expect(result).toContain('safe');
    });

    it('handles mixed HTML and entities correctly', () => {
      expect(summaryOf('<p>Epic &amp; vast</p>')).toBe('Epic & vast');
    });

    it('handles &quot; and &#39; entities', () => {
      expect(summaryOf('She said &quot;hello&quot; and it&#39;s fine')).toBe(`She said "hello" and it's fine`);
    });

    it('collapses extra whitespace from removed tags', () => {
      expect(summaryOf('<p>  lots   of   space  </p>')).toBe('lots of space');
    });
  });
});
