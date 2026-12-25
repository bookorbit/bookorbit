import { NotFoundException } from '@nestjs/common';
import { NotificationType, type BookDockMetadata } from '@bookorbit/types';

import type { BookRequestDownloadRow, BookRequestRow } from '../../../db/schema';
import type { BookDockOwnedFileExitHandler } from '../../book-dock/book-dock-events.service';
import { UploadValidatorService } from '../../upload/upload-validator.service';
import { RequestVerificationService, verifyAgainstRequest } from './request-verification.service';

type RequestSnapshot = Parameters<typeof verifyAgainstRequest>[0];

function request(overrides: Partial<RequestSnapshot> = {}): RequestSnapshot {
  return {
    title: 'Dune',
    subtitle: null,
    authors: ['Frank Herbert'],
    seriesName: null,
    seriesIndex: null,
    isbn13: null,
    ...overrides,
  } as RequestSnapshot;
}

function metadata(overrides: Partial<BookDockMetadata> = {}): BookDockMetadata {
  return { title: 'Dune', authors: ['Frank Herbert'], ...overrides } as BookDockMetadata;
}

describe('verifyAgainstRequest', () => {
  it('passes on an exact ISBN13 match without looking at anything else', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'Dune', isbn13: '978-0-441-01359-3' }),
      metadata({ title: 'Something Else Entirely', authors: ['Nobody'], isbn13: '9780441013593' }),
      null,
    );

    expect(outcome).toMatchObject({ passed: true, score: 100 });
  });

  it('falls through to title and author when the ISBNs differ, because editions differ', () => {
    const outcome = verifyAgainstRequest(request({ isbn13: '9780441013593' }), metadata({ isbn13: '9780340960196' }), null);
    expect(outcome.passed).toBe(true);
  });

  /**
   * The case the whole step exists for. The dock's own confidence score would be high here,
   * because the file and the provider agree with each other about Dune Messiah.
   */
  it('holds a sequel that merely extends the requested title', () => {
    const outcome = verifyAgainstRequest(request(), metadata({ title: 'Dune Messiah' }), null);

    expect(outcome.passed).toBe(false);
    expect(outcome.score).toBeLessThan(70);
  });

  it('passes an edition that adds a subtitle to the requested title', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'The Hobbit', authors: ['J. R. R. Tolkien'] }),
      metadata({ title: 'The Hobbit: Or There and Back Again', authors: ['J. R. R. Tolkien'] }),
      null,
    );

    expect(outcome.passed).toBe(true);
  });

  it('tolerates an author written surname-first', () => {
    const outcome = verifyAgainstRequest(request(), metadata({ authors: ['Herbert, Frank'] }), null);
    expect(outcome.passed).toBe(true);
  });

  it('holds a right-title wrong-author file however well the title scores', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'It', authors: ['Stephen King'] }),
      metadata({ title: 'It', authors: ['Alexa Chung'] }),
      null,
    );

    expect(outcome.passed).toBe(false);
    expect(outcome.reason).toContain('Alexa Chung');
  });

  it('holds an unrelated book', () => {
    const outcome = verifyAgainstRequest(request(), metadata({ title: 'Neuromancer', authors: ['William Gibson'] }), null);
    expect(outcome).toMatchObject({ passed: false, score: 0 });
  });

  it('falls back to embedded metadata when the provider fetch produced nothing', () => {
    const outcome = verifyAgainstRequest(request(), null, metadata());
    expect(outcome.passed).toBe(true);
  });

  it('holds a file with no readable title rather than guessing', () => {
    const outcome = verifyAgainstRequest(request(), metadata({ title: undefined }), null);
    expect(outcome).toMatchObject({ passed: false, score: 0 });
  });

  it('scores on title alone when the imported file names no author', () => {
    const outcome = verifyAgainstRequest(request(), metadata({ authors: [] }), null);
    expect(outcome).toMatchObject({ passed: true, score: 100 });
  });

  it('holds a different volume when the imported metadata states its series position', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'Example Title', authors: ['Author Name'], seriesName: 'Example Title', seriesIndex: 1 }),
      metadata({ title: 'Example Title 3', authors: ['Author Name'], seriesName: 'Example Title', seriesIndex: '3' }),
      null,
    );

    expect(outcome).toMatchObject({ passed: false, score: 0, code: 'below_threshold' });
    expect(outcome.reason).toContain('position 3 does not match requested position 1');
  });

  it('holds a different volume inferred from the imported title', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'Example Title', authors: ['Author Name'], seriesName: 'Example Title', seriesIndex: 1 }),
      metadata({ title: 'Example Title Vol. 3', authors: ['Author Name'], seriesName: null, seriesIndex: null }),
      null,
    );

    expect(outcome).toMatchObject({ passed: false, score: 0 });
  });

  it.each(['v08', 'v01-10', 'Vol. 4-10'])('does not file an ambiguous or wrong volume from the title alone (%s)', (suffix) => {
    const asked = request({ title: 'Example Title', seriesName: 'Example Title', seriesIndex: 4 });
    const outcome = verifyAgainstRequest(asked, metadata({ title: `Example Title ${suffix}` }), null, 0);
    expect(outcome).toMatchObject({ passed: false, score: 0, code: 'below_threshold' });
  });

  it('lets a specific volume in the metadata identify a file from a pack', () => {
    const asked = request({ title: 'Example Title', seriesName: 'Example Title', seriesIndex: 4 });
    const book = metadata({ title: 'Example Title v01-10', seriesName: 'Example Title', seriesIndex: '4' });
    expect(verifyAgainstRequest(asked, book, null, 0).passed).toBe(true);
    expect(verifyAgainstRequest(asked, { ...book, seriesIndex: '8' }, null, 0).passed).toBe(false);
  });

  it('keeps an unnumbered matching title eligible for normal verification', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'Example Title', authors: ['Author Name'], seriesName: 'Example Title', seriesIndex: 1 }),
      metadata({ title: 'Example Title', authors: ['Author Name'], seriesName: null, seriesIndex: null }),
      null,
    );

    expect(outcome).toMatchObject({ passed: true, score: 100 });
  });
});

/**
 * The case a title and an author cannot catch: two editions of one work agree on both. A request for
 * the third edition of a textbook that receives its first carries the same title and author, and
 * only the ISBN and the year can tell them apart.
 */
