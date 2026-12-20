import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issuePatternMetadata, RegexMetadataService } from './regex-metadata.service';
import { prepareRegexMetadataPath } from './regex-metadata-path';
import { mergeRegexMetadata } from './merge-regex-metadata';
import { FOLDER_SERIES_REGEX_METADATA, MAGAZINES_REGEX_METADATA } from '@bookorbit/types';
import type { ParsedBookData } from '../extractors/format-extractor.interface';

describe('RegexMetadataService', () => {
  let service: RegexMetadataService;
  beforeEach(async () => {
    const module = await Test.createTestingModule({ providers: [RegexMetadataService] }).compile();
    service = module.get(RegexMetadataService);
  });
  afterEach(async () => service.onModuleDestroy());

  describe('readIncomingVolume', () => {
    const batman = { seriesName: 'Batman', seriesIndex: '17' };

    it.each([
      ['Batman v02 #017 (2012).cbz', 'issue', '2'],
      ['Batman v02 017.cbr', 'issue', '2'],
      ['Batman Vol. 3 Ch. 17.cb7', 'chapter', '3'],
    ])('reads %s as %s in volume %s', async (fileName, seriesUnit, seriesVolumeIndex) => {
      await expect(service.readIncomingVolume(FOLDER_SERIES_REGEX_METADATA, { ...batman, fileName })).resolves.toEqual({
        seriesUnit,
        seriesVolumeIndex,
      });
    });

    it.each([
      ['a collected volume', { ...batman, fileName: 'Batman v17.cbz' }],
      ['a name with no volume', { ...batman, fileName: 'Batman #017.cbz' }],
      ['another number than the one being filed', { ...batman, seriesIndex: '18', fileName: 'Batman v02 017.cbz' }],
      ['a file that is not a comic', { ...batman, fileName: 'Batman v02 017.epub' }],
      ['a file with no series', { seriesIndex: '17', fileName: 'Batman v02 017.cbz' }],
      ['a file with no number', { seriesName: 'Batman', fileName: 'Batman v02 017.cbz' }],
    ])('reads nothing from %s', async (_case, file) => {
      await expect(service.readIncomingVolume(FOLDER_SERIES_REGEX_METADATA, file)).resolves.toBeNull();
    });

    it('reads nothing for a library with no rules', async () => {
      await expect(service.readIncomingVolume(null, { ...batman, fileName: 'Batman v02 017.cbz' })).resolves.toBeNull();
    });

    it('keeps a slash or drive colon in the series name out of the path it reads', async () => {
      const file = { seriesName: 'X:Men / Avengers', seriesIndex: '17', fileName: 'X-Men v02 017.cbz' };
      await expect(service.readIncomingVolume(FOLDER_SERIES_REGEX_METADATA, file)).resolves.toMatchObject({ seriesVolumeIndex: '2' });
    });

    it('files without a volume when the rules cannot run', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await expect(
        service.readIncomingVolume({ rules: [{ pattern: '[', flags: '' }] }, { ...batman, fileName: 'Batman v02 017.cbz' }),
      ).resolves.toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('[regex_metadata.incoming_volume] [fail]'));
      warn.mockRestore();
    });

    it('is read back by the scan from the path a volume pattern gives', async () => {
      const { metadata } = await service.evaluate(
        FOLDER_SERIES_REGEX_METADATA,
        'SuperHero/2023 - Volume 01/SuperHero (2023) - Volume 01 - Issue 03.cbr',
      );
      expect(metadata).toMatchObject({ seriesName: 'SuperHero', seriesIndex: '3', seriesUnit: 'issue', seriesVolumeIndex: '1' });
    });
  });

  describe('the magazines preset', () => {
    const path = 'Amazing Stories/1928/Amazing Stories 1928-07.pdf';

    it('reads the issue from the whole path', async () => {
      const result = await service.evaluate(MAGAZINES_REGEX_METADATA, path);

      expect(result).toMatchObject({
        inputPath: 'Amazing Stories/1928/Amazing Stories 1928-07',
        matched: true,
        ruleIndex: 0,
        groups: { issue: 'Amazing Stories/1928/Amazing Stories 1928-07' },
        metadata: {
          title: 'Amazing Stories 1928-07',
          seriesName: 'Amazing Stories',
          issue: { date: { date: '1928-07-01', precision: 'month', endDate: null }, twoWay: { shape: 'YYYY-NN' } },
        },
        diagnostics: [],
      });
      expect(result.metadata).not.toHaveProperty('issuePath');
    });

    it('reads a scan and a preview the same, though only the preview runs in a guarded worker', async () => {
      const run = vi.spyOn(service as never, 'run');

      const scanned = await service.evaluate(MAGAZINES_REGEX_METADATA, path);
      expect(run).not.toHaveBeenCalled();
      await expect(service.preview(MAGAZINES_REGEX_METADATA, path)).resolves.toEqual(scanned);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('matches nothing in a path that names no magazine, so the file keeps its own metadata', async () => {
      await expect(service.evaluate(MAGAZINES_REGEX_METADATA, 'July 1993.pdf')).resolves.toMatchObject({
        matched: false,
        ruleIndex: null,
        groups: {},
        metadata: {},
        diagnostics: [],
      });
    });

    it('reads nothing once the server stops', async () => {
      await service.onModuleDestroy();

      await expect(service.evaluate(MAGAZINES_REGEX_METADATA, path)).resolves.toMatchObject({
        matched: false,
        diagnostics: [expect.objectContaining({ code: 'worker_failed' })],
      });
    });

    it('gives an incoming comic no volume', async () => {
      const file = { seriesName: 'Edge', seriesIndex: '14', fileName: 'Edge v02 14.cbz' };

      await expect(service.readIncomingVolume(MAGAZINES_REGEX_METADATA, file)).resolves.toBeNull();
    });
  });

  describe('readIncomingIssue', () => {
    const read = (fileName: string, seriesName?: string | null) => service.readIncomingIssue(MAGAZINES_REGEX_METADATA, { fileName, seriesName });

    it('reads magazine, date and number from the name of a file', async () => {
      await expect(read('Edge 1993-07 No. 4.pdf')).resolves.toMatchObject({
        title: 'Edge 1993-07 No. 4',
        seriesName: 'Edge',
        issue: { date: { date: '1993-07-01', precision: 'month' }, number: '4' },
      });
    });

    it('reads it as an issue of the magazine given, spelled as it was given', async () => {
      await expect(read('scan 1993-07.pdf', ' Edge: UK / Europe ')).resolves.toMatchObject({
        seriesName: 'Edge: UK / Europe',
        issue: { date: { date: '1993-07-01', precision: 'month' } },
      });
    });

    it.each([undefined, null, '', '  '])('reads nothing when neither the name nor the caller (%j) says which magazine', async (seriesName) => {
      await expect(read('scan 12.pdf', seriesName)).resolves.toBeNull();
    });

    it.each([null, undefined, FOLDER_SERIES_REGEX_METADATA])('reads nothing for a library with the rules %j', async (config) => {
      const evaluate = vi.spyOn(service, 'evaluate');
      await expect(service.readIncomingIssue(config, { fileName: 'Edge 1993-07.pdf', seriesName: 'Edge' })).resolves.toBeNull();
      expect(evaluate).not.toHaveBeenCalled();
    });

    it('gives a naming pattern the magazine in place of any series of the file, and the year only when it is known', async () => {
      const issue = (await read('Edge Vol. 2 No. 4 (July 1993).pdf'))!;
      expect(issuePatternMetadata(issue)).toEqual({
        title: issue.title,
        seriesName: 'Edge',
        seriesIndex: '4',
        seriesUnit: 'issue',
        seriesVolumeIndex: '2',
        seriesMemberships: null,
        publishedYear: 1993,
      });

      const undated = issuePatternMetadata((await read('Edge No. 4.pdf', 'Edge'))!);
      expect(undated).toMatchObject({ seriesIndex: '4' });
      expect(undated).not.toHaveProperty('publishedYear');
    });
  });

  describe('the issue group of a rule', () => {
    const evaluate = async (pattern: string, path: string) => (await service.evaluate({ rules: [{ pattern, flags: '' }] }, path)).metadata;

    it('reads what it captured as an issue of the series the rule names', async () => {
      await expect(evaluate('^Magazines/(?<series>[^/]+)/(?<issue>.+)$', 'Magazines/Edge/July 1993.pdf')).resolves.toMatchObject({
        seriesName: 'Edge',
        issue: { seriesName: 'Edge', date: { date: '1993-07-01', precision: 'month' } },
      });
    });

    it('lets the date, number and title the rule captured win over what the text says', async () => {
      const pattern = '^(?<issue>[^/]+/(?<seriesIndex>[0-9]+) (?<publishedDate>[0-9-]{10}) (?<title>.+))$';
      const metadata = await evaluate(pattern, 'Edge/112 1993-07-08 The Doom Issue.pdf');

      expect(metadata).toMatchObject({
        title: 'The Doom Issue',
        seriesName: 'Edge',
        issue: { number: '112', numberEnd: null, date: { date: '1993-07-08', precision: 'day', endDate: null }, twoWay: null },
      });
      expect(metadata).not.toHaveProperty('seriesIndex');
      expect(metadata).not.toHaveProperty('publishedDate');
    });

    it('is ignored where it captured nothing', async () => {
      const metadata = await evaluate('^(?<series>[^/]+)/(?<title>[^#]+)(?:#(?<issue>.+))?$', 'Dune/Messiah.epub');

      expect(metadata).toEqual({ seriesName: 'Dune', title: 'Messiah' });
    });
  });

  describe('readIssue and readIssueName', () => {
    it('read null from a library whose rules find no issue, and from a path that is none', async () => {
      await expect(service.readIssue(MAGAZINES_REGEX_METADATA, 'Edge/Edge July 1993.pdf')).resolves.toMatchObject({ seriesName: 'Edge' });
      await expect(service.readIssue(MAGAZINES_REGEX_METADATA, 'July 1993.pdf')).resolves.toBeNull();
      await expect(service.readIssue(MAGAZINES_REGEX_METADATA, '../Edge/Edge July 1993.pdf')).resolves.toBeNull();
      await expect(service.readIssue(FOLDER_SERIES_REGEX_METADATA, 'Batman/Batman #017.cbz')).resolves.toBeNull();
    });

    it('read any path as an issue of the magazine named', () => {
      expect(service.readIssueName('Downloads/Scans/July 1993.pdf', 'Edge')).toMatchObject({ seriesName: 'Edge', date: { date: '1993-07-01' } });
      expect(service.readIssueName('../July 1993.pdf', 'Edge')).toBeNull();
    });
  });

  it('validates rules without a path and returns indexed diagnostics', async () => {
    expect(await service.check({ rules: [{ pattern: '(?<title>.+)', flags: '' }] })).toEqual({ valid: true, diagnostics: [] });
    expect(
      await service.check({
        rules: [
          { pattern: '[', flags: '' },
          { pattern: '(?<helper>.+)', flags: '' },
          { pattern: '(?<author>.+)(?<authors>.+)', flags: '' },
        ],
      }),
    ).toEqual({
      valid: false,
      diagnostics: [
        { code: 'invalid_pattern', ruleIndex: 0 },
        { code: 'missing_group', ruleIndex: 1 },
        { code: 'conflicting_authors', ruleIndex: 2 },
      ],
    });
    await service.onModuleDestroy();
    expect(await service.check({ rules: [{ pattern: '(?<title>.+)', flags: '' }] })).toEqual({
      valid: false,
      diagnostics: [{ code: 'worker_failed' }],
    });
  });

  it.each(['epub', 'PDF', 'm4b', 'KEPUB.EPUB'])('matches the relative filename without %s', async (extension) => {
    const result = await service.preview(
      { rules: [{ pattern: '^(?<author>[^/]+)/(?<series>[^/]+)/(?<seriesIndex>\\d+) - (?<title>.+)$', flags: 'u' }] },
      `Änne/Dr. Who/08 - My.Book.${extension}`,
    );
    expect(result.inputPath).toBe('Änne/Dr. Who/08 - My.Book');
    expect(result.metadata).toEqual({ authors: ['Änne'], seriesName: 'Dr. Who', seriesIndex: '08', title: 'My.Book' });
  });

  it.each([
    ['decomposed path, composed rule', 'A\u0308nne/Book.epub', '^(?<author>Änne)/'],
    ['composed path, decomposed rule', 'Änne/Book.epub', '^(?<author>A\u0308nne)/'],
  ])('matches across Unicode normalization forms: %s', async (_label, path, pattern) => {
    const result = await service.preview({ rules: [{ pattern, flags: 'u' }] }, path);
    expect(result.metadata.authors).toEqual(['Änne']);
    expect(result.inputPath).toBe('Änne/Book');
  });

  it('skips unusable matches and selects only the first usable rule', async () => {
    const result = await service.preview(
      {
        rules: [
          { pattern: '^(?<publishedYear>\\d+)', flags: '' },
          { pattern: '^(?<title>.+)$', flags: '' },
          { pattern: '^(?<series>.+)$', flags: '' },
        ],
      },
      '999-title.epub',
    );
    expect(result.ruleIndex).toBe(1);
    expect(result.metadata).toEqual({ title: '999-title' });
    expect(result.diagnostics).toContainEqual({ code: 'invalid_value', ruleIndex: 0, field: 'publishedYear' });
  });

  it('normalizes authors and gives a valid date precedence over the captured year', async () => {
    const result = await service.preview(
      { rules: [{ pattern: '^(?<authors>[^/]+)/(?<publishedYear>\\d+)/(?<publishedDate>.+)$', flags: '' }] },
      'Ann ; Bob; Ann/2020/2024-02-29.epub',
    );
    expect(result.metadata).toEqual({ authors: ['Ann', 'Bob'], publishedYear: 2024, publishedDate: '2024-02-29' });
  });

  it('rejects impossible dates without preventing other valid fields', async () => {
    const result = await service.preview({ rules: [{ pattern: '^(?<title>[^/]+)/(?<publishedDate>.+)$', flags: '' }] }, 'Book/2023-02-29.epub');
    expect(result.metadata).toEqual({ title: 'Book' });
    expect(result.diagnostics[0].code).toBe('invalid_value');
  });

  it.each([
    ['08', '08'],
    ['1.5', '1.5'],
    ['1,5', '1.5'],
  ])('keeps series index %s as %s', async (captured, expected) => {
    const result = await service.preview({ rules: [{ pattern: '^(?<title>[^/]+)/(?<seriesIndex>.+)$', flags: '' }] }, `Book/${captured}.epub`);
    expect(result.metadata).toEqual({ title: 'Book', seriesIndex: expected });
  });

  it.each(['IV', '2a', '1-2', '1,5,2', '.5'])('skips series index %s that the column would reject', async (captured) => {
    const result = await service.preview({ rules: [{ pattern: '^(?<title>[^/]+)/(?<seriesIndex>.+)$', flags: '' }] }, `Book/${captured}.epub`);
    expect(result.metadata).toEqual({ title: 'Book' });
    expect(result.diagnostics).toEqual([{ code: 'invalid_value', ruleIndex: 0, field: 'seriesIndex' }]);
  });

  it.each([
    ['[', 'invalid_pattern'],
    ['(?<helper>.+)', 'missing_group'],
    ['(?<author>.+)(?<authors>.*)', 'conflicting_authors'],
  ])('validates pattern %s without saving it', async (pattern, code) => {
    const config = { rules: [{ pattern, flags: '' }] };
    const result = await service.preview(config, 'Book.epub');
    expect(result.diagnostics).toContainEqual({ code, ruleIndex: 0 });
    await expect(service.validate(config)).rejects.toThrow('Invalid regex metadata configuration');
  });

  it('terminates a pathological expression, keeps the event loop responsive, and recovers', async () => {
    let timerRan = false;
    const timer = setTimeout(() => {
      timerRan = true;
    }, 20);
    const result = await service.preview({ rules: [{ pattern: '^(?<title>(a+)+)$', flags: '' }] }, `${'a'.repeat(200)}!.epub`);
    clearTimeout(timer);
    expect(result.diagnostics).toEqual([{ code: 'timeout' }]);
    expect(timerRan).toBe(true);
    const recovered = await service.preview({ rules: [{ pattern: '^(?<title>.+)$', flags: '' }] }, 'Recovered.epub');
    expect(recovered.metadata.title).toBe('Recovered');
  });

  it('does not mistake a stalled event loop for a slow expression', async () => {
    const config = { rules: [{ pattern: '^(?<series>[^/]+)/', flags: '' }] };
    await service.preview(config, 'warm/up.epub');

    const pending = service.preview(config, 'Series/Book.epub');
    // Holds the main thread past the time limit while the worker answers. Stalling in the check phase
    // makes the next loop turn run the expired timer before it reads the answer, as a busy scan can.
    setImmediate(() => {
      const until = Date.now() + 300;
      while (Date.now() < until) {
        // busy
      }
    });

    expect(await pending).toMatchObject({ matched: true, metadata: { seriesName: 'Series' }, diagnostics: [] });
  });

  it('validates the built-in preset when the worker waits longer than its CPU budget to run', async () => {
    const postMessage = Worker.prototype.postMessage;
    const delayed = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, input: unknown) {
      setTimeout(() => postMessage.call(this, input), 200);
    });
    try {
      await expect(service.validate(FOLDER_SERIES_REGEX_METADATA)).resolves.toBeUndefined();
      expect(delayed).toHaveBeenCalledTimes(1);
    } finally {
      delayed.mockRestore();
    }
  });

  it('times out an unresponsive worker even when CPU usage cannot be sampled', async () => {
    const config = { rules: [{ pattern: '(?<title>.+)', flags: '' }] };
    await expect(service.check(config)).resolves.toEqual({ valid: true, diagnostics: [] });
    const postMessage = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(() => undefined);
    const cpuUsage =
      typeof Worker.prototype.cpuUsage === 'function' ? vi.spyOn(Worker.prototype, 'cpuUsage').mockRejectedValue(new Error()) : undefined;
    vi.useFakeTimers();
    try {
      const pending = service.check(config);
      await vi.advanceTimersByTimeAsync(2_001);
      await expect(pending).resolves.toEqual({ valid: false, diagnostics: [{ code: 'timeout' }] });
    } finally {
      vi.useRealTimers();
      cpuUsage?.mockRestore();
      postMessage.mockRestore();
    }
  });

  it('bounds queued work and resolves pending requests on shutdown', async () => {
    const config = { rules: [{ pattern: '^(?<title>.+)$', flags: '' }] };
    const tasks = Array.from({ length: 40 }, () => service.preview(config, 'Book.epub'));
    await service.onModuleDestroy();
    const results = await Promise.all(tasks);
    expect(results.some((result) => result.diagnostics[0]?.code === 'busy')).toBe(true);
    expect(results.every((result) => result.diagnostics.length > 0)).toBe(true);
  });

  it('never refuses scanner evaluation for a full queue', async () => {
    const config = { rules: [{ pattern: '^(?<title>.+)$', flags: '' }] };
    const results = await Promise.all(Array.from({ length: 40 }, () => service.evaluate(config, 'Book.epub')));
    expect(results.every((result) => result.metadata.title === 'Book')).toBe(true);
  });

  it('retries a pool failure once before reporting it', async () => {
    const config = { rules: [{ pattern: '^(?<title>.+)$', flags: '' }] };
    const run = vi.spyOn(service as any, 'run').mockResolvedValueOnce({ diagnostics: [{ code: 'timeout' }] });
    const result = await service.evaluate(config, 'Book.epub');
    expect(run).toHaveBeenCalledTimes(2);
    expect(result.metadata).toEqual({ title: 'Book' });
  });

  it('reports a pool failure on save as unavailable rather than invalid rules', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(service as any, 'run').mockResolvedValue({ diagnostics: [{ code: 'worker_failed' }] });
    try {
      await expect(service.validate({ rules: [{ pattern: '(?<title>.+)', flags: '' }] })).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('error="worker_failed"'));
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects excessive rules, pattern length, and stateful flags', async () => {
    for (const config of [
      { rules: Array.from({ length: 21 }, () => ({ pattern: '(?<title>.+)', flags: '' })) },
      { rules: [{ pattern: 'a'.repeat(2049), flags: '' }] },
      { rules: [{ pattern: '(?<title>.+)', flags: 'g' }] },
    ])
      await expect(service.validate(config)).rejects.toThrow();
  });
});

