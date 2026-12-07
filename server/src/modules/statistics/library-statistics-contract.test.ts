import {
  DEFAULT_LIBRARY_CHART_ORDER,
  LIBRARY_STATS_CHART_CARDS,
  LIBRARY_STATS_ROUTES,
  METADATA_HEALTH_FIELDS,
  READ_SO_FAR_GROUPS,
  READ_STATUSES,
  STATISTICS_LENS_KINDS,
  STATISTICS_LENS_MAX_LENGTH,
  formatStatisticsLens,
  metadataHealthGradeOf,
  parseStatisticsLens,
  readSoFarGroupOf,
  statisticsLanguageKey,
  type StatisticsLens,
} from '@bookorbit/types';

/**
 * The Library Stats contract in `packages/types`, which has no test runner of its own: the lens text
 * format, language folding, reading groups, grades and the chart-to-route map.
 */
const cases: [StatisticsLens, string][] = [
  ...METADATA_HEALTH_FIELDS.map((field): [StatisticsLens, string] => [{ kind: 'missing', field }, `missing:${field}`]),
  [{ kind: 'score', low: 90, high: 100 }, 'score:90-100'],
  [{ kind: 'score', low: 0, high: 49 }, 'score:0-49'],
  [{ kind: 'score', low: 50, high: 50 }, 'score:50-50'],
  [{ kind: 'fetched', age: 'never' }, 'fetched:never'],
  [{ kind: 'fetched', age: 'recent' }, 'fetched:recent'],
  [{ kind: 'fetched', age: 'stale' }, 'fetched:stale'],
  [{ kind: 'files', state: 'missing' }, 'files:missing'],
  [{ kind: 'format', format: 'epub' }, 'format:epub'],
  [{ kind: 'format', format: 'm4b' }, 'format:m4b'],
  [{ kind: 'language', key: 'en' }, 'language:en'],
  [{ kind: 'language', key: 'haw' }, 'language:haw'],
  [{ kind: 'language', key: 'raw:klingon' }, 'language:raw%3Aklingon'],
  [{ kind: 'language', key: 'raw:english, french' }, 'language:raw%3Aenglish%2C%20french'],
  [{ kind: 'language', key: null }, 'language:none'],
  [{ kind: 'decade', decade: 1990 }, 'decade:1990'],
  [{ kind: 'year', year: 2024 }, 'year:2024'],
  [{ kind: 'year', year: null }, 'year:unknown'],
  [{ kind: 'pages', range: { low: 200, high: 250 } }, 'pages:200-250'],
  [{ kind: 'pages', range: { low: 0, high: 50 } }, 'pages:0-50'],
  [{ kind: 'pages', range: { low: 1000, high: null } }, 'pages:1000-'],
  [{ kind: 'pages', range: null }, 'pages:unknown'],
  [{ kind: 'hours', range: { low: 3, high: 6 } }, 'hours:3-6'],
  [{ kind: 'hours', range: { low: 30, high: null } }, 'hours:30-'],
  [{ kind: 'publisher', name: 'Tor Books' }, 'publisher:Tor%20Books'],
  [{ kind: 'publisher', name: 'Éditions Gallimard' }, 'publisher:%C3%89ditions%20Gallimard'],
  [{ kind: 'publisher', name: 'Simon & Schuster: 100% Pure' }, 'publisher:Simon%20%26%20Schuster%3A%20100%25%20Pure'],
  [{ kind: 'publisher', name: 'none' }, 'publisher:%6Eone'],
  [{ kind: 'publisher', name: 'None' }, 'publisher:None'],
  [{ kind: 'publisher', name: null }, 'publisher:none'],
  [{ kind: 'narrator', narratorId: 42 }, 'narrator:42'],
  [{ kind: 'narrator', narratorId: null }, 'narrator:none'],
  [{ kind: 'genre', genreId: null }, 'genre:none'],
  ...READ_SO_FAR_GROUPS.map((group): [StatisticsLens, string] => [{ kind: 'read', group }, `read:${group}`]),
  [{ kind: 'added', month: '2025-03' }, 'added:2025-03'],
  [{ kind: 'added', month: '1999-12' }, 'added:1999-12'],
  [{ kind: 'added', year: 2025 }, 'added:2025'],
  [{ kind: 'added', year: 1000 }, 'added:1000'],
];