describe('verifyAgainstRequest against an older edition of the requested work', () => {
  const THIRD_EDITION_ISBN = '9781324072553';
  const FIRST_EDITION_ISBN = '9780393923599';

  function ebookRequest(overrides: Partial<RequestSnapshot> = {}): RequestSnapshot {
    return request({
      title: 'An Introduction to Moral Philosophy',
      authors: ['Jonathan Wolff'],
      mediaKind: 'ebook',
      isbn13: THIRD_EDITION_ISBN,
      publishedYear: 2025,
      ...overrides,
    });
  }

  function file(overrides: Partial<BookDockMetadata> = {}): BookDockMetadata {
    return metadata({
      title: 'An Introduction to Moral Philosophy',
      authors: ['Jonathan Wolff'],
      isbn13: FIRST_EDITION_ISBN,
      publishedYear: 2017,
      ...overrides,
    });
  }

  const yearRow = (outcome: ReturnType<typeof verifyAgainstRequest>) => outcome.rows.find((row) => row.field === 'year');

  it('holds the first edition requested as the third, however well the title and author score', () => {
    const outcome = verifyAgainstRequest(ebookRequest(), null, file());

    expect(outcome).toMatchObject({ passed: false, score: 0, code: 'edition_mismatch' });
    expect(outcome.reason).toContain('8 years before the 2025 edition');
    expect(outcome.rows.find((row) => row.field === 'isbn13')).toMatchObject({ requested: THIRD_EDITION_ISBN, verdict: 'mismatch' });
    expect(yearRow(outcome)).toEqual({ field: 'year', requested: '2025', imported: '2017', verdict: 'mismatch' });
  });

  it('holds on the gap itself and files one year short of it', () => {
    expect(verifyAgainstRequest(ebookRequest(), null, file({ publishedYear: 2022 }))).toMatchObject({ passed: false, code: 'edition_mismatch' });
    expect(verifyAgainstRequest(ebookRequest(), null, file({ publishedYear: 2023 }))).toMatchObject({ passed: true, code: 'above_threshold' });
  });

  it('reads the year from a published date when the file states no bare year', () => {
    const outcome = verifyAgainstRequest(ebookRequest(), null, file({ publishedYear: null, publishedDate: '2017-08-01' }));

    expect(outcome).toMatchObject({ passed: false, code: 'edition_mismatch' });
  });

  it('files a file that is newer than the request, which is how a first-publication year looks', () => {
    const outcome = verifyAgainstRequest(ebookRequest({ publishedYear: 1965 }), null, file({ publishedYear: 2019 }));

    expect(outcome).toMatchObject({ passed: true, code: 'above_threshold' });
    expect(yearRow(outcome)).toBeUndefined();
  });

  it('files the same edition when the epub spells the requested ISBN as an ISBN-10', () => {
    const outcome = verifyAgainstRequest(
      ebookRequest({ isbn13: '9780441013593', publishedYear: 2019 }),
      null,
      file({ isbn13: null, isbn10: '0441013597', publishedYear: 2005 }),
    );

    expect(outcome.passed).toBe(true);
  });

  it('files an audiobook, whose ISBN and date describe a recording rather than an edition of the text', () => {
    const outcome = verifyAgainstRequest(ebookRequest({ mediaKind: 'audiobook' }), null, file());

    expect(outcome.passed).toBe(true);
  });

  it('judges a request that names no edition on title and author alone', () => {
    expect(verifyAgainstRequest(ebookRequest({ isbn13: null }), null, file()).passed).toBe(true);
    expect(verifyAgainstRequest(ebookRequest({ publishedYear: null }), null, file()).passed).toBe(true);
  });

  it('judges a file that states no ISBN or no year of its own on title and author alone', () => {
    expect(verifyAgainstRequest(ebookRequest(), null, file({ isbn13: null })).passed).toBe(true);
    expect(verifyAgainstRequest(ebookRequest(), null, file({ publishedYear: null })).passed).toBe(true);
  });

  it('does not let a provider match convict a file whose own metadata says nothing', () => {
    const guess = metadata({
      title: 'An Introduction to Moral Philosophy',
      authors: ['Jonathan Wolff'],
      isbn13: FIRST_EDITION_ISBN,
      publishedYear: 2017,
    });
    const outcome = verifyAgainstRequest(
      ebookRequest(),
      guess,
      metadata({ title: 'An Introduction to Moral Philosophy', authors: ['Jonathan Wolff'] }),
    );

    expect(outcome.passed).toBe(true);
  });

  it('files a file whose own ISBN is foreign when the provider matched it to the requested edition', () => {
    const matched = metadata({
      title: 'An Introduction to Moral Philosophy',
      authors: ['Jonathan Wolff'],
      isbn13: THIRD_EDITION_ISBN,
      publishedYear: 2025,
    });

    expect(verifyAgainstRequest(ebookRequest(), matched, file()).passed).toBe(true);
  });

  it('files a file whose own year is old when the provider places it in the requested era', () => {
    const matched = metadata({ title: 'An Introduction to Moral Philosophy', authors: ['Jonathan Wolff'], publishedYear: 2025 });

    expect(verifyAgainstRequest(ebookRequest(), matched, file()).passed).toBe(true);
  });

  it('keeps the usual reason when the title already failed, rather than renaming it an edition problem', () => {
    const outcome = verifyAgainstRequest(ebookRequest(), null, file({ title: 'A Completely Different Book' }));

    expect(outcome).toMatchObject({ passed: false, code: 'below_threshold' });
    expect(yearRow(outcome)).toBeUndefined();
  });

  it('holds the edition regardless of how low the operator sets the bar', () => {
    const outcome = verifyAgainstRequest(ebookRequest(), null, file(), 0);

    expect(outcome).toMatchObject({ passed: false, code: 'edition_mismatch' });
  });
});

/**
 * The right number depends on an instance's own trackers and metadata providers, so the operator
 * moves it. What must not move is the shape: one score, measured against whatever it was told.
 */
describe('verifyAgainstRequest with an operator-set threshold', () => {
  const sequel = (threshold?: number) => verifyAgainstRequest(request(), metadata({ title: 'Dune Messiah' }), null, threshold);

  it('files a file the default holds, once the operator lowers the bar to its score', () => {
    const held = sequel();
    expect(held.passed).toBe(false);

    expect(sequel(held.score).passed).toBe(true);
    expect(sequel(held.score + 1).passed).toBe(false);
  });

  it('holds a file the default files, once the operator raises the bar past it', () => {
    // An imported edition that abbreviates the author. Right book, imperfect agreement: exactly
    // the band an operator moves the threshold through.
    const initialled = (threshold?: number) => verifyAgainstRequest(request(), metadata({ authors: ['F. Herbert'] }), null, threshold);

    const filed = initialled();
    expect(filed.passed).toBe(true);
    expect(filed.score).toBeLessThan(100);

    const strict = initialled(filed.score + 1);
    expect(strict.passed).toBe(false);
    expect(strict.reason).toContain(`below the ${filed.score + 1}`);
  });
});