describe('regex metadata worker', () => {
  // CI runs server tests without building @bookorbit/types, and a worker thread cannot see the test alias.
  it.each(['regex-metadata-engine.ts', 'regex-metadata.worker.ts'])('%s imports only types from the shared package', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    expect(source).not.toMatch(/^import (?!type )[^;]*'@bookorbit\/types'/m);
  });
});

describe('relative regex paths', () => {
  it.each(['/books/a.epub', '../a.epub', 'a/../../b.epub', 'C:\\books\\a.epub', 'C:a.epub', '\\\\server\\a.epub', 'a\0.epub', 'a/'.repeat(2050)])(
    'rejects unsafe input',
    (path) => {
      expect(() => prepareRegexMetadataPath(path)).toThrow();
    },
  );
  it('preserves dots in folders and filenames and normalizes separators', () => {
    expect(prepareRegexMetadataPath('Dr. Author\\Vol. 1\\My.Book.epub')).toBe('Dr. Author/Vol. 1/My.Book');
    expect(prepareRegexMetadataPath('Author/Book')).toBe('Author/Book');
  });
});

describe('regex metadata precedence', () => {
  const base: ParsedBookData = {
    title: 'Embedded',
    authors: [{ name: 'Author', sortName: null }],
    seriesName: 'Original',
    genres: ['Novel'],
    cover: Buffer.from('cover'),
  };
  it('overrides only captured fields when regex has priority', () => {
    expect(mergeRegexMetadata(base, { seriesName: 'Regex' }, true)).toEqual({ ...base, seriesName: 'Regex' });
  });
  it('fills missing values when the file source has priority', () => {
    expect(mergeRegexMetadata(base, { title: 'Regex', seriesIndex: '08' }, false)).toEqual({ ...base, seriesIndex: '08' });
  });
  it('lets a run-year series from the path name the same run more precisely than the file', () => {
    expect(mergeRegexMetadata({ ...base, seriesName: 'Batman' }, { seriesName: 'Batman (2016)', seriesIndex: '3' }, false)).toMatchObject({
      seriesName: 'Batman (2016)',
    });
    expect(mergeRegexMetadata({ ...base, seriesName: 'Detective Comics' }, { seriesName: 'Batman (2016)' }, false).seriesName).toBe(
      'Detective Comics',
    );
  });
  it('keeps the run year when the file names the series with punctuation the folder does not carry', () => {
    const years = [2019, 2023].map(
      (year) =>
        mergeRegexMetadata({ ...base, seriesName: 'Star Ranger: Origins' }, { seriesName: `Star Ranger Origins (${year})`, seriesIndex: '1' }, false)
          .seriesName,
    );
    expect(years).toEqual(['Star Ranger Origins (2019)', 'Star Ranger Origins (2023)']);
    expect(mergeRegexMetadata({ ...base, seriesName: 'Star Ranger: Legacy' }, { seriesName: 'Star Ranger Origins (2019)' }, false).seriesName).toBe(
      'Star Ranger: Legacy',
    );
  });
  it('does not keep a lower-priority date when regex overrides the year', () => {
    expect(mergeRegexMetadata({ ...base, publishedDate: '2020-01-01', publishedYear: 2020 }, { publishedYear: 2024 }, true)).toMatchObject({
      publishedYear: 2024,
      publishedDate: undefined,
    });
  });
});
