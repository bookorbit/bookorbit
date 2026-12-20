import { ConflictException } from '@nestjs/common';
import { BOOK_METADATA_LOCK_FIELDS, MetadataProviderKey, type BookMetadataLockField } from '@bookorbit/types';

import { UpdateBookMetadataDto } from '../book/dto/update-book-metadata.dto';
import { BookMetadataLockService } from './book-metadata-lock.service';

const EVERY_COMIC_FIELD = {
  issueNumber: '1',
  volumeName: 'Volume',
  pencillers: ['P'],
  inkers: ['I'],
  colorists: ['C'],
  letterers: ['L'],
  coverArtists: ['A'],
  characters: ['Ch'],
  teams: ['T'],
  locations: ['Lo'],
  storyArcs: ['S'],
};

const EVERY_UPDATE_FIELD: UpdateBookMetadataDto = {
  title: 'T',
  subtitle: 'S',
  description: 'D',
  publisher: 'P',
  publishedDate: '2001-01-01',
  publishedYear: 2001,
  issueDate: { date: '2001-01-01', precision: 'month', endDate: null },
  editionName: 'Full Cast',
  originalPublishedYear: 1965,
  language: 'en',
  pageCount: 10,
  seriesName: 'Series',
  seriesIndex: '1',
  isbn10: '0306406152',
  isbn13: '9780306406157',
  rating: 4,
  communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4 }],
  authors: ['A'],
  genres: ['G'],
  tags: ['T'],
  googleBooksId: 'x',
  goodreadsId: 'x',
  amazonId: 'x',
  hardcoverId: 'x',
  hardcoverEditionId: 'x',
  openLibraryId: 'x',
  itunesId: 'x',
  audibleId: 'x',
  librofmId: 'x',
  koboId: 'x',
  comicvineId: 'x',
  ranobedbId: 'x',
  lubimyczytacId: 'x',
  aladinId: 'x',
  audioMetadata: { narrators: ['N'], durationSeconds: 1, abridged: false, chapters: [{ title: 'C', startMs: 0 }] },
  comicMetadata: EVERY_COMIC_FIELD,
};

function lockFieldsExcept(...excluded: BookMetadataLockField[]): BookMetadataLockField[] {
  return BOOK_METADATA_LOCK_FIELDS.filter((field) => !excluded.includes(field));
}

function makeService(lockedFields: string[] = []) {
  const lockRepo = {
    findLockedFields: vi.fn().mockResolvedValue(lockedFields),
    findLockedFieldsByBookIds: vi.fn().mockResolvedValue(new Map()),
    replaceLockedFields: vi.fn().mockResolvedValue(undefined),
  };

  return {
    service: new BookMetadataLockService(lockRepo as never),
    lockRepo,
  };
}