/**
 * The threshold is only worth having if the gate actually reads it, so this drives the whole
 * handler: one file, one score, two operator settings, two outcomes.
 */
describe('RequestVerificationService against the configured threshold', () => {
  function makeService(threshold: number, verificationEnabled = true, overrides: { requestSettled?: boolean; holdForReview?: boolean } = {}) {
    const events = { on: vi.fn(), onOwnedFileExit: vi.fn() };
    const dockRepo = {
      findById: vi
        .fn()
        .mockResolvedValue({ id: 100, fileName: 'dune.epub', fetchedMetadata: metadata({ authors: ['F. Herbert'] }), embeddedMetadata: null }),
    };
    const dock = { discardFile: vi.fn().mockResolvedValue(undefined) };
    const finalizeService = { finalizeManagedFile: vi.fn().mockResolvedValue({ success: true, bookId: 55 }) };
    const downloads = {
      findByBookDockFileId: vi.fn().mockResolvedValue({
        id: 11,
        requestId: 7,
        status: 'importing',
        bookDockFileId: 100,
        holdForReview: overrides.holdForReview ?? false,
      } as BookRequestDownloadRow),
      update: vi.fn().mockResolvedValue(undefined),
      updateIf: vi.fn().mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) => Promise.resolve({ id, ...patch })),
    };
    const requests = {
      findById: vi.fn().mockResolvedValue({ request: { ...request(), id: 7, targetLibraryId: 2, targetFolderId: 3 } }),
      update: vi.fn().mockResolvedValue(undefined),
      updateIf: vi
        .fn()
        .mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) =>
          Promise.resolve(overrides.requestSettled ? undefined : { id, ...patch }),
        ),
      findFirstFolderId: vi.fn().mockResolvedValue(3),
    };
    const fulfillment = { failDownload: vi.fn().mockResolvedValue(undefined), holdForReview: vi.fn().mockResolvedValue(undefined) };
    const notifier = {
      notifyApprovers: vi.fn().mockResolvedValue(undefined),
      notifyInterested: vi.fn().mockResolvedValue(undefined),
      notifyResponsible: vi.fn().mockResolvedValue(undefined),
      notifyBookAvailable: vi.fn().mockResolvedValue(undefined),
    };
    const gateway = { emitChanged: vi.fn() };
    const settings = { get: vi.fn().mockResolvedValue({ verificationEnabled, verificationThreshold: threshold }) };
    const companions = { resolveJoin: vi.fn().mockResolvedValue(null), handOn: vi.fn().mockResolvedValue(false) };

    const service = new RequestVerificationService(
      events as never,
      dockRepo as never,
      dock as never,
      finalizeService as never,
      downloads as never,
      requests as never,
      fulfillment as never,
      notifier as never,
      gateway as never,
      settings as never,
      companions as never,
      {} as never,
      new UploadValidatorService(),
    );

    service.onModuleInit();
    const listener = events.on.mock.calls[0][1] as (fileId: number) => void;
    const ingest = async () => {
      listener(100);
      await new Promise((resolve) => setImmediate(resolve));
    };

    return { ingest, finalizeService, downloads, requests, notifier, fulfillment };
  }

  it('files the book when its score clears the configured threshold', async () => {
    const { ingest, finalizeService, requests } = makeService(70);

    await ingest();

    expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
    expect(requests.updateIf).toHaveBeenCalledWith(
      7,
      expect.arrayContaining(['importing']),
      expect.objectContaining({ status: 'available', matchedBookId: 55 }),
    );
  });

  /**
   * Scoring an import and handing it to the Book Dock takes long enough for somebody to cancel the
   * request underneath it. The two finalize writes used to be the only unconditional ones in the
   * pipeline, so a cancellation landing there was silently undone and the requester was told their
   * book had arrived.
   */
  it('leaves a request somebody settled while the import was being filed alone', async () => {
    const { ingest, requests, downloads, notifier } = makeService(50, true, { requestSettled: true });

    await ingest();

    expect(requests.updateIf).toHaveBeenCalledWith(7, expect.arrayContaining(['importing']), expect.objectContaining({ status: 'available' }));
    expect(requests.update).not.toHaveBeenCalled();
    // The bytes did become a book, so the attempt is settled rather than left for the resume sweep.
    expect(downloads.updateIf).toHaveBeenCalledWith(11, expect.anything(), expect.objectContaining({ status: 'imported' }));
    expect(notifier.notifyBookAvailable).not.toHaveBeenCalled();
  });

  it('holds the same book in the dock once the operator raises the threshold past it', async () => {
    const { ingest, finalizeService, fulfillment } = makeService(95);

    await ingest();

    expect(finalizeService.finalizeManagedFile).not.toHaveBeenCalled();
    expect(fulfillment.holdForReview).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 7 }), expect.stringContaining('scored'), {
      notice: { reviewCode: expect.any(String) },
    });
  });

  /**
   * Turning the check off is the operator saying they would rather have the book than the guard.
   * The threshold it would have failed stays stored and untouched, so switching back restores the
   * number they tuned rather than a default.
   */
  it('files a book that would have been held when checking is switched off', async () => {
    const { ingest, finalizeService, requests, fulfillment } = makeService(95, false);

    await ingest();

    expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
    expect(requests.updateIf).toHaveBeenCalledWith(
      7,
      expect.arrayContaining(['importing']),
      expect.objectContaining({ status: 'available', matchedBookId: 55 }),
    );
    expect(fulfillment.holdForReview).not.toHaveBeenCalled();
  });

  it('holds a passing import when the person who sent it asked to look first', async () => {
    const { ingest, finalizeService, fulfillment } = makeService(70, true, { holdForReview: true });

    await ingest();

    expect(finalizeService.finalizeManagedFile).not.toHaveBeenCalled();
    expect(fulfillment.holdForReview).toHaveBeenCalledWith(
      expect.objectContaining({ id: 11 }),
      expect.objectContaining({ id: 7 }),
      expect.stringContaining('reviewed'),
      { notice: { reviewCode: 'held_on_request' } },
    );
  });

  it('holds an import the sender asked to review even with checking switched off', async () => {
    const { ingest, finalizeService, fulfillment } = makeService(70, false, { holdForReview: true });

    await ingest();

    expect(finalizeService.finalizeManagedFile).not.toHaveBeenCalled();
    expect(fulfillment.holdForReview).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 7 }),
      expect.stringContaining('reviewed'),
      { notice: { reviewCode: 'held_on_request' } },
    );
  });

  it('holds a failing import for its score rather than for the request to look', async () => {
    const { ingest, fulfillment } = makeService(95, true, { holdForReview: true });

    await ingest();

    expect(fulfillment.holdForReview).toHaveBeenCalledTimes(1);
    expect(fulfillment.holdForReview).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 7 }), expect.stringContaining('scored'), {
      notice: { reviewCode: expect.any(String) },
    });
  });
});

