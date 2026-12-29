import { randomUUID } from 'crypto';

import { eq } from 'drizzle-orm';

import {
  FOLDER_SERIES_REGEX_METADATA,
  type BookDetail,
  type DashboardScrollerResponse,
  type SeriesBooksPage,
  type SeriesNextBookResponse,
  type SeriesPage,
  type SeriesUnit,
} from '@bookorbit/types';

import { APP_SETTING_KEYS } from '../src/common/constants/app-settings.constants';
import { normalizeMetadataTextKey } from '../src/common/utils/metadata-text-normalize.utils';
import * as schema from '../src/db/schema';
import { SeriesUnitBackfillService } from '../src/modules/series-unit-backfill/series-unit-backfill.service';
import {
  authHeader,
  closeAuthorizationMatrixE2EContext,
  createAuthorizationMatrixE2EContext,
  createLibraryWithFolder,
  createUserAndLogin,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type TestUserSession,
} from './e2e/authorization-matrix/authorization-matrix-harness';

const SCENARIO_TIMEOUT_MS = 60_000;

/**
 * A series holding volumes and chapters keeps them on separate number lines: volumes (with
 * unclassified books) list first, `unit` narrows the list and its total, next-in-series stays on
 * the line being read, and a chapter never fills or hides a missing volume.
 */