describe('BookMetadataLockService', () => {
  it('keeps ISBN locks independent during automated refreshes', async () => {
    const { service } = makeService(['isbn13']);
    const result = await service.filterResolvedMetadata(12, { isbn10: '0306406152', isbn13: '9780306406157' }, {});
    expect(result.resolved).toEqual({ isbn10: '0306406152' });
    expect(result.skippedFields).toEqual(['isbn13']);
  });

  describe('every lock field is honoured by each hand-written list', () => {
    // Fields a path cannot carry: an update body has no cover slots, and a fetch resolves no
    // personal rating, tags or edition name.
    it('filters an automated update for every lock field', async () => {
      const { service } = makeService([...BOOK_METADATA_LOCK_FIELDS]);

      const result = await service.filterAutomatedBookUpdate(1, EVERY_UPDATE_FIELD);

      expect(result.skippedFields).toEqual(lockFieldsExcept('cover', 'audioCover'));
      expect(result.dto).toEqual({});
    });

    it('rejects a manual update for every lock field', async () => {
      const { service } = makeService([...BOOK_METADATA_LOCK_FIELDS]);

      await expect(service.assertManualUpdateAllowed(1, EVERY_UPDATE_FIELD)).rejects.toThrow(
        `Metadata fields are locked: ${lockFieldsExcept('cover', 'audioCover').join(', ')}`,
      );
    });

    it('filters resolved metadata for every lock field', async () => {
      const { service } = makeService([...BOOK_METADATA_LOCK_FIELDS]);
      const providerIds = Object.fromEntries(
        [
          MetadataProviderKey.GOOGLE,
          MetadataProviderKey.GOODREADS,
          MetadataProviderKey.AMAZON,
          MetadataProviderKey.HARDCOVER,
          MetadataProviderKey.OPEN_LIBRARY,
          MetadataProviderKey.ITUNES,
          MetadataProviderKey.AUDIBLE,
          MetadataProviderKey.LIBROFM,
          MetadataProviderKey.KOBO,
          MetadataProviderKey.COMICVINE,
          MetadataProviderKey.RANOBEDB,
          MetadataProviderKey.LUBIMYCZYTAC,
          MetadataProviderKey.ALADIN,
        ].map((key) => [key, 'id']),
      );

      const result = await service.filterResolvedMetadata(
        1,
        {
          title: 'T',
          subtitle: 'S',
          description: 'D',
          authors: ['A'],
          publisher: 'P',
          publishedDate: '2001-01-01',
          publishedYear: 2001,
          originalPublishedYear: 1965,
          language: 'en',
          pageCount: 10,
          isbn10: '0306406152',
          isbn13: '9780306406157',
          seriesName: 'Series',
          seriesIndex: '1',
          genres: ['G'],
          narrators: ['N'],
          duration: 1,
          abridged: 0,
          communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4, ratingCount: null, updatedAt: '2026-01-01T00:00:00.000Z' }],
          hardcoverEditionId: 'x',
          chapters: [{ title: 'C', startMs: 0 }],
          coverUrl: 'https://example.com/a.jpg',
          audioCoverUrl: 'https://example.com/b.jpg',
          comicMetadata: EVERY_COMIC_FIELD,
        },
        providerIds,
      );

      expect(result.skippedFields).toEqual(lockFieldsExcept('rating', 'tags', 'editionName'));
      expect(result.resolved).toEqual({});
      expect(result.providerIds).toEqual({});
    });
  });

  it('guards the edition name and first published year with their own locks', async () => {
    const { service } = makeService(['editionName', 'originalPublishedYear']);

    const automated = await service.filterAutomatedBookUpdate(1, { editionName: 'Full Cast', originalPublishedYear: 1965, publishedYear: 2020 });
    const resolved = await service.filterResolvedMetadata(1, { originalPublishedYear: 1965, publishedYear: 2020 }, {});

    expect(automated).toEqual({ dto: { publishedYear: 2020 }, skippedFields: ['editionName', 'originalPublishedYear'] });
    expect(resolved).toEqual({ resolved: { publishedYear: 2020 }, providerIds: {}, skippedFields: ['originalPublishedYear'] });
    await expect(service.assertManualUpdateAllowed(1, { editionName: 'Full Cast' })).rejects.toThrow(ConflictException);
    await expect(service.assertManualUpdateAllowed(1, { publishedYear: 2020 })).resolves.toBeUndefined();
  });

  it('normalizes, deduplicates, and orders locked fields', () => {
    const { service } = makeService();

    expect(service.normalizeLockedFields(['cover', 'title', 'cover', 'unknown', 'authors'])).toEqual(['title', 'authors', 'cover']);
  });

  it('rejects manual updates that target locked fields', async () => {
    const { service } = makeService(['title', 'authors']);

    await expect(service.assertManualUpdateAllowed(12, { title: 'Locked', authors: ['A'] })).rejects.toThrow(ConflictException);
  });

  it('allows manual updates that omit locked fields on transformed dto instances', async () => {
    const { service } = makeService(['title']);
    const dto = new UpdateBookMetadataDto();
    dto.publisher = 'Allowed Publisher';

    await expect(service.assertManualUpdateAllowed(12, dto)).resolves.toBeUndefined();
  });

  it('passes transaction executors through lock replacement', async () => {
    const { service, lockRepo } = makeService();
    const tx = { id: 'tx' };

    await service.replaceLockedFields(12, ['cover'], tx as never);

    expect(lockRepo.replaceLockedFields).toHaveBeenCalledWith(12, ['cover'], tx);
  });

  it('filters automated dto updates and preserves unlocked chapters', async () => {
    const { service } = makeService(['title', 'narrators', 'comicIssueNumber', 'googleBooksId', 'hardcoverEditionId']);

    const result = await service.filterAutomatedBookUpdate(12, {
      title: 'Locked title',
      authors: ['Allowed Author'],
      googleBooksId: 'g-id',
      hardcoverEditionId: '1001',
      audioMetadata: {
        narrators: ['Locked Narrator'],
        chapters: [{ title: 'Chapter 1', startMs: 0 }],
      },
      comicMetadata: {
        issueNumber: '42',
        volumeName: 'Allowed Volume',
      },
    });

    expect(result.dto).toEqual({
      authors: ['Allowed Author'],
      audioMetadata: {
        chapters: [{ title: 'Chapter 1', startMs: 0 }],
      },
      comicMetadata: {
        volumeName: 'Allowed Volume',
      },
    });
    expect(result.skippedFields).toEqual(['title', 'narrators', 'googleBooksId', 'hardcoverEditionId', 'comicIssueNumber']);
  });

  it('assertFieldsUnlocked passes when none of the checked fields are locked', async () => {
    const { service } = makeService(['cover']);

    await expect(service.assertFieldsUnlocked(1, ['title', 'authors'])).resolves.toBeUndefined();
  });

  it('reports whether a specific field is locked', async () => {
    const { service } = makeService(['cover']);

    await expect(service.isFieldLocked(1, 'cover')).resolves.toBe(true);
    await expect(service.isFieldLocked(1, 'title')).resolves.toBe(false);
  });

  it('filterResolvedMetadata passes chapters through while they are unlocked', async () => {
    const { service } = makeService(['title', 'cover']);

    const chapters = [{ title: 'Ch 1', startMs: 0 }];
    const result = await service.filterResolvedMetadata(1, { title: 'Locked', chapters }, {});

    expect(result.resolved.chapters).toEqual(chapters);
    expect('title' in result.resolved).toBe(false);
  });

  it('keeps locked chapters away from provider refreshes and file scans', async () => {
    const { service } = makeService(['chapters']);
    const chapters = [{ title: 'Ch 1', startMs: 0 }];

    const resolved = await service.filterResolvedMetadata(1, { title: 'Allowed', chapters }, {});
    const automated = await service.filterAutomatedBookUpdate(1, { audioMetadata: { chapters, narrators: ['Reader'] } });

    expect(resolved.resolved).toEqual({ title: 'Allowed' });
    expect(resolved.skippedFields).toEqual(['chapters']);
    expect(automated.dto).toEqual({ audioMetadata: { narrators: ['Reader'] } });
    expect(automated.skippedFields).toEqual(['chapters']);
  });

  it('rejects a plain metadata update that targets locked chapters', async () => {
    const { service } = makeService(['chapters']);

    await expect(service.assertManualUpdateAllowed(1, { audioMetadata: { chapters: [{ title: 'Ch 1', startMs: 0 }] } })).rejects.toThrow(
      ConflictException,
    );
    await expect(service.assertManualUpdateAllowed(1, { audioMetadata: { narrators: ['Reader'] } })).resolves.toBeUndefined();
  });

  it('filters resolved series memberships as a grouped series update', async () => {
    const unlocked = makeService();
    const memberships = [
      { seriesName: 'Sword of Truth', seriesIndex: 11 },
      { seriesName: 'Chainfire Trilogy', seriesIndex: 3 },
    ];

    await expect(
      unlocked.service.filterResolvedMetadata(1, { seriesName: 'Sword of Truth', seriesIndex: 11, seriesMemberships: memberships }, {}),
    ).resolves.toEqual({
      resolved: { seriesName: 'Sword of Truth', seriesIndex: 11, seriesMemberships: memberships },
      providerIds: {},
      skippedFields: [],
    });

    const locked = makeService(['seriesIndex']);
    await expect(
      locked.service.filterResolvedMetadata(1, { seriesName: 'Sword of Truth', seriesIndex: 11, seriesMemberships: memberships }, {}),
    ).resolves.toEqual({
      resolved: {},
      providerIds: {},
      skippedFields: ['seriesIndex'],
    });
  });

  it('filters community rating rows as one lockable provider bundle', async () => {
    const unlocked = makeService();
    const communityRatings = [{ provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345, updatedAt: '2026-06-25T00:00:00.000Z' }];

    await expect(
      unlocked.service.filterResolvedMetadata(
        1,
        {
          communityRatings,
        },
        {},
      ),
    ).resolves.toEqual({
      resolved: {
        communityRatings,
      },
      providerIds: {},
      skippedFields: [],
    });

    const locked = makeService(['communityRating']);

    await expect(
      locked.service.filterResolvedMetadata(
        1,
        {
          communityRatings,
        },
        {},
      ),
    ).resolves.toEqual({
      resolved: {},
      providerIds: {},
      skippedFields: ['communityRating'],
    });
  });

  it('filters automated community rating dto updates as one lockable provider bundle', async () => {
    const { service } = makeService(['communityRating']);

    const result = await service.filterAutomatedBookUpdate(12, {
      title: 'Allowed',
      communityRatings: [{ provider: MetadataProviderKey.HARDCOVER, rating: 4.25, ratingCount: 12345 }],
    });

    expect(result).toEqual({
      dto: { title: 'Allowed' },
      skippedFields: ['communityRating'],
    });
  });

  it('uses the publishedYear lock for publishedDate updates', async () => {
    const { service } = makeService(['publishedYear']);

    const automated = await service.filterAutomatedBookUpdate(12, {
      publishedDate: '1965-08-01',
      publishedYear: 1965,
      title: 'Allowed',
    });

    expect(automated).toEqual({
      dto: { title: 'Allowed' },
      skippedFields: ['publishedYear'],
    });
    await expect(service.assertManualUpdateAllowed(12, { publishedDate: '1965-08-01' })).rejects.toThrow(ConflictException);
  });

  it('uses the publishedYear lock for the date of a magazine issue', async () => {
    const issueDate = { date: '1928-07-01', precision: 'month' as const, endDate: '1928-08-01' };
    const locked = makeService(['publishedYear']).service;
    const unlocked = makeService(['title']).service;

    await expect(locked.filterAutomatedBookUpdate(12, { issueDate })).resolves.toEqual({ dto: {}, skippedFields: ['publishedYear'] });
    await expect(locked.assertManualUpdateAllowed(12, { issueDate })).rejects.toThrow(ConflictException);
    await expect(locked.assertManualUpdateAllowed(12, { issueDate: null })).rejects.toThrow(ConflictException);
    await expect(unlocked.filterAutomatedBookUpdate(12, { issueDate })).resolves.toEqual({ dto: { issueDate }, skippedFields: [] });
    await expect(unlocked.assertManualUpdateAllowed(12, { issueDate })).resolves.toBeUndefined();
  });

  it('filters resolved publishedDate with the publishedYear lock', async () => {
    const { service } = makeService(['publishedYear']);

    await expect(
      service.filterResolvedMetadata(
        12,
        {
          publishedDate: '1965-08-01',
          publishedYear: 1965,
          publisher: 'Allowed Publisher',
        },
        {},
      ),
    ).resolves.toEqual({
      resolved: { publisher: 'Allowed Publisher' },
      providerIds: {},
      skippedFields: ['publishedYear'],
    });
  });

  it('propagates repository errors', async () => {
    const lockRepo = {
      findLockedFields: vi.fn().mockRejectedValue(new Error('db failure')),
      replaceLockedFields: vi.fn(),
    };
    const service = new BookMetadataLockService(lockRepo as never);

    await expect(service.getLockedFields(1)).rejects.toThrow('db failure');
  });

  it('filters resolved metadata and provider ids for locked fields', async () => {
    const { service } = makeService(['cover', 'authors', 'openLibraryId', 'librofmId', 'hardcoverEditionId', 'comicVolumeName']);

    const result = await service.filterResolvedMetadata(
      12,
      {
        title: 'Allowed Title',
        authors: ['Locked Author'],
        hardcoverEditionId: '1001',
        coverUrl: 'https://example.com/cover.jpg',
        comicMetadata: {
          issueNumber: '7',
          volumeName: 'Locked Volume',
        },
      },
      {
        [MetadataProviderKey.GOOGLE]: 'g-id',
        [MetadataProviderKey.LIBROFM]: '9781234567890',
        [MetadataProviderKey.OPEN_LIBRARY]: 'ol-id',
      },
    );

    expect(result.resolved).toEqual({
      title: 'Allowed Title',
      comicMetadata: {
        issueNumber: '7',
      },
    });
    expect(result.providerIds).toEqual({
      [MetadataProviderKey.GOOGLE]: 'g-id',
    });
    expect(result.skippedFields).toEqual(['authors', 'hardcoverEditionId', 'openLibraryId', 'librofmId', 'comicVolumeName', 'cover']);
  });

  it('filters each cover slot by its own lock, carrying the fallback choices along', async () => {
    const { service } = makeService(['audioCover']);
    const coverChoices = [{ url: 'https://example.com/book.jpg', provider: MetadataProviderKey.AMAZON, fit: 'match' as const }];

    const result = await service.filterResolvedMetadata(
      12,
      {
        coverUrl: 'https://example.com/book.jpg',
        coverChoices,
        audioCoverUrl: 'https://example.com/audio.jpg',
        audioCoverChoices: [{ url: 'https://example.com/audio.jpg', provider: MetadataProviderKey.AUDIBLE, fit: 'match' }],
      },
      {},
    );

    expect(result.resolved).toEqual({ coverUrl: 'https://example.com/book.jpg', coverChoices });
    expect(result.skippedFields).toEqual(['audioCover']);
  });
});