/**
 * The drawer renders these rows verbatim, so a shortfall has to be attributable: an approver
 * deciding whether to file a 65 anyway needs to see which field lost the points.
 */
describe('verifyAgainstRequest comparison rows', () => {
  const rowFor = (outcome: ReturnType<typeof verifyAgainstRequest>, field: string) => outcome.rows.find((row) => row.field === field)!;

  it('blames the title and clears the author when only the title drifted', () => {
    const outcome = verifyAgainstRequest(
      request({ title: 'Fablehaven', authors: ['Brandon Mull'] }),
      metadata({ title: 'Fablehaven, Book 1 (Unabridged)', authors: ['Brandon Mull'] }),
      null,
    );

    expect(outcome.passed).toBe(false);
    expect(outcome.code).toBe('below_threshold');
    expect(rowFor(outcome, 'title')).toMatchObject({
      requested: 'Fablehaven',
      imported: 'Fablehaven, Book 1 (Unabridged)',
      verdict: 'mismatch',
    });
    expect(rowFor(outcome, 'authors')).toMatchObject({ verdict: 'match' });
  });

  it('reports a field neither side carries as uncompared rather than as a mismatch', () => {
    const outcome = verifyAgainstRequest(request(), metadata(), null);
    expect(rowFor(outcome, 'isbn13')).toMatchObject({ requested: null, imported: null, verdict: 'unknown' });
  });

  it('reports an ISBN only one side carries as uncompared, because it cost nothing', () => {
    const outcome = verifyAgainstRequest(request({ isbn13: '9780441013593' }), metadata(), null);
    expect(rowFor(outcome, 'isbn13')).toMatchObject({ requested: '9780441013593', imported: null, verdict: 'unknown' });
  });

  it('carries the rows through the ISBN shortcut, which returns before anything is compared', () => {
    const outcome = verifyAgainstRequest(request({ isbn13: '9780441013593' }), metadata({ isbn13: '9780441013593' }), null);

    expect(outcome.code).toBe('isbn_match');
    expect(outcome.rows.map((row) => row.field)).toEqual(['title', 'authors', 'isbn13']);
    expect(rowFor(outcome, 'isbn13').verdict).toBe('match');
  });

  it('names the subtitle in the requested title, since that is what was scored against', () => {
    const outcome = verifyAgainstRequest(request({ title: 'Dune', subtitle: 'Book One' }), metadata(), null);
    expect(rowFor(outcome, 'title').requested).toBe('Dune: Book One');
  });
});