describe('statistics lenses', () => {
  it.each(cases)('formats %j as %s and reads it back', (lens, text) => {
    expect(formatStatisticsLens(lens)).toBe(text);
    expect(parseStatisticsLens(text)).toEqual(lens);
  });

  it('covers every kind', () => {
    expect(new Set(cases.map(([lens]) => lens.kind))).toEqual(new Set(STATISTICS_LENS_KINDS));
  });

  it('round-trips a publisher name at the stored length limit', () => {
    const name = '漢'.repeat(500);
    const text = formatStatisticsLens({ kind: 'publisher', name });
    expect(text.length).toBeLessThanOrEqual(STATISTICS_LENS_MAX_LENGTH);
    expect(parseStatisticsLens(text)).toEqual({ kind: 'publisher', name });
  });

  it.each([
    ['not a string', 42],
    ['null', null],
    ['empty', ''],
    ['no colon', 'missing'],
    ['no kind', ':cover'],
    ['no value', 'missing:'],
    ['unknown kind', 'rating:5'],
    ['kind in another case', 'Missing:cover'],
    ['unknown field', 'missing:rating'],
    ['field in another case', 'missing:Cover'],
    ['score above 100', 'score:90-101'],
    ['score low above high', 'score:60-50'],
    ['score with no high', 'score:90-'],
    ['score with a leading zero', 'score:09-10'],
    ['score with a sign', 'score:+9-10'],
    ['score with spaces', 'score: 9-10'],
    ['score with a fraction', 'score:9.5-10'],
    ['three-part score', 'score:1-2-3'],
    ['unknown fetch age', 'fetched:old'],
    ['files other than missing', 'files:present'],
    ['upper-case format', 'format:EPUB'],
    ['format with a dot', 'format:.epub'],
    ['over-long format', 'format:' + 'a'.repeat(21)],
    ['upper-case language code', 'language:EN'],
    ['four-letter language code', 'language:engl'],
    ['raw language key in upper case', 'language:raw%3AKlingon'],
    ['raw language key with padding', 'language:raw%3A%20klingon'],
    ['empty raw language key', 'language:raw%3A'],
    ['unencoded raw language key', 'language:raw:und'],
    ['malformed percent-encoding', 'language:raw%3'],
    ['decade not ending in 0', 'decade:1995'],
    ['decade before 1000', 'decade:990'],
    ['year after 2200', 'year:2201'],
    ['year with a leading zero', 'year:02024'],
    ['year spelled none', 'year:none'],
    ['pages with high equal to low', 'pages:50-50'],
    ['pages with high below low', 'pages:50-10'],
    ['pages with no low', 'pages:-50'],
    ['pages spelled none', 'pages:none'],
    ['hours unknown', 'hours:unknown'],
    ['hours with high equal to low', 'hours:3-3'],
    ['empty publisher', 'publisher:%20'],
    ['publisher with padding', 'publisher:%20Tor'],
    ['publisher not canonically encoded', 'publisher:Tor Books'],
    ['publisher with an encoded letter', 'publisher:T%6Fr'],
    ['publisher with malformed encoding', 'publisher:%E0%A4%A'],
    ['publisher over the stored length', 'publisher:' + 'a'.repeat(501)],
    ['narrator zero', 'narrator:0'],
    ['narrator not a number', 'narrator:abc'],
    ['narrator past int4', 'narrator:2147483648'],
    ['genre id', 'genre:12'],
    ['read status rather than group', 'read:on_hold'],
    ['read group in another spelling', 'read:not_started'],
    ['month 13', 'added:2025-13'],
    ['month without a leading zero', 'added:2025-3'],
    ['month with a day', 'added:2025-03-01'],
    ['month before 1000', 'added:0999-01'],
    ['month after 2200', 'added:2201-01'],
    ['year before 1000', 'added:999'],
    ['year after 2200', 'added:2201'],
    ['year with a leading zero', 'added:02025'],
    ['year and month without a dash', 'added:202503'],
    ['year with a trailing dash', 'added:2025-'],
    ['over-long text', 'publisher:' + 'a'.repeat(STATISTICS_LENS_MAX_LENGTH)],
  ])('rejects %s', (_label, text) => {
    expect(parseStatisticsLens(text)).toBeNull();
  });
});

describe('statisticsLanguageKey', () => {
  it.each([
    ['en', 'en'],
    ['EN', 'en'],
    ['en-US', 'en'],
    ['en_GB', 'en'],
    ['eng', 'en'],
    ['ENGLISH', 'en'],
    ['  English  ', 'en'],
    ['Español', 'es'],
    ['ger', 'de'],
    ['English, French', 'raw:english, french'],
    ['Klingon', 'raw:klingon'],
    ['Undetermined', 'raw:undetermined'],
    ['undo', 'raw:undo'],
  ])('folds %s to %s', (value, key) => {
    expect(statisticsLanguageKey(value)).toBe(key);
  });

  it('treats blank values as no language', () => {
    expect(statisticsLanguageKey(null)).toBeNull();
    expect(statisticsLanguageKey(undefined)).toBeNull();
    expect(statisticsLanguageKey('   ')).toBeNull();
  });

  it.each(['und', 'UND', ' Und ', 'und-Latn', 'UND_US'])('treats the undetermined code %j as no language', (value) => {
    expect(statisticsLanguageKey(value)).toBeNull();
  });

  it('produces keys the language lens accepts', () => {
    for (const value of ['en', 'English', 'English, French', 'Klingon', 'pt-BR']) {
      const key = statisticsLanguageKey(value);
      expect(parseStatisticsLens(formatStatisticsLens({ kind: 'language', key }))).toEqual({ kind: 'language', key });
    }
  });
});

describe('groups and grades', () => {
  it('puts every reading status in exactly one group', () => {
    expect(READ_STATUSES.map((status) => readSoFarGroupOf(status))).toEqual([
      'not-started',
      'not-started',
      'reading',
      'paused',
      'reading',
      'finished',
      'finished',
      'paused',
    ]);
    expect(readSoFarGroupOf(null)).toBe('not-started');
  });

  it('grades scores at the edges', () => {
    expect([100, 90, 89, 80, 79, 60, 59, 40, 39, 0].map(metadataHealthGradeOf)).toEqual([
      'excellent',
      'excellent',
      'great',
      'great',
      'good',
      'good',
      'fair',
      'fair',
      'poor',
      'poor',
    ]);
    expect(metadataHealthGradeOf(null)).toBeNull();
  });
});

describe('chart cards', () => {
  it('maps every library chart to a route, in order, once', () => {
    const cards = DEFAULT_LIBRARY_CHART_ORDER.map((id) => LIBRARY_STATS_CHART_CARDS[id as keyof typeof LIBRARY_STATS_CHART_CARDS]);
    expect(cards).toHaveLength(14);
    expect(new Set(cards)).toEqual(new Set(Object.keys(LIBRARY_STATS_ROUTES)));
  });
});