describe('Series units (e2e)', { timeout: SCENARIO_TIMEOUT_MS }, () => {
  let ctx!: AuthorizationMatrixE2EContext;
  let library!: CreatedLibrary;
  let admin!: TestUserSession;

  let mixedSeries = 0;
  let hiddenGapSeries = 0;
  const mixed: Record<string, number> = {};
  let inoSequence = 970_000;

  // Named as a save would name it, so a metadata edit resolves to this same series.
  async function createSeries(name: string, expectedBookCount: number | null = null): Promise<number> {
    const [series] = await ctx.db
      .insert(schema.bookSeries)
      .values({ name, normalizedName: normalizeMetadataTextKey(name)!, expectedBookCount })
      .returning({ id: schema.bookSeries.id });
    return series!.id;
  }

  async function seedBook(
    target: CreatedLibrary,
    seriesId: number,
    seriesName: string,
    fileName: string,
    seriesIndex: string | null,
    unit: SeriesUnit | null,
    volumeIndex: string | null = null,
  ): Promise<number> {
    const slug = `${seriesName.toLowerCase().replaceAll(' ', '-')}-${randomUUID()}`;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId: target.libraryId, libraryFolderId: target.libraryFolderId, folderPath: `${target.folderPath}/${slug}`, status: 'present' })
      .returning({ id: schema.books.id });
    const bookId = book!.id;
    await ctx.db
      .insert(schema.bookMetadata)
      .values({ bookId, title: fileName, seriesId, seriesName, seriesIndex, seriesUnit: unit, seriesVolumeIndex: volumeIndex, lockedFields: [] });
    inoSequence += 1;
    const [file] = await ctx.db
      .insert(schema.bookFiles)
      .values({
        bookId,
        libraryFolderId: target.libraryFolderId,
        absolutePath: `${target.folderPath}/${seriesName}/${fileName}`,
        relPath: `${seriesName}/${fileName}`,
        ino: BigInt(inoSequence),
        sizeBytes: 2048,
        format: 'cbz',
        role: 'content',
      })
      .returning({ id: schema.bookFiles.id });
    await ctx.db.update(schema.books).set({ primaryFileId: file!.id }).where(eq(schema.books.id, bookId));
    await ctx.db
      .insert(schema.bookSeriesMemberships)
      .values({ bookId, seriesId, seriesIndex, seriesUnit: unit, seriesVolumeIndex: volumeIndex, displayOrder: 0 });
    return bookId;
  }

  async function get<T>(url: string): Promise<T> {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authHeader(admin.accessToken) });
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as T;
  }

  async function seriesBooks(seriesId: number, query = ''): Promise<SeriesBooksPage> {
    return get<SeriesBooksPage>(`/series/${seriesId}/books?size=100${query}`);
  }

  beforeAll(async () => {
    ctx = await createAuthorizationMatrixE2EContext();
    library = await createLibraryWithFolder(ctx, { name: `series-units-${randomUUID()}` });
    admin = await createUserAndLogin(ctx, { isSuperuser: true });

    mixedSeries = await createSeries('Berserk Mixed');
    mixed.c1 = await seedBook(library, mixedSeries, 'Berserk Mixed', 'Berserk c001.cbz', '1', 'chapter');
    mixed.v2 = await seedBook(library, mixedSeries, 'Berserk Mixed', 'Berserk v02.cbz', '2', 'volume');
    mixed.c2 = await seedBook(library, mixedSeries, 'Berserk Mixed', 'Berserk c002.cbz', '2', 'chapter');
    mixed.v1 = await seedBook(library, mixedSeries, 'Berserk Mixed', 'Berserk v01.cbz', '1', 'volume');
    mixed.c4 = await seedBook(library, mixedSeries, 'Berserk Mixed', 'Berserk c004.cbz', '4', 'chapter');
    mixed.loose = await seedBook(library, mixedSeries, 'Berserk Mixed', 'Berserk 003.cbz', '3', null);

    // Volume 2 is missing; chapter 2 must not hide it.
    hiddenGapSeries = await createSeries('Hidden Gap');
    await seedBook(library, hiddenGapSeries, 'Hidden Gap', 'Hidden Gap v01.cbz', '1', 'volume');
    await seedBook(library, hiddenGapSeries, 'Hidden Gap', 'Hidden Gap c002.cbz', '2', 'chapter');
    await seedBook(library, hiddenGapSeries, 'Hidden Gap', 'Hidden Gap v03.cbz', '3', 'volume');
  });

  afterAll(async () => {
    await closeAuthorizationMatrixE2EContext(ctx);
  });

  it('lists volumes and unclassified books before chapters, each by number', async () => {
    const page = await seriesBooks(mixedSeries);

    expect(page.items.map((item) => item.id)).toEqual([mixed.v1, mixed.v2, mixed.loose, mixed.c1, mixed.c2, mixed.c4]);
    expect(page.items.map((item) => item.seriesUnit)).toEqual(['volume', 'volume', null, 'chapter', 'chapter', 'chapter']);
  });

  it('sorts the full series by publication date with year fallback, undated books last, and stable ties', async () => {
    const name = 'Publication order';
    const seriesId = await createSeries(name);
    const recent = await seedBook(library, seriesId, name, 'Recent.cbz', '1', 'volume');
    const early = await seedBook(library, seriesId, name, 'Early.cbz', '2', 'volume');
    const undated = await seedBook(library, seriesId, name, 'Undated.cbz', '3', 'volume');
    const yearOnly = await seedBook(library, seriesId, name, 'Year only.cbz', '4', 'volume');
    const tie = await seedBook(library, seriesId, name, 'Same date.cbz', '5', 'volume');
    await ctx.db.update(schema.bookMetadata).set({ publishedDate: '2020-10-01' }).where(eq(schema.bookMetadata.bookId, recent));
    await ctx.db.update(schema.bookMetadata).set({ publishedDate: '2020-02-01' }).where(eq(schema.bookMetadata.bookId, early));
    await ctx.db.update(schema.bookMetadata).set({ publishedYear: 2020 }).where(eq(schema.bookMetadata.bookId, yearOnly));
    await ctx.db.update(schema.bookMetadata).set({ publishedDate: '2020-02-01' }).where(eq(schema.bookMetadata.bookId, tie));

    for (const collapseLinked of [false, true]) {
      for (const [order, expected] of [
        ['asc', [yearOnly, early, tie, recent, undated]],
        ['desc', [recent, early, tie, yearOnly, undated]],
      ] as const) {
        const path = `/series/${seriesId}/books?sort=publishedDate&order=${order}&size=2&collapseLinked=${collapseLinked}`;
        const pages = await Promise.all([0, 1, 2].map((page) => get<SeriesBooksPage>(`${path}&page=${page}`)));
        expect(pages.map((page) => page.total)).toEqual([5, 5, 5]);
        expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual(expected);
      }
    }
  });

  it('narrows the list and its total to one unit class', async () => {
    const volumes = await seriesBooks(mixedSeries, '&unit=volume');
    const chapters = await seriesBooks(mixedSeries, '&unit=chapter');

    expect(volumes.items.map((item) => item.id)).toEqual([mixed.v1, mixed.v2, mixed.loose]);
    expect(volumes.total).toBe(3);
    expect(chapters.items.map((item) => item.id)).toEqual([mixed.c1, mixed.c2, mixed.c4]);
    expect(chapters.total).toBe(3);
  });

  it('rejects a unit the server does not know', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/v1/series/${mixedSeries}/books?unit=issue`,
      headers: authHeader(admin.accessToken),
    });

    expect(response.statusCode).toBe(400);
  });

  it('counts each unit and names gaps per line', async () => {
    const { seriesInfo } = await seriesBooks(mixedSeries);

    expect(seriesInfo.unitCounts).toEqual({ volume: 3, chapter: 3, issue: 0 });
    expect(seriesInfo.possibleGaps).toEqual([]);
    expect(seriesInfo.chapterGaps).toEqual([3]);
    expect(seriesInfo.ownedVolumeCount).toBe(3);
    expect(seriesInfo.chapterReadCount).toBe(0);
  });

  it('keeps next in series on the line being read', async () => {
    const fromVolume = await get<SeriesNextBookResponse>(`/series/${mixedSeries}/books/${mixed.v1}/next?formatGroup=cbx`);
    const fromChapter = await get<SeriesNextBookResponse>(`/series/${mixedSeries}/books/${mixed.c2}/next?formatGroup=cbx`);
    const fromLastVolume = await get<SeriesNextBookResponse>(`/series/${mixedSeries}/books/${mixed.loose}/next?formatGroup=cbx`);

    expect(fromVolume.next).toMatchObject({ bookId: mixed.v2, seriesUnit: 'volume' });
    expect(fromChapter.next).toMatchObject({ bookId: mixed.c4, seriesUnit: 'chapter' });
    expect(fromLastVolume.next).toBeNull();
  });

  it('never lets a chapter hide a missing volume, on the series page and the Gaps tab alike', async () => {
    const { seriesInfo } = await seriesBooks(hiddenGapSeries);
    const gapsTab = await get<SeriesPage>(`/series?completionStatus=has_gaps&size=100&libraryId=${library.libraryId}`);
    const list = await get<SeriesPage>(`/series?size=100&libraryId=${library.libraryId}`);

    expect(seriesInfo.possibleGaps).toEqual([2]);
    expect(gapsTab.items.map((item) => item.id).sort((a, b) => a - b)).toEqual([mixedSeries, hiddenGapSeries].sort((a, b) => a - b));
    const summary = list.items.find((item) => item.id === mixedSeries)!;
    expect(summary.unitCounts).toEqual({ volume: 3, chapter: 3, issue: 0 });
    expect(summary.chapterGaps).toEqual([3]);
    expect(summary.volumes.map((slot) => slot.index)).toEqual([1, 2, 3]);
  });

  it('keeps a unit when a save leaves it out and clears it on null', async () => {
    const patch = async (unit?: SeriesUnit | null) => {
      const membership = { seriesName: 'Berserk Mixed', seriesIndex: '4', ...(unit === undefined ? {} : { unit }) };
      const response = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/v1/books/${mixed.c4}/metadata`,
        headers: authHeader(admin.accessToken),
        payload: { seriesMemberships: [membership] },
      });
      expect(response.statusCode, response.body).toBe(200);
      return (await get<BookDetail>(`/books/${mixed.c4}`)).seriesMemberships?.[0]?.unit;
    };

    expect(await patch()).toBe('chapter');
    expect(await patch(null)).toBeNull();
    expect(await patch('issue')).toBe('issue');
    expect(await patch('chapter')).toBe('chapter');

    // A save that renames the series, as a released build would send it, keeps the book's unit.
    const renamed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/books/${mixed.c4}/metadata`,
      headers: authHeader(admin.accessToken),
      payload: { seriesMemberships: [{ seriesName: `Berserk Renamed ${randomUUID().slice(0, 8)}`, seriesIndex: '4' }] },
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect((await get<BookDetail>(`/books/${mixed.c4}`)).seriesMemberships?.[0]?.unit).toBe('chapter');
  });

  it('gives existing comic books the unit their file name names, once, leaving locked and bare-numbered books alone', async () => {
    const rulesLibrary = await createLibraryWithFolder(ctx, { name: `series-units-rules-${randomUUID()}` });
    await ctx.db.update(schema.libraries).set({ regexMetadata: FOLDER_SERIES_REGEX_METADATA }).where(eq(schema.libraries.id, rulesLibrary.libraryId));
    const seriesId = await createSeries('Vagabond');
    const volume = await seedBook(rulesLibrary, seriesId, 'Vagabond', 'Vagabond v01.cbz', '1', null);
    const chapter = await seedBook(rulesLibrary, seriesId, 'Vagabond', 'Vagabond v03 c012.cbz', '12', null);
    const bare = await seedBook(rulesLibrary, seriesId, 'Vagabond', 'Vagabond 005.cbz', '5', null);
    const disagreeing = await seedBook(rulesLibrary, seriesId, 'Vagabond', 'Vagabond c020.cbz', '7', null);
    const locked = await seedBook(rulesLibrary, seriesId, 'Vagabond', 'Vagabond c030.cbz', '30', null);
    await ctx.db
      .update(schema.bookMetadata)
      .set({ lockedFields: ['seriesIndex'] })
      .where(eq(schema.bookMetadata.bookId, locked));
    // A membership that already has a unit keeps it, even when the book's own metadata has none.
    const classified = await seedBook(rulesLibrary, seriesId, 'Vagabond', 'Vagabond c040.cbz', '40', null);
    await ctx.db.update(schema.bookSeriesMemberships).set({ seriesUnit: 'issue' }).where(eq(schema.bookSeriesMemberships.bookId, classified));
    await ctx.db.delete(schema.appSettings).where(eq(schema.appSettings.key, APP_SETTING_KEYS.SERIES_UNITS_BACKFILLED));

    const backfill = ctx.app.get(SeriesUnitBackfillService);
    await backfill.runOnce();

    const units = async (bookId: number) => {
      const [row] = await ctx.db
        .select({ unit: schema.bookSeriesMemberships.seriesUnit, volumeIndex: schema.bookSeriesMemberships.seriesVolumeIndex })
        .from(schema.bookSeriesMemberships)
        .where(eq(schema.bookSeriesMemberships.bookId, bookId));
      return row;
    };
    expect(await units(volume)).toEqual({ unit: 'volume', volumeIndex: null });
    expect(await units(chapter)).toEqual({ unit: 'chapter', volumeIndex: '3' });
    expect(await units(bare)).toEqual({ unit: null, volumeIndex: null });
    expect(await units(disagreeing)).toEqual({ unit: null, volumeIndex: null });
    expect(await units(locked)).toEqual({ unit: null, volumeIndex: null });
    expect(await units(classified)).toEqual({ unit: 'issue', volumeIndex: null });

    // A second boot finds the flag and does nothing, even for a book cleared since.
    await ctx.db.update(schema.bookMetadata).set({ seriesUnit: null }).where(eq(schema.bookMetadata.bookId, volume));
    await expect(backfill.runOnce()).resolves.toBeNull();
    const [metadata] = await ctx.db
      .select({ unit: schema.bookMetadata.seriesUnit })
      .from(schema.bookMetadata)
      .where(eq(schema.bookMetadata.bookId, volume));
    expect(metadata?.unit).toBeNull();
  });

  describe('runs whose issue numbers restart (#2043)', () => {
    let runsLibrary!: CreatedLibrary;
    let doomPatrol = 0;
    let restartSeries = 0;
    const issue: Record<string, number> = {};

    beforeAll(async () => {
      runsLibrary = await createLibraryWithFolder(ctx, { name: `series-runs-${randomUUID()}` });
      doomPatrol = await createSeries('Doom Patrol Runs');
      // Seeded out of order, so only the run can put them right.
      issue.v4n1 = await seedBook(runsLibrary, doomPatrol, 'Doom Patrol Runs', 'Doom Patrol v04 001 (2004).cbz', '1', 'issue', '4');
      issue.v3n1 = await seedBook(runsLibrary, doomPatrol, 'Doom Patrol Runs', 'Doom Patrol v03 001 (2001).cbz', '1', 'issue', '3');
      issue.v2n1 = await seedBook(runsLibrary, doomPatrol, 'Doom Patrol Runs', 'Doom Patrol v02 001 (1987).cbz', '1', 'issue', '2');
      issue.loose = await seedBook(runsLibrary, doomPatrol, 'Doom Patrol Runs', 'Doom Patrol 005.cbz', '5', 'issue');
      issue.v3n3 = await seedBook(runsLibrary, doomPatrol, 'Doom Patrol Runs', 'Doom Patrol v03 003 (2001).cbz', '3', 'issue', '3');
      issue.v2n2 = await seedBook(runsLibrary, doomPatrol, 'Doom Patrol Runs', 'Doom Patrol v02 002 (1987).cbz', '2', 'issue', '2');

      // Every run is whole: #2 of v2 must not be read as filling a hole in v3, nor the reverse.
      restartSeries = await createSeries('Restart Runs');
      await seedBook(runsLibrary, restartSeries, 'Restart Runs', 'Restart v01 001.cbz', '1', 'issue', '1');
      await seedBook(runsLibrary, restartSeries, 'Restart Runs', 'Restart v01 002.cbz', '2', 'issue', '1');
      await seedBook(runsLibrary, restartSeries, 'Restart Runs', 'Restart v02 001.cbz', '1', 'issue', '2');
    });

    it('lists each run in turn, issues that name no run last', async () => {
      const page = await seriesBooks(doomPatrol);

      expect(page.items.map((item) => item.id)).toEqual([issue.v2n1, issue.v2n2, issue.v3n1, issue.v3n3, issue.v4n1, issue.loose]);
      expect(page.items.map((item) => item.seriesVolumeIndex)).toEqual(['2', '2', '3', '3', '4', null]);
    });

    it('reads on from the last issue of one run into the first of the next', async () => {
      const next = async (bookId: number) => (await get<SeriesNextBookResponse>(`/series/${doomPatrol}/books/${bookId}/next?formatGroup=cbx`)).next;

      expect(await next(issue.v2n1)).toMatchObject({ bookId: issue.v2n2, seriesVolumeIndex: '2' });
      expect(await next(issue.v2n2)).toMatchObject({ bookId: issue.v3n1, seriesVolumeIndex: '3' });
      expect(await next(issue.v4n1)).toMatchObject({ bookId: issue.loose, seriesVolumeIndex: null });
      expect(await next(issue.loose)).toBeNull();
    });

    it('counts every issue and names gaps by run, keeping bare numbers out of fields older apps read', async () => {
      const { seriesInfo } = await seriesBooks(doomPatrol);
      const list = await get<SeriesPage>(`/series?size=100&libraryId=${runsLibrary.libraryId}`);
      const summary = list.items.find((item) => item.id === doomPatrol)!;

      expect(seriesInfo.ownedVolumeCount).toBe(6);
      expect(seriesInfo.possibleGaps).toEqual([]);
      expect(seriesInfo.chapterGaps).toEqual([]);
      expect(seriesInfo.chapterGapPositions).toEqual([{ index: 2, volumeIndex: '3' }]);
      expect(summary.ownedVolumeCount).toBe(6);
      expect(summary.gaps).toEqual([]);
      expect(summary.chapterGapPositions).toEqual([{ index: 2, volumeIndex: '3' }]);
      expect(summary.chapterGapPositionCount).toBe(1);
      expect(summary.volumes.map((slot) => `${slot.volumeIndex ?? '-'}:${slot.index}:${slot.status}`)).toEqual([
        '2:1:unread',
        '2:2:unread',
        '3:1:unread',
        '3:2:missing',
        '3:3:unread',
        '4:1:unread',
        '-:5:unread',
      ]);
    });

    it('lists a series under Gaps only when one of its runs has a hole', async () => {
      const gapsTab = await get<SeriesPage>(`/series?completionStatus=has_gaps&size=100&libraryId=${runsLibrary.libraryId}`);

      expect(gapsTab.items.map((item) => item.id)).toEqual([doomPatrol]);
      expect(gapsTab.facets.hasGaps).toBe(1);
    });

    it('offers the next issue of the run being read in Up Next', async () => {
      await ctx.db.insert(schema.userBookStatus).values({ userId: admin.userId, bookId: issue.v2n1, status: 'read', source: 'manual' });
      try {
        const shelf = await get<DashboardScrollerResponse>('/dashboard/scrollers/up-next-in-series?limit=100');
        const offered = shelf.books.map((book) => book.id).filter((id) => Object.values(issue).includes(id));
        expect(offered).toEqual([issue.v2n2]);
      } finally {
        await ctx.db.delete(schema.userBookStatus).where(eq(schema.userBookStatus.bookId, issue.v2n1));
      }
    });

    it('moves an issue into a run when its volume number is edited, and keeps it when a save leaves it out', async () => {
      const patch = async (membership: Record<string, unknown>) => {
        const response = await ctx.app.inject({
          method: 'PATCH',
          url: `/api/v1/books/${issue.loose}/metadata`,
          headers: authHeader(admin.accessToken),
          payload: { seriesMemberships: [{ seriesName: 'Doom Patrol Runs', seriesIndex: '5', ...membership }] },
        });
        expect(response.statusCode, response.body).toBe(200);
        return (await get<BookDetail>(`/books/${issue.loose}`)).seriesMemberships?.[0];
      };

      expect(await patch({ volumeIndex: '02' })).toMatchObject({ unit: 'issue', volumeIndex: '2' });
      expect(await patch({})).toMatchObject({ unit: 'issue', volumeIndex: '2' });
      expect((await seriesBooks(doomPatrol)).items.map((item) => item.id)).toEqual([
        issue.v2n1,
        issue.v2n2,
        issue.loose,
        issue.v3n1,
        issue.v3n3,
        issue.v4n1,
      ]);
      // A volume never sits in a run.
      expect(await patch({ unit: 'volume' })).toMatchObject({ unit: 'volume', volumeIndex: null });
      expect(await patch({ unit: 'issue', volumeIndex: null })).toMatchObject({ unit: 'issue', volumeIndex: null });
    });

    it('gives existing books the run their volume folder names', async () => {
      const rulesLibrary = await createLibraryWithFolder(ctx, { name: `series-runs-rules-${randomUUID()}` });
      await ctx.db
        .update(schema.libraries)
        .set({ regexMetadata: FOLDER_SERIES_REGEX_METADATA })
        .where(eq(schema.libraries.id, rulesLibrary.libraryId));
      const seriesId = await createSeries('Doom Patrol');
      const bare = await seedBook(rulesLibrary, seriesId, 'Doom Patrol', 'Doom Patrol v2 (1987)/Doom Patrol 001 (1987).cbz', '1', null);
      const classified = await seedBook(rulesLibrary, seriesId, 'Doom Patrol', 'Volume 03/Doom Patrol c012.cbz', '12', 'chapter');
      const noYear = await seedBook(rulesLibrary, seriesId, 'Doom Patrol', 'Vol. 01/Doom Patrol 01.cbz', '1', null);
      await ctx.db.delete(schema.appSettings).where(eq(schema.appSettings.key, APP_SETTING_KEYS.SERIES_UNITS_BACKFILLED));

      await ctx.app.get(SeriesUnitBackfillService).runOnce();

      const membership = async (bookId: number) => {
        const [row] = await ctx.db
          .select({ unit: schema.bookSeriesMemberships.seriesUnit, volumeIndex: schema.bookSeriesMemberships.seriesVolumeIndex })
          .from(schema.bookSeriesMemberships)
          .where(eq(schema.bookSeriesMemberships.bookId, bookId));
        return row;
      };
      expect(await membership(bare)).toEqual({ unit: 'issue', volumeIndex: '2' });
      expect(await membership(classified)).toEqual({ unit: 'chapter', volumeIndex: '3' });
      expect(await membership(noYear)).toEqual({ unit: null, volumeIndex: null });
    });
  });

  describe('numbers between two whole numbers', () => {
    it('draws the list ladder in the order of the series page, and goes on to the first unread book in it', async () => {
      const decimalsLibrary = await createLibraryWithFolder(ctx, { name: `series-decimals-${randomUUID()}` });
      const name = 'Decimal Voyages';
      const seriesId = await createSeries(name);
      const book: Record<string, number> = {};
      // Seeded out of order, so neither an id nor an age gives the order away.
      for (const index of ['4', '3.10', '1', '3.2', '0.5', '3', '3.1', '2']) {
        book[index] = await seedBook(decimalsLibrary, seriesId, name, `${index}.epub`, index, null);
      }
      const special = await seedBook(decimalsLibrary, seriesId, name, 'Special.epub', null, null);
      const read = ['0.5', '1', '2', '3', '3.1'];
      await ctx.db
        .insert(schema.userBookStatus)
        .values(read.map((index) => ({ userId: admin.userId, bookId: book[index]!, status: 'read' as const, source: 'manual' as const })));

      const { items } = await seriesBooks(seriesId);
      const list = await get<SeriesPage>(`/series?size=100&libraryId=${decimalsLibrary.libraryId}`);
      const summary = list.items.find((item) => item.id === seriesId)!;

      expect(summary.volumes.map((slot) => slot.bookId)).toEqual(items.map((item) => item.id));
      expect(summary.volumes.map((slot) => (slot.index === null ? (slot.seriesIndex ?? null) : String(slot.index)))).toEqual([
        '0.5',
        '1',
        '2',
        '3',
        '3.1',
        '3.2',
        '3.10',
        '4',
        null,
      ]);
      expect(summary.volumes.at(-1)?.bookId).toBe(special);
      expect(summary).toMatchObject({ nextBookId: book['3.2'], nextIndex: '3.2', gapCount: 0, ownedVolumeCount: 9, readVolumeCount: 5 });
    });
  });

  describe('specials with neither a unit nor a number', () => {
    let specialsLibrary!: CreatedLibrary;
    let issues = 0;
    let mixedWithSpecial = 0;
    let plain = 0;
    const book: Record<string, number> = {};

    beforeAll(async () => {
      specialsLibrary = await createLibraryWithFolder(ctx, { name: `series-specials-${randomUUID()}` });
      issues = await createSeries('Little Nemo Specials');
      // The special is seeded first, so neither its id nor its age puts it last.
      book.special = await seedBook(specialsLibrary, issues, 'Little Nemo Specials', 'Specials/Christmas.cbz', null, null);
      book.v2n1 = await seedBook(specialsLibrary, issues, 'Little Nemo Specials', 'v2 001.cbz', '1', 'issue', '2');
      book.v1n1 = await seedBook(specialsLibrary, issues, 'Little Nemo Specials', 'v1 001.cbz', '1', 'issue', '1');
      book.v1n3 = await seedBook(specialsLibrary, issues, 'Little Nemo Specials', 'v1 003.cbz', '3', 'issue', '1');
      book.otherSpecial = await seedBook(specialsLibrary, issues, 'Little Nemo Specials', 'Specials/Easter.cbz', null, null);

      mixedWithSpecial = await createSeries('Berserk Specials');
      book.mixedSpecial = await seedBook(specialsLibrary, mixedWithSpecial, 'Berserk Specials', 'Specials/Guide.cbz', null, null);
      book.c80 = await seedBook(specialsLibrary, mixedWithSpecial, 'Berserk Specials', 'c080.cbz', '80', 'chapter');
      book.v1 = await seedBook(specialsLibrary, mixedWithSpecial, 'Berserk Specials', 'v01.cbz', '1', 'volume');
      book.v2 = await seedBook(specialsLibrary, mixedWithSpecial, 'Berserk Specials', 'v02.cbz', '2', 'volume');

      plain = await createSeries('Plain Specials');
      book.plainSpecial = await seedBook(specialsLibrary, plain, 'Plain Specials', 'Specials/Annual.cbz', null, null);
      book.plain1 = await seedBook(specialsLibrary, plain, 'Plain Specials', '001.cbz', '1', null);
      book.plain3 = await seedBook(specialsLibrary, plain, 'Plain Specials', '003.cbz', '3', null);
    });

    const ids = async (seriesId: number, query = '') => (await seriesBooks(seriesId, query)).items.map((item) => item.id);
    const next = async (seriesId: number, bookId: number) =>
      (await get<SeriesNextBookResponse>(`/series/${seriesId}/books/${bookId}/next?formatGroup=cbx`)).next?.bookId ?? null;

    it('lists them after every issue, every chapter and every plain number, in both directions', async () => {
      expect((await ids(issues)).slice(0, 3)).toEqual([book.v1n1, book.v1n3, book.v2n1]);
      expect((await ids(issues)).slice(3).sort((a, b) => a - b)).toEqual([book.special, book.otherSpecial]);
      expect((await ids(issues, '&order=desc')).slice(0, 3)).toEqual([book.v2n1, book.v1n3, book.v1n1]);
      expect(await ids(mixedWithSpecial)).toEqual([book.v1, book.v2, book.c80, book.mixedSpecial]);
      expect(await ids(plain)).toEqual([book.plain1, book.plain3, book.plainSpecial]);
      expect(await ids(plain, '&order=desc')).toEqual([book.plain3, book.plain1, book.plainSpecial]);
    });

    it('ends every line in them, and leads on only to another special', async () => {
      expect(await next(issues, book.v1n3!)).toBe(book.v2n1);
      expect(await next(issues, book.v2n1!)).toBe(book.special);
      expect(await next(issues, book.special!)).toBe(book.otherSpecial);
      expect(await next(issues, book.otherSpecial!)).toBeNull();
      expect(await next(mixedWithSpecial, book.v2!)).toBe(book.mixedSpecial);
      expect(await next(mixedWithSpecial, book.c80!)).toBe(book.mixedSpecial);
      expect(await next(plain, book.plain3!)).toBe(book.plainSpecial);
      expect(await next(plain, book.plainSpecial!)).toBeNull();
    });

    it('counts them with the issues of a series that has no volumes, on the page and in the list alike', async () => {
      const { seriesInfo } = await seriesBooks(issues);
      const list = await get<SeriesPage>(`/series?size=100&libraryId=${specialsLibrary.libraryId}`);
      const summary = list.items.find((item) => item.id === issues)!;

      expect(seriesInfo.unitCounts).toEqual({ volume: 0, chapter: 0, issue: 5 });
      expect(seriesInfo.ownedVolumeCount).toBe(5);
      expect(seriesInfo.chapterGapPositions).toEqual([{ index: 2, volumeIndex: '1' }]);
      expect(summary.unitCounts).toEqual({ volume: 0, chapter: 0, issue: 5 });
      expect(summary.ownedVolumeCount).toBe(5);
      expect(summary.volumes.map((slot) => `${slot.volumeIndex ?? '-'}:${slot.index ?? 'special'}`)).toEqual([
        '1:1',
        '1:2',
        '1:3',
        '2:1',
        '-:special',
        '-:special',
      ]);
      expect(summary.coverBookIds).toEqual([]);
    });

    it('keeps counting them as volumes beside real ones and in a series of plain numbers', async () => {
      expect((await seriesBooks(mixedWithSpecial)).seriesInfo.unitCounts).toEqual({ volume: 3, chapter: 1, issue: 0 });
      expect(await ids(mixedWithSpecial, '&unit=volume')).toEqual([book.v1, book.v2, book.mixedSpecial]);
      const { seriesInfo } = await seriesBooks(plain);
      expect(seriesInfo.unitCounts).toEqual({ volume: 3, chapter: 0, issue: 0 });
      expect(seriesInfo.possibleGaps).toEqual([2]);
    });

    it('shows the first issue, not the special, as the book a collapsed series opens on', async () => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/libraries/${specialsLibrary.libraryId}/books`,
        headers: authHeader(admin.accessToken),
        payload: { sort: [{ field: 'title', dir: 'asc' }], collapseSeries: true, pagination: { page: 0, size: 50 } },
      });
      expect(response.statusCode, response.body).toBeLessThan(300);
      const collapsed = (response.json() as { items: { id: number; seriesId: number | null }[] }).items;

      expect(collapsed.find((item) => item.seriesId === issues)?.id).toBe(book.v1n1);
      expect(collapsed.find((item) => item.seriesId === mixedWithSpecial)?.id).toBe(book.v1);
      expect(collapsed.find((item) => item.seriesId === plain)?.id).toBe(book.plain1);
    });
  });
});