describe('RequestVerificationService review surface', () => {
  const heldRequest = {
    ...request(),
    id: 7,
    status: 'needs_review',
    bookDockFileId: 100,
    targetLibraryId: 2,
    targetFolderId: 3,
    targetBookId: null,
    companionRequestId: null,
    selfServe: false,
  };

  function makeService(
    overrides: {
      dockRow?: Record<string, unknown>;
      unitFiles?: Array<Record<string, unknown>>;
      requestRow?: Record<string, unknown>;
      downloadRow?: Record<string, unknown>;
      firstFolderId?: number | null;
      /** The folder the instance default names inside the request's library, when it names one. */
      defaultFolderId?: number | null;
      finalizeResult?: Record<string, unknown>;
      threshold?: number;
      verificationEnabled?: boolean;
    } = {},
  ) {
    const dockRepo = {
      findById: vi.fn().mockResolvedValue(
        overrides.dockRow ?? {
          id: 100,
          fileName: 'dune.epub',
          fileSize: 1024,
          format: 'epub',
          unitDirectory: null,
          fetchedMetadata: metadata({ title: 'Dune Messiah' }),
          embeddedMetadata: null,
        },
      ),
      findUnitFiles: vi.fn().mockResolvedValue(overrides.unitFiles ?? []),
      findLibraryFormats: vi.fn(),
    };
    const dock = { discardFile: vi.fn().mockResolvedValue(undefined) };
    const finalizeService = {
      finalizeManagedFile: vi.fn().mockResolvedValue(overrides.finalizeResult ?? { success: true, bookId: 55 }),
    };
    const downloadRow = { id: 11, requestId: 7, status: 'needs_review', bookDockFileId: 100, ...overrides.downloadRow } as BookRequestDownloadRow;
    const downloads = {
      findByBookDockFileId: vi.fn().mockResolvedValue(downloadRow),
      findLatestForRequests: vi.fn().mockResolvedValue(new Map([[7, { download: downloadRow, downloadClientName: null }]])),
      update: vi.fn().mockResolvedValue(undefined),
      updateIf: vi.fn().mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) => Promise.resolve({ id, ...patch })),
    };
    const requests = {
      findById: vi.fn().mockResolvedValue({ request: { ...heldRequest, ...overrides.requestRow } }),
      update: vi.fn().mockResolvedValue(undefined),
      updateIf: vi.fn().mockImplementation((id: number, _expected: unknown, patch: Record<string, unknown>) => Promise.resolve({ id, ...patch })),
      findFirstFolderId: vi.fn().mockResolvedValue(overrides.firstFolderId === undefined ? 3 : overrides.firstFolderId),
    };
    const fulfillment = { failDownload: vi.fn().mockResolvedValue(undefined), holdForReview: vi.fn().mockResolvedValue(undefined) };
    const notifier = {
      notifyApprovers: vi.fn().mockResolvedValue(undefined),
      notifyInterested: vi.fn().mockResolvedValue(undefined),
      notifyResponsible: vi.fn().mockResolvedValue(undefined),
      notifyBookAvailable: vi.fn().mockResolvedValue(undefined),
    };
    const gateway = { emitChanged: vi.fn() };
    const settings = {
      get: vi.fn().mockResolvedValue({
        verificationEnabled: overrides.verificationEnabled ?? true,
        verificationThreshold: overrides.threshold ?? 70,
      }),
      resolveDestinationFor: vi.fn(),
      defaultFolderIn: vi.fn().mockResolvedValue(overrides.defaultFolderId ?? null),
    };
    const companions = { resolveJoin: vi.fn().mockResolvedValue(null), handOn: vi.fn().mockResolvedValue(false) };
    const libraryService = { findUserIdsWithAccess: vi.fn().mockResolvedValue(new Set()) };

    const service = new RequestVerificationService(
      { on: vi.fn() } as never,
      dockRepo as never,
      dock as never,
      finalizeService as never,
      downloads as never,
      requests as never,
      fulfillment as never,
      notifier as never,
      gateway as never,
      settings as never,
      companions as never,
      libraryService as never,
      new UploadValidatorService(),
    );

    return { service, dock, dockRepo, finalizeService, downloads, requests, notifier, gateway, fulfillment, companions, settings, libraryService };
  }

  it('describes a loose single file from the anchor row, which already describes it fully', async () => {
    const { service } = makeService();

    const review = await service.getReview(7);

    expect(review.files).toEqual([{ fileName: 'dune.epub', fileSize: 1024, format: 'epub', role: 'content' }]);
    expect(review.totalSizeBytes).toBe(1024);
    expect(review.bookDockFileId).toBe(100);
  });

  it('lists every file of a multi-file unit and totals only the sizes it knows', async () => {
    const { service } = makeService({
      dockRow: {
        id: 100,
        fileName: 'part-01.m4b',
        fileSize: 400,
        format: 'm4b',
        unitDirectory: '/dock/dune',
        fetchedMetadata: metadata(),
        embeddedMetadata: null,
      },
      unitFiles: [
        { fileName: 'part-01.m4b', fileSize: 400, format: 'm4b', role: 'content' },
        { fileName: 'part-02.m4b', fileSize: 600, format: 'm4b', role: 'content' },
        { fileName: 'cover.jpg', fileSize: null, format: 'jpg', role: 'cover' },
      ],
    });

    const review = await service.getReview(7);

    expect(review.files).toHaveLength(3);
    expect(review.files[2]).toMatchObject({ fileName: 'cover.jpg', role: 'cover' });
    expect(review.totalSizeBytes).toBe(1000);
  });

  /** Never exposed: a dock path is a server path, and the review is the one new read of that row. */
  it('reports file names without the absolute paths they came from', async () => {
    const { service } = makeService({
      dockRow: {
        id: 100,
        fileName: 'dune.epub',
        fileSize: 1024,
        format: 'epub',
        absolutePath: '/srv/book-dock/dune.epub',
        unitDirectory: '/srv/book-dock/dune',
        fetchedMetadata: metadata(),
        embeddedMetadata: null,
      },
      unitFiles: [{ fileName: 'dune.epub', fileSize: 1024, format: 'epub', role: 'content', absolutePath: '/srv/book-dock/dune/dune.epub' }],
    });

    const review = await service.getReview(7);

    expect(JSON.stringify(review)).not.toContain('/srv/book-dock');
  });

  /**
   * The whole reason the score is recomputed instead of replayed: an approver who corrects the
   * metadata in the dock and comes back must see the corrected number, not the one that held it.
   */
  it('scores against the dock entry as it stands now, not as it stood when it was held', async () => {
    const stale = await makeService().service.getReview(7);
    expect(stale.verification).toMatchObject({ passed: false, reason: 'below_threshold' });

    const corrected = await makeService({
      dockRow: {
        id: 100,
        fileName: 'dune.epub',
        fileSize: 1024,
        format: 'epub',
        unitDirectory: null,
        fetchedMetadata: metadata(),
        embeddedMetadata: null,
      },
    }).service.getReview(7);

    expect(corrected.verification).toMatchObject({ passed: true, score: 100 });
  });

  it('reports the operator threshold alongside the score, so the drawer needs no second read', async () => {
    const { service } = makeService({ threshold: 85 });
    expect((await service.getReview(7)).verification?.threshold).toBe(85);
  });

  it('offers no verification when the operator has switched import checking off', async () => {
    const { service } = makeService({ verificationEnabled: false });
    expect((await service.getReview(7)).verification).toBeNull();
  });

  it('falls back to the library first folder when the request never named one', async () => {
    const { service } = makeService({ requestRow: { targetFolderId: null } });
    expect((await service.getReview(7)).canFile).toBe(true);
  });

  it('reports that it cannot be filed when there is no folder anywhere to file it into', async () => {
    const { service } = makeService({ requestRow: { targetFolderId: null, targetLibraryId: null }, firstFolderId: null });
    expect((await service.getReview(7)).canFile).toBe(false);
  });

  /**
   * Both columns pointing at the entry are `on delete set null`, so filing or discarding it by
   * hand empties them together and the hold outlives its file. Found in the dev database.
   */
  it('reports a dock entry that has been removed instead of refusing to answer', async () => {
    const { service } = makeService({ requestRow: { bookDockFileId: null }, downloadRow: { bookDockFileId: null } });

    const review = await service.getReview(7);

    expect(review).toMatchObject({ bookDockFileId: null, verification: null, files: [], canFile: false });
  });

  it('says whether the sender asked for the review, and links the release it came from', async () => {
    const { service } = makeService({ downloadRow: { holdForReview: true, releaseInfoUrl: 'https://tracker.example.com/details/1' } });

    expect(await service.getReview(7)).toMatchObject({ heldOnRequest: true, releaseInfoUrl: 'https://tracker.example.com/details/1' });
  });

  it('keeps the release link once the dock entry is gone, since the source still describes it', async () => {
    const { service } = makeService({
      requestRow: { bookDockFileId: null },
      downloadRow: { bookDockFileId: null, releaseInfoUrl: 'https://tracker.example.com/details/1' },
    });

    expect(await service.getReview(7)).toMatchObject({
      bookDockFileId: null,
      releaseInfoUrl: 'https://tracker.example.com/details/1',
      edition: null,
      hasCover: false,
    });
  });

  /** A provider match is itself a guess at the edition, which is what these facts exist to check. */
  it("states the edition from the file's own metadata, never from the provider match", async () => {
    const { service } = makeService({
      dockRow: {
        id: 100,
        fileName: 'dune.m4b',
        fileSize: 1024,
        format: 'm4b',
        unitDirectory: null,
        coverPath: '/data/dock/covers/100.jpg',
        fetchedMetadata: metadata({ publisher: 'Provider Press', pageCount: 900 }),
        embeddedMetadata: {
          publisher: ' Macmillan Audio ',
          publishedYear: 2007,
          language: 'en',
          narrators: ['Scott Brick', ' '],
          durationSeconds: 75_600,
          abridged: false,
          chapters: [{ title: 'One' }, { title: 'Two' }],
        },
      },
    });

    const review = await service.getReview(7);

    expect(review.edition).toEqual({
      publisher: 'Macmillan Audio',
      publishedDate: '2007',
      language: 'en',
      pageCount: null,
      isbn10: null,
      narrators: ['Scott Brick'],
      durationSeconds: 75_600,
      abridged: false,
      chapterCount: 2,
    });
    expect(review.hasCover).toBe(true);
  });

  it('reports no edition for a file that states none of it', async () => {
    const { service } = makeService();

    expect(await service.getReview(7)).toMatchObject({ edition: null, hasCover: false, heldOnRequest: false, releaseInfoUrl: null });
  });

  it('answers no cover for a held import without one', async () => {
    const { service } = makeService();

    await expect(service.getReviewCoverPath(7)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('finds the entry through the attempt when only the request lost its pointer', async () => {
    const { service } = makeService({ requestRow: { bookDockFileId: null } });
    expect((await service.getReview(7)).bookDockFileId).toBe(100);
  });

  it('refuses to file a request whose dock entry has been removed', async () => {
    const { service, finalizeService } = makeService({ requestRow: { bookDockFileId: null }, downloadRow: { bookDockFileId: null } });

    await expect(service.fileHeldImport(7, { id: 9 } as never)).rejects.toThrow(/nothing left to file/);
    expect(finalizeService.finalizeManagedFile).not.toHaveBeenCalled();
  });

  it('refuses to review a request that is not waiting on a person', async () => {
    const { service } = makeService({ requestRow: { status: 'available' } });
    await expect(service.getReview(7)).rejects.toThrow(/not waiting for review/);
  });

  it('files a held import on an approver overruling the score', async () => {
    const { service, finalizeService, requests, downloads, notifier } = makeService();

    await service.fileHeldImport(7, { id: 9 } as never);

    expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
    expect(downloads.updateIf).toHaveBeenCalledWith(11, expect.anything(), expect.objectContaining({ status: 'imported' }));
    expect(requests.updateIf).toHaveBeenCalledWith(
      7,
      expect.arrayContaining(['needs_review']),
      expect.objectContaining({ status: 'available', matchedBookId: 55, statusReason: null }),
    );
    expect(notifier.notifyBookAvailable).toHaveBeenCalled();
  });

  describe('a request that names a library but no folder', () => {
    it("files into the instance default's folder when the library is the default one", async () => {
      const { service, finalizeService, settings, requests } = makeService({
        requestRow: { targetFolderId: null, mediaKind: 'ebook' },
        defaultFolderId: 21,
      });

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(settings.defaultFolderIn).toHaveBeenCalledWith('ebook', 2);
      expect(requests.findFirstFolderId).not.toHaveBeenCalled();
      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 21 });
    });

    it('files into the first folder of a library the instance has no default for', async () => {
      const { service, finalizeService, requests, settings } = makeService({
        requestRow: { targetFolderId: null, mediaKind: 'ebook' },
        defaultFolderId: null,
      });

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(settings.defaultFolderIn).toHaveBeenCalledWith('ebook', 2);
      expect(requests.findFirstFolderId).toHaveBeenCalledWith(2);
      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
    });

    it('never replaces a folder the request already carries', async () => {
      const { service, finalizeService, settings } = makeService({ requestRow: { mediaKind: 'ebook' }, defaultFolderId: 21 });

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(settings.defaultFolderIn).not.toHaveBeenCalled();
      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
    });

    it('reads the default of the request own medium', async () => {
      const { service, settings } = makeService({ requestRow: { targetFolderId: null, mediaKind: 'audiobook' }, defaultFolderId: 21 });

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(settings.defaultFolderIn).toHaveBeenCalledWith('audiobook', 2);
    });

    it('goes straight to the first folder for a retired medium, which has no default', async () => {
      const { service, finalizeService, settings } = makeService({ requestRow: { targetFolderId: null, mediaKind: 'comic' }, defaultFolderId: 21 });

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(settings.defaultFolderIn).not.toHaveBeenCalled();
      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
    });
  });

  it("files a half of a pair into the book it joins, in that book's own library and folder", async () => {
    const { service, finalizeService, companions } = makeService();
    const join = { libraryId: 8, folderId: 9, joinBook: { bookId: 42, folderPath: '/lib/Dune' } };
    companions.resolveJoin.mockResolvedValue(join);

    await service.fileHeldImport(7, { id: 9 } as never);

    expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 8, folderId: 9, joinBook: join.joinBook });
  });

  describe('a held audiobook pinned to an ebook', () => {
    function pinnedImport(requestRow: Record<string, unknown> = {}) {
      const fixture = makeService({
        requestRow: { mediaKind: 'audiobook', targetBookId: 42, ...requestRow },
        dockRow: { id: 100, fileName: 'dune.mp3' },
      });
      fixture.dockRepo.findLibraryFormats.mockImplementation((id: number) =>
        Promise.resolve({ allowedFormats: id === 2 ? ['epub', 'm4b'] : ['mp3'] }),
      );
      fixture.settings.resolveDestinationFor.mockResolvedValue({ libraryId: 8, folderId: 9 });
      return fixture;
    }

    it('files to the audiobook default and clears the obsolete join after a successful retry', async () => {
      const { service, finalizeService, requests, settings } = pinnedImport();

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(settings.resolveDestinationFor).toHaveBeenCalledWith('audiobook');
      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 8, folderId: 9 });
      expect(requests.updateIf).toHaveBeenCalledWith(
        7,
        expect.any(Array),
        expect.objectContaining({ status: 'available', targetBookId: null, targetLibraryId: 8, targetFolderId: 9 }),
      );
    });

    it('keeps a compatible destination already chosen at approval', async () => {
      const { service, finalizeService, settings } = pinnedImport({ targetLibraryId: 5, targetFolderId: 6 });

      await service.fileHeldImport(7, { id: 9 } as never);

      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 5, folderId: 6 });
      expect(settings.resolveDestinationFor).not.toHaveBeenCalled();
    });

    it.each([
      { name: 'the default also excludes MP3', defaultFormats: ['m4b'], selfServe: false },
      { name: 'the self-fulfiller cannot reach the default', defaultFormats: ['mp3'], selfServe: true },
    ])('keeps the original filing error when $name', async ({ defaultFormats, selfServe }) => {
      const { service, dockRepo, finalizeService, libraryService, requests } = pinnedImport({ selfServe, userId: 4, fulfillerUserId: 12 });
      dockRepo.findLibraryFormats.mockImplementation((id: number) =>
        Promise.resolve({ allowedFormats: id === 2 ? ['epub', 'm4b'] : defaultFormats }),
      );
      finalizeService.finalizeManagedFile.mockResolvedValue({ success: false, message: 'This library does not allow .mp3 files' });

      await expect(service.fileHeldImport(7, { id: 9 } as never)).rejects.toThrow('This library does not allow .mp3 files');

      expect(finalizeService.finalizeManagedFile).toHaveBeenCalledWith(100, { libraryId: 2, folderId: 3 });
      expect(requests.updateIf).not.toHaveBeenCalled();
      if (selfServe) expect(libraryService.findUserIdsWithAccess).toHaveBeenCalledWith(8, [12]);
    });
  });

  it('hands the book that landed on to the other half of the pair', async () => {
    const { service, companions } = makeService();

    await service.fileHeldImport(7, { id: 9 } as never);

    expect(companions.handOn).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), 55);
  });

  /**
   * Filed side by side, each half would find the other not yet landed and both would become books
   * of their own. The second has to start only once the first has finished.
   */
  it('files the two halves of a pair one after the other rather than side by side', async () => {
    const { service, dockRepo, finalizeService, requests, downloads } = makeService();
    dockRepo.findById.mockImplementation((id: number) => Promise.resolve({ id, fileName: id === 100 ? 'dune.epub' : 'dune.mp3' }));
    const halves = new Map([
      [7, { ...heldRequest, id: 7, companionRequestId: 8, bookDockFileId: 100 }],
      [8, { ...heldRequest, id: 8, mediaKind: 'audiobook', companionRequestId: 7, bookDockFileId: 101 }],
    ]);
    requests.findById.mockImplementation((id: number) => Promise.resolve({ request: halves.get(id) }));
    downloads.findLatestForRequests.mockImplementation((ids: number[]) =>
      Promise.resolve(new Map(ids.map((id) => [id, { download: { id: id + 100, requestId: id, status: 'needs_review', bookDockFileId: null } }]))),
    );

    let releaseFirst!: () => void;
    finalizeService.finalizeManagedFile
      .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = () => resolve({ success: true, bookId: 55 }))))
      .mockResolvedValueOnce({ success: true, bookId: 55 });

    const first = service.fileHeldImport(7, { id: 9 } as never);
    const second = service.fileHeldImport(8, { id: 9 } as never);
    await vi.waitFor(() => expect(finalizeService.finalizeManagedFile).toHaveBeenCalledTimes(1));
    // Give the second half every chance to jump the queue before the first is let go.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(finalizeService.finalizeManagedFile).toHaveBeenCalledTimes(1);

    releaseFirst();
    await Promise.all([first, second]);
    expect(finalizeService.finalizeManagedFile).toHaveBeenCalledTimes(2);
    expect(finalizeService.finalizeManagedFile.mock.calls.map(([fileId]) => fileId)).toEqual([100, 101]);
  });

  /** A failure here is the approver's to see, not another silent hold they have to come back to. */
  it('throws the dock message back at the approver instead of holding the import again', async () => {
    const { service, fulfillment } = makeService({ finalizeResult: { success: false, message: 'a book with that path already exists' } });

    await expect(service.fileHeldImport(7, { id: 9 } as never)).rejects.toThrow(/already exists/);
    expect(fulfillment.holdForReview).not.toHaveBeenCalled();
  });

  it('refuses to file a request that is not held', async () => {
    const { service, finalizeService } = makeService({ requestRow: { status: 'downloading' } });

    await expect(service.fileHeldImport(7, { id: 9 } as never)).rejects.toThrow(/not waiting for review/);
    expect(finalizeService.finalizeManagedFile).not.toHaveBeenCalled();
  });

  it('discards a held import without requiring separate Book Dock permission', async () => {
    const { service, dock, requests, downloads, notifier, gateway } = makeService();

    await service.discardHeldImport(7, { id: 9, isSuperuser: false, permissions: [] } as never);

    expect(requests.updateIf).toHaveBeenCalledWith(7, ['needs_review'], expect.objectContaining({ status: 'failed' }));
    expect(downloads.updateIf).toHaveBeenCalledWith(11, ['needs_review'], expect.objectContaining({ status: 'failed', failureCode: 'discarded' }));
    expect(dock.discardFile).toHaveBeenCalledWith(100, 9, true);
    expect(notifier.notifyResponsible).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7 }),
      NotificationType.BookRequestFailed,
      expect.objectContaining({ actionUrl: '/requests/7?tab=all', meta: expect.objectContaining({ requestId: 7, downloadId: 11, dockFileId: 100 }) }),
    );
    expect(gateway.emitChanged).toHaveBeenCalledOnce();
  });

  it('does not delete the dock entry when the download is no longer held', async () => {
    const { service, dock, requests, downloads, gateway } = makeService();
    downloads.updateIf.mockResolvedValueOnce(undefined);

    await expect(service.discardHeldImport(7, { id: 9 } as never)).rejects.toThrow(/no longer waiting for review/);

    expect(requests.updateIf).toHaveBeenLastCalledWith(7, ['failed'], expect.objectContaining({ status: 'needs_review' }));
    expect(dock.discardFile).not.toHaveBeenCalled();
    expect(gateway.emitChanged).not.toHaveBeenCalled();
  });

  it('restores the held state when deleting the dock files fails', async () => {
    const { service, dock, requests, downloads, gateway } = makeService();
    dock.discardFile.mockRejectedValueOnce(new Error('disk is read-only'));

    await expect(service.discardHeldImport(7, { id: 9, isSuperuser: false, permissions: [] } as never)).rejects.toThrow(
      /held import could not be discarded/i,
    );

    expect(requests.updateIf).toHaveBeenLastCalledWith(7, ['failed'], expect.objectContaining({ status: 'needs_review' }));
    expect(downloads.updateIf).toHaveBeenLastCalledWith(11, ['failed'], expect.objectContaining({ status: 'needs_review' }));
    expect(gateway.emitChanged).not.toHaveBeenCalled();
  });
});

/**
 * A person can answer a hold in the Book Dock instead of on the request. The request waits on that
 * file, so it has to settle the way the request's own File or Discard would, rather than sit in
 * review over a file that is gone.
 */
describe('RequestVerificationService when a held file leaves the Book Dock', () => {
  const heldRequest = {
    ...request(),
    id: 7,
    status: 'needs_review',
    bookDockFileId: 100,
    companionRequestId: null,
    selfServe: true,
  } as BookRequestRow;
  const heldDownload = { id: 11, requestId: 7, status: 'needs_review', bookDockFileId: 100 } as BookRequestDownloadRow;
  const settledAs = (id: number, _expected: unknown, patch: Record<string, unknown>) => Promise.resolve({ id, ...patch });

  function makeService(held = [{ fileId: 100, download: heldDownload, request: heldRequest }]) {
    const events = { on: vi.fn(), onOwnedFileExit: vi.fn() };
    const downloads = { findHeldOverDockFiles: vi.fn().mockResolvedValue(held), updateIf: vi.fn().mockImplementation(settledAs) };
    const requests = { updateIf: vi.fn().mockImplementation(settledAs) };
    const notifier = { notifyResponsible: vi.fn().mockResolvedValue(undefined), notifyBookAvailable: vi.fn().mockResolvedValue(undefined) };
    const gateway = { emitChanged: vi.fn() };
    const companions = { handOn: vi.fn().mockResolvedValue(false) };

    const service = new RequestVerificationService(
      events as never,
      {} as never,
      {} as never,
      {} as never,
      downloads as never,
      requests as never,
      {} as never,
      notifier as never,
      gateway as never,
      {} as never,
      companions as never,
      {} as never,
      new UploadValidatorService(),
    );
    service.onModuleInit();
    const handler = events.onOwnedFileExit.mock.calls[0]![0] as BookDockOwnedFileExitHandler;

    return { handler, downloads, requests, notifier, gateway, companions };
  }

  it('reads the holds before the dock acts, for the files it was given', async () => {
    const { handler, downloads, requests } = makeService();

    await handler([100, 101]);

    expect(downloads.findHeldOverDockFiles).toHaveBeenCalledExactlyOnceWith([100, 101]);
    expect(requests.updateIf).not.toHaveBeenCalled();
  });

  it('makes the request available with the book its held file was filed into', async () => {
    const { handler, downloads, requests, notifier, gateway, companions } = makeService();

    const reportExit = await handler([100]);
    await reportExit(100, { kind: 'filed', bookId: 55 });

    expect(requests.updateIf).toHaveBeenCalledExactlyOnceWith(7, ['needs_review'], {
      status: 'available',
      matchedBookId: 55,
      bookDockFileId: null,
      statusReason: null,
    });
    expect(downloads.updateIf).toHaveBeenCalledExactlyOnceWith(11, ['needs_review'], { status: 'imported', importedAt: expect.any(Date) });
    expect(notifier.notifyBookAvailable).toHaveBeenCalledWith(
      7,
      55,
      expect.objectContaining({ meta: expect.objectContaining({ requestId: 7, bookId: 55 }) }),
    );
    expect(companions.handOn).toHaveBeenCalledWith(heldRequest, 55);
    expect(notifier.notifyResponsible).not.toHaveBeenCalled();
    expect(gateway.emitChanged).toHaveBeenCalledOnce();
  });

  it('fails the request the way its own Discard does when the held file is discarded', async () => {
    const { handler, downloads, requests, notifier, gateway, companions } = makeService();

    const reportExit = await handler([100]);
    await reportExit(100, { kind: 'discarded' });

    expect(requests.updateIf).toHaveBeenCalledExactlyOnceWith(7, ['needs_review'], {
      status: 'failed',
      statusReason: 'The imported file was discarded during review',
      failureCode: null,
      failureMeta: null,
    });
    expect(downloads.updateIf).toHaveBeenCalledExactlyOnceWith(11, ['needs_review'], {
      status: 'failed',
      errorMessage: 'The imported file was discarded during review',
      failureCode: 'discarded',
    });
    expect(notifier.notifyResponsible).toHaveBeenCalledWith(
      heldRequest,
      NotificationType.BookRequestFailed,
      expect.objectContaining({
        title: 'Book request import discarded',
        meta: expect.objectContaining({ requestId: 7, downloadId: 11, dockFileId: 100, bookTitle: expect.any(String), discarded: true }),
      }),
    );
    expect(notifier.notifyBookAvailable).not.toHaveBeenCalled();
    expect(companions.handOn).not.toHaveBeenCalled();
    expect(gateway.emitChanged).toHaveBeenCalledOnce();
  });

  it('leaves alone a request somebody answered while the dock was working', async () => {
    const { handler, downloads, requests, notifier, gateway } = makeService();
    requests.updateIf.mockResolvedValue(undefined);

    const reportExit = await handler([100]);
    await reportExit(100, { kind: 'filed', bookId: 55 });
    await reportExit(100, { kind: 'discarded' });

    expect(requests.updateIf).toHaveBeenCalledOnce();
    expect(downloads.updateIf).not.toHaveBeenCalled();
    expect(notifier.notifyBookAvailable).not.toHaveBeenCalled();
    expect(gateway.emitChanged).not.toHaveBeenCalled();
  });

  /** The file is gone either way, so the request is not put back in review over nothing. */
  it('keeps the request settled when its attempt already moved on', async () => {
    const { handler, downloads, requests, notifier } = makeService();
    downloads.updateIf.mockResolvedValue(undefined);

    const reportExit = await handler([100]);
    await reportExit(100, { kind: 'discarded' });

    expect(requests.updateIf).toHaveBeenCalledOnce();
    expect(notifier.notifyResponsible).toHaveBeenCalledOnce();
  });

  it('touches nothing for a file no request is waiting on', async () => {
    const { handler, downloads, requests, gateway } = makeService([]);

    const reportExit = await handler([100]);
    await reportExit(100, { kind: 'filed', bookId: 55 });

    expect(requests.updateIf).not.toHaveBeenCalled();
    expect(downloads.updateIf).not.toHaveBeenCalled();
    expect(gateway.emitChanged).not.toHaveBeenCalled();
  });

  it('ignores an exit for a file it was not asked about', async () => {
    const { handler, requests } = makeService();

    const reportExit = await handler([100]);
    await reportExit(200, { kind: 'discarded' });

    expect(requests.updateIf).not.toHaveBeenCalled();
  });

  it('still refreshes the lists when telling people fails', async () => {
    const { handler, notifier, gateway } = makeService();
    notifier.notifyBookAvailable.mockRejectedValue(new Error('mail server down'));

    const reportExit = await handler([100]);

    await expect(reportExit(100, { kind: 'filed', bookId: 55 })).rejects.toThrow('mail server down');
    expect(gateway.emitChanged).toHaveBeenCalledOnce();
  });
});
