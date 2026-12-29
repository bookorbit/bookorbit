// The audio extractor reads FFPROBE_PATH as it loads, so this has to run ahead of every import below.
vi.hoisted(() => {
  const requireFromHere = process.getBuiltinModule('node:module').createRequire(__filename);
  process.env.FFPROBE_PATH ??= (requireFromHere('@ffprobe-installer/ffprobe') as { path: string }).path;
});

import { randomUUID } from 'crypto';
import { mkdir, readFile, readdir, realpath, stat, unlink, utimes, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { afterEach } from 'vitest';

import { eq, inArray } from 'drizzle-orm';
import sharp from 'sharp';
import {
  Permission,
  type AudiobookManifest,
  type AudiobookPlaybackState,
  type BookDockDiscardDuplicatesResult,
  type BookDockFile,
  type BookDockFilesPage,
  type BookDockFinalizePreviewResult,
  type BookDockFinalizeResult,
  type BookDockMetadata,
  type BookDockSummary,
  type BookDockUploadTargets,
  type LibraryDockFilingChecks,
  type UploadSessionResponse,
  type DashboardScrollerResponse,
  type LibraryDockAdminEntry,
  type LibraryDocksAdmin,
} from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { AppSettingsService } from '../src/modules/app-settings/app-settings.service';
import { BookDockFinalizeService } from '../src/modules/book-dock/book-dock-finalize.service';
import { directDownloadRoot } from '../src/modules/book-request/fulfillment/direct-download.service';
import { RequestImportService } from '../src/modules/book-request/fulfillment/request-import.service';
import { parseFb2File } from '../src/modules/metadata/lib/fb2-parser';
import { ScannerService } from '../src/modules/scanner/scanner.service';
import { waitForCondition } from './e2e/app-harness';
import { buildFb2Fixture } from './e2e/book-dock/book-dock-fixture-builder';
import { createEpubFixture, createM4bFixture, createPdfFixture } from './e2e/metadata-write/metadata-write-fixture-builder';
import {
  authHeader,
  buildMultipartBody,
  closeBookDockE2EContext,
  createLibraryWithFolder,
  createBookDockE2EContext,
  createBookDockRow,
  createUserAndLogin,
  fileExists,
  getBookDockRow,
  grantLibraryAccess,
  resetBookDockState,
  uploadBookDockFile,
  waitForBookDockStatus,
  type BookDockE2EContext,
} from './e2e/book-dock/book-dock-harness';

interface ScenarioRunResult {
  id: string;
  status: 'passed' | 'failed';
  durationMs: number;
  error?: string;
}

async function writeScenarioReport(results: ScenarioRunResult[]): Promise<void> {
  const reportDir = process.env.JUNIT_OUTPUT ? dirname(process.env.JUNIT_OUTPUT) : join(process.cwd(), '..', 'test-results', 'server');
  await mkdir(reportDir, { recursive: true });
  const reportPath = join(reportDir, 'book-dock-ingest-finalize-e2e-scenarios.json');
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        total: results.length,
        passed: results.filter((result) => result.status === 'passed').length,
        failed: results.filter((result) => result.status === 'failed').length,
        results,
      },
      null,
      2,
    ),
  );
}

describe('Book Dock ingest + finalize (e2e)', () => {
  let context!: BookDockE2EContext;
  const scenarioResults: ScenarioRunResult[] = [];
  let scenarioStartedAt = 0;

  beforeAll(async () => {
    context = await createBookDockE2EContext();
  });

  afterEach((taskContext) => {
    const result = taskContext.task.result;
    if (!result) return;

    const state = result.state === 'pass' ? 'passed' : 'failed';
    const error = result.errors?.[0]?.message;
    scenarioResults.push({
      id: taskContext.task.name,
      status: state,
      durationMs: Math.max(0, Date.now() - scenarioStartedAt),
      ...(error ? { error } : {}),
    });
  });

  afterAll(async () => {
    await writeScenarioReport(scenarioResults);
    if (context) {
      await closeBookDockE2EContext(context);
    }
  });

  beforeEach(async () => {
    scenarioStartedAt = Date.now();
    await resetBookDockState(context);
  });

  it('ingests upload, extracts metadata, and supports review editing', async () => {
    const destination = await createLibraryWithFolder(context);

    const uploadResponse = await uploadBookDockFile(context, {
      token: context.adminToken,
      fileName: 'ingest-review.fb2',
      content: buildFb2Fixture({
        title: 'Ingest Review Title',
        authors: ['Ingest Review Author'],
        description: 'Review flow',
      }),
      contentType: 'application/xml',
    });

    expect(uploadResponse.statusCode).toBe(201);
    const uploaded = uploadResponse.json() as BookDockFile;
    const ready = await waitForBookDockStatus(context, uploaded.id, ['ready']);

    expect(ready.embeddedMetadata?.title).toBe('Ingest Review Title');
    expect(ready.embeddedMetadata?.authors).toEqual(['Ingest Review Author']);
    expect(await fileExists(ready.absolutePath)).toBe(true);

    const patchResponse = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/book-dock/files/${uploaded.id}`,
      headers: authHeader(context.adminToken),
      payload: {
        selectedMetadata: {
          title: 'Edited Review Title',
          authors: ['Edited Review Author'],
          genres: ['Mystery'],
          hardcoverId: 'edited-review-book',
          hardcoverEditionId: 'edited-review-edition',
          openLibraryId: 'OL123W',
        },
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      },
    });

    expect(patchResponse.statusCode).toBe(200);
    const updated = patchResponse.json() as BookDockFile;
    expect(updated.selectedMetadata).toMatchObject({
      title: 'Edited Review Title',
      authors: ['Edited Review Author'],
      genres: ['Mystery'],
      hardcoverId: 'edited-review-book',
      hardcoverEditionId: 'edited-review-edition',
      openLibraryId: 'OL123W',
    });
    expect(updated.targetLibraryId).toBe(destination.libraryId);
    expect(updated.targetFolderId).toBe(destination.libraryFolderId);

    const summaryResponse = await context.app.inject({
      method: 'GET',
      url: '/api/v1/book-dock/summary',
      headers: authHeader(context.adminToken),
    });
    expect(summaryResponse.statusCode).toBe(200);
    expect(summaryResponse.json()).toMatchObject({ total: 1, ready: 1 });
  });

  it('saves a matched external provider link and keeps it on the filed book', async () => {
    const destination = await createLibraryWithFolder(context);
    const row = await createBookDockRow(context, {
      fileName: 'external-match.fb2',
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const headers = authHeader(context.adminToken);
    const selectedMetadata = {
      title: 'Matched title',
      externalProviderIds: { douban: '2567698' },
      externalProviderLinks: { douban: 'https://book.douban.com/subject/2567698/' },
      tags: [],
    };
    const saved = await context.app.inject({
      method: 'PATCH',
      url: `/api/v1/book-dock/files/${row.id}`,
      headers,
      payload: { selectedMetadata },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().selectedMetadata).toMatchObject(selectedMetadata);

    const filed = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers,
      payload: { fileIds: [row.id] },
    });
    expect(filed.statusCode).toBe(201);
    const result = filed.json() as BookDockFinalizeResult;
    expect(result.succeeded).toBe(1);
    const detail = await context.app.inject({ method: 'GET', url: `/api/v1/books/${result.results[0]!.bookId}`, headers });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({
      providerIds: selectedMetadata.externalProviderIds,
      providerLinks: selectedMetadata.externalProviderLinks,
    });
  });

  it('ingests pdf uploads and persists extracted cover files', async () => {
    const fixturePath = await createPdfFixture(context.fixture.rootPath, 'fixtures/book-dock-cover.pdf', 'Book Dock PDF Title');
    const pdfBytes = await readFile(fixturePath);

    const uploadResponse = await uploadBookDockFile(context, {
      token: context.adminToken,
      fileName: 'book-dock-cover.pdf',
      content: pdfBytes,
      contentType: 'application/pdf',
    });

    expect(uploadResponse.statusCode).toBe(201);
    const uploaded = uploadResponse.json() as BookDockFile;
    const ready = await waitForBookDockStatus(context, uploaded.id, ['ready']);

    expect(ready.embeddedMetadata?.title).toBe('Book Dock PDF Title');
    expect(ready.coverPath).toEqual(expect.stringContaining('.jpg'));
    expect(ready.coverPath).not.toBeNull();
    expect(await fileExists(ready.coverPath!)).toBe(true);
  });

  it('bulk set-target selectAll with status=pending includes pending, extracting, and fetching', async () => {
    const destination = await createLibraryWithFolder(context);
    const pendingRow = await createBookDockRow(context, { fileName: 'pending-target.fb2', status: 'pending' });
    const extractingRow = await createBookDockRow(context, { fileName: 'extracting-target.fb2', status: 'extracting' });
    const fetchingRow = await createBookDockRow(context, { fileName: 'fetching-target.fb2', status: 'fetching' });
    const readyRow = await createBookDockRow(context, { fileName: 'ready-target.fb2', status: 'ready' });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/set-target',
      headers: authHeader(context.adminToken),
      payload: {
        selectAll: true,
        excludedIds: [fetchingRow.id],
        status: 'pending',
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ total: 2, updated: 2, failed: 0 });

    const rows = await context.db
      .select({
        id: schema.bookDockFiles.id,
        targetLibraryId: schema.bookDockFiles.targetLibraryId,
        targetFolderId: schema.bookDockFiles.targetFolderId,
      })
      .from(schema.bookDockFiles)
      .where(inArray(schema.bookDockFiles.id, [pendingRow.id, extractingRow.id, fetchingRow.id, readyRow.id]));

    const rowById = new Map(rows.map((row) => [row.id, row]));
    expect(rowById.get(pendingRow.id)).toMatchObject({
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    expect(rowById.get(extractingRow.id)).toMatchObject({
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    expect(rowById.get(fetchingRow.id)).toMatchObject({ targetLibraryId: null, targetFolderId: null });
    expect(rowById.get(readyRow.id)).toMatchObject({ targetLibraryId: null, targetFolderId: null });
  });

  it('bulk edit and apply fetched respect filters and metadataEditedAt', async () => {
    const editableA = await createBookDockRow(context, {
      fileName: 'bulk-edit-target-a.fb2',
      selectedMetadata: { authors: ['Existing Author'] },
      fetchedMetadata: { title: 'Fetched A', authors: ['Fetched Author A'] },
    });
    const editableB = await createBookDockRow(context, {
      fileName: 'bulk-apply-edited-b.fb2',
      fetchedMetadata: { title: 'Fetched B' },
      metadataEditedAt: new Date(),
    });
    const untouched = await createBookDockRow(context, {
      fileName: 'untouched-record.fb2',
      selectedMetadata: { title: 'Untouched' },
      fetchedMetadata: { title: 'Fetched Untouched' },
    });

    const bulkEditResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/bulk-edit',
      headers: authHeader(context.adminToken),
      payload: {
        selectAll: true,
        search: 'bulk-edit-target',
        fields: {
          title: 'Bulk Edited',
          authors: ['Merged Author'],
        },
        enabledFields: ['title', 'authors'],
        mergeArrays: true,
      },
    });

    expect(bulkEditResponse.statusCode).toBe(201);
    expect(bulkEditResponse.json()).toEqual({ total: 1, updated: 1, failed: 0 });

    const applyFetchedResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/apply-fetched',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [editableA.id, editableB.id, untouched.id],
      },
    });

    expect(applyFetchedResponse.statusCode).toBe(201);
    expect(applyFetchedResponse.json()).toEqual({
      total: 3,
      applied: 2,
      skipped: 0,
      skippedEdited: 1,
    });

    const [rowA, rowB, rowUntouched] = await Promise.all([
      getBookDockRow(context, editableA.id),
      getBookDockRow(context, editableB.id),
      getBookDockRow(context, untouched.id),
    ]);

    expect(rowA?.selectedMetadata).toMatchObject({ title: 'Fetched A', authors: ['Fetched Author A'] });
    expect(rowB?.selectedMetadata ?? null).toBeNull();
    expect(rowUntouched?.selectedMetadata).toMatchObject({ title: 'Fetched Untouched' });
  });

  it('bulk discard with selectAll + search honors excluded ids and removes files', async () => {
    const removable = await createBookDockRow(context, { fileName: 'discard-me-a.fb2' });
    const excluded = await createBookDockRow(context, { fileName: 'discard-me-b.fb2' });
    const untouched = await createBookDockRow(context, { fileName: 'keep-me.fb2' });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/discard',
      headers: authHeader(context.adminToken),
      payload: {
        selectAll: true,
        search: 'discard-me',
        excludedIds: [excluded.id],
      },
    });

    expect(response.statusCode).toBe(204);
    expect(await getBookDockRow(context, removable.id)).toBeUndefined();
    expect(await getBookDockRow(context, excluded.id)).toBeDefined();
    expect(await getBookDockRow(context, untouched.id)).toBeDefined();

    expect(await fileExists(removable.absolutePath)).toBe(false);
    expect(await fileExists(excluded.absolutePath)).toBe(true);
    expect(await fileExists(untouched.absolutePath)).toBe(true);
  });

  it('runs a library dock through its life: on, arrival, rename, library deleted, moved to Unsorted', async () => {
    const suffix = randomUUID().slice(0, 8);
    const name = `Fiction ${suffix}`;
    const library = await createLibraryWithFolder(context, { name });
    const dock = await realpath(context.fixture.bookDockPath);
    const admin = authHeader(context.adminToken);
    const old = new Date(Date.now() - 120_000);

    const member = await createUserAndLogin(context, { permissions: [Permission.BookDockAccess] });
    const refused = await context.app.inject({
      method: 'PUT',
      url: `/api/v1/book-dock/docks/${library.libraryId}`,
      headers: authHeader(member.accessToken),
      payload: { enabled: true },
    });
    expect(refused.statusCode).toBe(403);

    const enabled = await context.app.inject({
      method: 'PUT',
      url: `/api/v1/book-dock/docks/${library.libraryId}`,
      headers: admin,
      payload: { enabled: true, autoFinalizeThreshold: 95 },
    });
    expect(enabled.statusCode).toBe(200);
    const entry = enabled.json() as LibraryDockAdminEntry;
    expect(entry.dock).toMatchObject({
      folderName: name,
      enabled: true,
      targetFolderId: library.libraryFolderId,
      overrides: { autoFinalizeThreshold: 95 },
    });
    expect(await readdir(join(dock, '_libraries'))).toEqual([name]);

    const arrival = join(dock, '_libraries', name, 'Arrival.fb2');
    await writeFile(arrival, buildFb2Fixture({ title: 'Dock Arrival' }));
    await utimes(arrival, old, old);
    await mkdir(join(dock, '_libraries', 'Leftovers'));
    await writeFile(join(dock, '_libraries', 'stray.fb2'), buildFb2Fixture({ title: 'Stray' }));
    const rescan = () => context.app.inject({ method: 'POST', url: '/api/v1/book-dock/rescan', headers: admin });
    expect((await rescan()).statusCode).toBe(204);
    const rows = await context.db.select().from(schema.bookDockFiles);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      absolutePath: arrival,
      dockId: entry.dock!.id,
      targetLibraryId: library.libraryId,
      targetFolderId: library.libraryFolderId,
      holdReason: null,
    });
    await waitForBookDockStatus(context, rows[0].id, ['ready']);

    const view = (await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/docks/admin', headers: admin })).json() as LibraryDocksAdmin;
    expect(view.libraries.find((item) => item.libraryId === library.libraryId)).toMatchObject({ folderPresent: true, suggestedFolderName: null });
    expect(view.unrecognisedFolders).toEqual([{ name: 'Leftovers', matchesLibraryId: null }]);
    expect(view.strayFiles).toEqual(['stray.fb2']);

    const renamed = `Novels ${suffix}`;
    const rename = await context.app.inject({
      method: 'POST',
      url: `/api/v1/book-dock/docks/${library.libraryId}/rename-folder`,
      headers: admin,
      payload: { folderName: renamed },
    });
    expect(rename.statusCode).toBe(200);
    const movedPath = join(dock, '_libraries', renamed, 'Arrival.fb2');
    expect(await fileExists(movedPath)).toBe(true);
    expect((await getBookDockRow(context, rows[0].id))?.absolutePath).toBe(movedPath);
    expect((await rescan()).statusCode).toBe(204);
    expect(await context.db.select().from(schema.bookDockFiles)).toHaveLength(1);

    const overlapPath = join(dock, 'library-inside');
    await mkdir(overlapPath);
    const overlap = await context.app.inject({
      method: 'POST',
      url: '/api/v1/libraries',
      headers: admin,
      payload: { name: `Inside ${suffix}`, icon: 'BookOpen', folders: [overlapPath] },
    });
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json()).toMatchObject({ errorCode: 'LIBRARY_FOLDER_OVERLAPS_BOOK_DOCK' });

    const deleted = await context.app.inject({ method: 'DELETE', url: `/api/v1/libraries/${library.libraryId}`, headers: admin });
    expect(deleted.statusCode).toBe(204);
    expect(await getBookDockRow(context, rows[0].id)).toMatchObject({ dockId: null, targetLibraryId: null, formerLibraryName: name });
    expect(await context.db.select().from(schema.libraryDocks)).toHaveLength(0);
    const afterDelete = (
      await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/docks/admin', headers: admin })
    ).json() as LibraryDocksAdmin;
    expect(afterDelete.unrecognisedFolders.map((folder) => folder.name).sort()).toEqual(['Leftovers', renamed].sort());

    const move = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/docks/folders/move-to-unsorted',
      headers: admin,
      payload: { folderName: renamed },
    });
    expect(move.statusCode).toBe(200);
    expect(move.json()).toEqual({ moved: 1, folderRemoved: true });
    expect((await getBookDockRow(context, rows[0].id))?.absolutePath).toBe(join(dock, 'Arrival.fb2'));
    expect(await fileExists(join(dock, 'Arrival.fb2'))).toBe(true);

    const removed = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/docks/folders/remove',
      headers: admin,
      payload: { folderName: 'Leftovers' },
    });
    expect(removed.statusCode).toBe(204);
    expect(await readdir(join(dock, '_libraries'))).toEqual(['stray.fb2']);
  });

  it('leaves files in a keep-original dock for seeding, and takes one in again only once it changes', async () => {
    const name = `Seeding ${randomUUID().slice(0, 8)}`;
    const library = await createLibraryWithFolder(context, { name });
    const dock = await realpath(context.fixture.bookDockPath);
    const admin = authHeader(context.adminToken);
    const old = new Date(Date.now() - 120_000);
    const enabled = await context.app.inject({
      method: 'PUT',
      url: `/api/v1/book-dock/docks/${library.libraryId}`,
      headers: admin,
      payload: { enabled: true, keepOriginal: true },
    });
    expect(enabled.statusCode).toBe(200);
    const dockId = (enabled.json() as LibraryDockAdminEntry).dock!.id;

    const keepPath = join(dock, '_libraries', name, 'Keep.fb2');
    const dropPath = join(dock, '_libraries', name, 'Drop.fb2');
    await writeFile(keepPath, buildFb2Fixture({ title: 'Seeding Keeper' }));
    await writeFile(dropPath, buildFb2Fixture({ title: 'Seeding Unwanted' }));
    await utimes(keepPath, old, old);
    await utimes(dropPath, old, old);
    const rescan = () => context.app.inject({ method: 'POST', url: '/api/v1/book-dock/rescan', headers: admin });
    expect((await rescan()).statusCode).toBe(204);
    const rows = await context.db.select().from(schema.bookDockFiles);
    const keep = rows.find((row) => row.absolutePath === keepPath)!;
    const drop = rows.find((row) => row.absolutePath === dropPath)!;
    await waitForBookDockStatus(context, keep.id, ['ready']);
    await waitForBookDockStatus(context, drop.id, ['ready']);

    const finalized = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: admin,
      payload: { fileIds: [keep.id] },
    });
    expect(finalized.statusCode).toBe(201);
    const result = finalized.json() as BookDockFinalizeResult;
    expect(result).toMatchObject({ succeeded: 1, failed: 0 });
    const [filed] = await context.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.bookId, result.results[0].bookId!));
    const seeding = await stat(keepPath);
    expect((await stat(filed.absolutePath)).ino).toBe(seeding.ino);
    expect(seeding.nlink).toBe(2);

    const discarded = await context.app.inject({ method: 'DELETE', url: `/api/v1/book-dock/files/${drop.id}`, headers: admin });
    expect(discarded.statusCode).toBe(204);
    expect(await fileExists(dropPath)).toBe(true);
    const kept = await context.db.select().from(schema.bookDockKeptFiles);
    expect(kept.map(({ absolutePath, dockId: keptDockId, bookId, ignored }) => ({ absolutePath, dockId: keptDockId, bookId, ignored }))).toEqual(
      expect.arrayContaining([
        { absolutePath: keepPath, dockId, bookId: result.results[0].bookId, ignored: false },
        { absolutePath: dropPath, dockId, bookId: null, ignored: true },
      ]),
    );

    const uploaded = await uploadBookDockFile(context, {
      token: context.adminToken,
      fileName: 'Uploaded.fb2',
      content: buildFb2Fixture({ title: 'Seeding Upload' }),
      libraryId: library.libraryId,
    });
    expect(uploaded.statusCode).toBe(201);
    const upload = uploaded.json() as BookDockFile;
    await waitForBookDockStatus(context, upload.id, ['ready']);
    const filedUpload = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: admin,
      payload: { fileIds: [upload.id] },
    });
    expect(filedUpload.json()).toMatchObject({ succeeded: 1, failed: 0 });
    expect(await fileExists(join(dock, '_libraries', name, 'Uploaded.fb2'))).toBe(false);
    expect(await context.db.select().from(schema.bookDockKeptFiles)).toHaveLength(2);

    expect((await rescan()).statusCode).toBe(204);
    expect(await context.db.select().from(schema.bookDockFiles)).toHaveLength(0);
    const summary = (await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/summary', headers: admin })).json() as BookDockSummary;
    expect(summary.keptForSeeding).toBe(1);
    expect(summary.docks?.find((entry) => entry.dockId === dockId)).toMatchObject({ total: 0, keptForSeeding: 1 });

    await unlink(keepPath);
    await writeFile(keepPath, buildFb2Fixture({ title: 'Seeding Keeper, Second Edition' }));
    await utimes(keepPath, old, old);
    await unlink(dropPath);
    expect((await rescan()).statusCode).toBe(204);
    expect((await context.db.select().from(schema.bookDockFiles)).map((row) => row.absolutePath)).toEqual([keepPath]);
    expect(await context.db.select().from(schema.bookDockKeptFiles)).toHaveLength(0);
    expect(await fileExists(filed.absolutePath)).toBe(true);
  });

  it("uploads into a library's dock from the web and from upload sessions, and shows each dock its own files", async () => {
    const suffix = randomUUID().slice(0, 8);
    const name = `Shelf ${suffix}`;
    const library = await createLibraryWithFolder(context, { name, allowedFormats: ['fb2'] });
    const hidden = await createLibraryWithFolder(context, { name: `Hidden ${suffix}` });
    const admin = authHeader(context.adminToken);
    const dock = await realpath(context.fixture.bookDockPath);
    const member = await createUserAndLogin(context, { permissions: [Permission.BookDockAccess] });
    const memberAuth = authHeader(member.accessToken);
    await grantLibraryAccess(context, member.userId, library.libraryId);
    const listDocks = async () =>
      (await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/docks', headers: memberAuth })).json() as BookDockUploadTargets;

    expect(await listDocks()).toEqual({ docks: [] });
    for (const libraryId of [library.libraryId, hidden.libraryId]) {
      const enabled = await context.app.inject({
        method: 'PUT',
        url: `/api/v1/book-dock/docks/${libraryId}`,
        headers: admin,
        payload: { enabled: true },
      });
      expect(enabled.statusCode).toBe(200);
    }
    const [{ id: dockId }] = await context.db.select().from(schema.libraryDocks).where(eq(schema.libraryDocks.libraryId, library.libraryId));
    expect(await listDocks()).toEqual({ docks: [{ dockId, libraryId: library.libraryId, libraryName: name, allowedFormats: ['fb2'] }] });

    const notAllowed = await uploadBookDockFile(context, {
      token: member.accessToken,
      fileName: 'Wrong.pdf',
      content: '%PDF-1.4',
      libraryId: library.libraryId,
    });
    expect(notAllowed.statusCode).toBe(400);
    expect(notAllowed.json()).toMatchObject({ errorCode: 'UPLOAD_FORMAT_NOT_ALLOWED' });
    const notVisible = await uploadBookDockFile(context, {
      token: member.accessToken,
      fileName: 'Hidden.fb2',
      content: buildFb2Fixture({ title: 'Hidden' }),
      libraryId: hidden.libraryId,
    });
    expect(notVisible.statusCode).toBe(403);
    expect(await context.db.select().from(schema.bookDockFiles)).toHaveLength(0);

    const web = await uploadBookDockFile(context, {
      token: member.accessToken,
      fileName: 'Web.fb2',
      content: buildFb2Fixture({ title: 'Web Upload' }),
      libraryId: library.libraryId,
    });
    expect(web.statusCode).toBe(201);
    const webFile = web.json() as BookDockFile;
    expect(webFile).toMatchObject({ dockId, targetLibraryId: library.libraryId, targetFolderId: library.libraryFolderId });
    expect(await fileExists(join(dock, '_libraries', name, 'Web.fb2'))).toBe(true);

    const bytes = Buffer.from(buildFb2Fixture({ title: 'Session Upload' }));
    const created = await context.app.inject({
      method: 'POST',
      url: '/api/v1/uploads',
      headers: memberAuth,
      payload: {
        filename: 'Session.fb2',
        sizeBytes: bytes.length,
        idempotencyKey: randomUUID(),
        target: { kind: 'book_dock', libraryId: library.libraryId },
      },
    });
    expect(created.statusCode).toBe(201);
    const session = created.json() as UploadSessionResponse;
    expect(session.target).toEqual({ kind: 'book_dock', libraryId: library.libraryId });
    const { body, boundary } = buildMultipartBody('chunk', bytes, 'application/octet-stream');
    const chunk = await context.app.inject({
      method: 'POST',
      url: `/api/v1/uploads/${session.id}/chunks`,
      headers: {
        ...memberAuth,
        'upload-offset': '0',
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': String(body.length),
      },
      payload: body,
    });
    expect(chunk.statusCode).toBe(201);
    const completed = await context.app.inject({ method: 'POST', url: `/api/v1/uploads/${session.id}/complete`, headers: memberAuth });
    expect(completed.statusCode).toBe(202);
    const sessionFileId = (completed.json() as UploadSessionResponse).bookDockFileId!;
    expect(await getBookDockRow(context, sessionFileId)).toMatchObject({
      dockId,
      absolutePath: join(dock, '_libraries', name, 'Session.fb2'),
      uploadedBy: member.userId,
    });

    const request = await createBookDockRow(context, { targetLibraryId: library.libraryId, targetFolderId: library.libraryFolderId });
    await context.db.update(schema.bookDockFiles).set({ autoFinalizeSuppressed: true }).where(eq(schema.bookDockFiles.id, request.id));
    const unsorted = await createBookDockRow(context, { targetLibraryId: library.libraryId, targetFolderId: library.libraryFolderId });
    const listIds = async (dockFilter: string, headers = admin) => {
      const page = await context.app.inject({ method: 'GET', url: `/api/v1/book-dock/files?limit=100&dock=${dockFilter}`, headers });
      expect(page.statusCode).toBe(200);
      return (page.json() as BookDockFilesPage).items.map((item) => item.id).sort((a, b) => a - b);
    };
    expect(await listIds(String(dockId))).toEqual([webFile.id, sessionFileId, request.id].sort((a, b) => a - b));
    expect(await listIds('unsorted')).toEqual([unsorted.id]);
    expect(await listIds(String(dockId), memberAuth)).toEqual([webFile.id, sessionFileId].sort((a, b) => a - b));
    expect((await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/files?dock=all', headers: admin })).statusCode).toBe(400);
    const summary = (await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/summary', headers: admin })).json() as BookDockSummary;
    expect(summary.docks?.find((entry) => entry.dockId === dockId)?.total).toBe(3);
    expect(summary.docks?.find((entry) => entry.dockId === null)?.total).toBe(1);

    const check = await context.app.inject({ method: 'POST', url: '/api/v1/book-dock/docks/filing-check', headers: admin });
    expect(check.statusCode).toBe(200);
    expect((check.json() as LibraryDockFilingChecks).checks).toContainEqual({ libraryId: library.libraryId, filing: 'move' });
    expect((await context.app.inject({ method: 'POST', url: '/api/v1/book-dock/docks/filing-check', headers: memberAuth })).statusCode).toBe(403);
    expect(await readdir(join(dock, '_libraries', name))).toEqual(['Session.fb2', 'Web.fb2']);
  });

  it.each(['finalize', 'discard'] as const)('rescans nested shared-folder books and %ss only the selected book', async (action) => {
    const destination = await createLibraryWithFolder(context);
    const dock = await realpath(context.fixture.bookDockPath);
    const directory = join(dock, 'ebooks', 'Author', 'Title');
    await mkdir(directory, { recursive: true });
    const firstPath = join(directory, 'first.fb2');
    const old = new Date(Date.now() - 120_000);
    await writeFile(firstPath, buildFb2Fixture({ title: 'First Nested Book' }));
    await utimes(firstPath, old, old);

    const rescan = () => context.app.inject({ method: 'POST', url: '/api/v1/book-dock/rescan', headers: authHeader(context.adminToken) });
    expect((await rescan()).statusCode).toBe(204);
    const [first] = await context.db.select().from(schema.bookDockFiles).where(eq(schema.bookDockFiles.absolutePath, firstPath));
    expect(first?.unitDirectory).toBe(directory);
    await waitForBookDockStatus(context, first.id, ['ready']);

    const secondPath = join(directory, 'second.fb2');
    await writeFile(secondPath, buildFb2Fixture({ title: 'Second Nested Book' }));
    const pdfPath = await createPdfFixture(directory, 'second.pdf', 'Second Nested Book');
    await utimes(secondPath, old, old);
    await utimes(pdfPath, old, old);
    expect((await rescan()).statusCode).toBe(204);
    expect((await rescan()).statusCode).toBe(204);
    const dockRows = await context.db.select().from(schema.bookDockFiles);
    expect(dockRows).toHaveLength(2);
    const second = dockRows.find((row) => row.absolutePath === secondPath)!;
    expect(second.unitDirectory).toBeNull();
    await waitForBookDockStatus(context, second.id, ['ready']);

    const detail = await context.app.inject({ method: 'GET', url: `/api/v1/book-dock/files/${second.id}`, headers: authHeader(context.adminToken) });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as BookDockFile).unitFiles.map((file) => file.fileName).sort()).toEqual(['second.fb2', 'second.pdf']);

    if (action === 'finalize') {
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/book-dock/finalize',
        headers: authHeader(context.adminToken),
        payload: { fileIds: [second.id], defaultLibraryId: destination.libraryId, defaultFolderId: destination.libraryFolderId },
      });
      expect(response.statusCode).toBe(201);
      const result = response.json() as BookDockFinalizeResult;
      expect(result).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
      const files = await context.db.select().from(schema.bookFiles).where(eq(schema.bookFiles.bookId, result.results[0].bookId!));
      expect(files.map((file) => file.format).sort()).toEqual(['fb2', 'pdf']);
      expect(new Set(files.map((file) => dirname(file.absolutePath))).size).toBe(1);
      for (const file of files) expect(await fileExists(file.absolutePath)).toBe(true);
    } else {
      const response = await context.app.inject({
        method: 'DELETE',
        url: `/api/v1/book-dock/files/${second.id}`,
        headers: authHeader(context.adminToken),
      });
      expect(response.statusCode).toBe(204);
    }

    expect(await fileExists(firstPath)).toBe(true);
    expect(await getBookDockRow(context, first.id)).toBeDefined();
    expect(await fileExists(secondPath)).toBe(false);
    expect(await fileExists(pdfPath)).toBe(false);
    expect(await getBookDockRow(context, second.id)).toBeUndefined();
  });

  it('finalize moves files into destination and creates book records', async () => {
    const destination = await createLibraryWithFolder(context);
    const bookDockRow = await createBookDockRow(context, {
      fileName: 'finalize-success.fb2',
      selectedMetadata: {
        title: 'Finalize Success Title',
        authors: ['Finalize Author'],
        hardcoverId: 'finalize-success-book',
        hardcoverEditionId: 'finalize-success-edition',
        openLibraryId: 'OL456W',
      },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [bookDockRow.id],
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(body.results[0]?.bookId).toEqual(expect.any(Number));

    const finalizedBookId = body.results[0]!.bookId!;

    const [book] = await context.db
      .select({
        id: schema.books.id,
        libraryId: schema.books.libraryId,
        folderPath: schema.books.folderPath,
      })
      .from(schema.books)
      .where(eq(schema.books.id, finalizedBookId))
      .limit(1);
    expect(book).toMatchObject({ id: finalizedBookId, libraryId: destination.libraryId });

    const [bookFile] = await context.db
      .select({
        absolutePath: schema.bookFiles.absolutePath,
        relPath: schema.bookFiles.relPath,
      })
      .from(schema.bookFiles)
      .where(eq(schema.bookFiles.bookId, finalizedBookId))
      .limit(1);
    expect(bookFile).toBeDefined();
    expect(bookFile!.absolutePath.startsWith(destination.folderPath)).toBe(true);
    expect(book?.folderPath).toBe(dirname(bookFile!.absolutePath));
    expect(await fileExists(bookFile!.absolutePath)).toBe(true);
    expect(await fileExists(bookDockRow.absolutePath)).toBe(false);

    const [metadata] = await context.db
      .select({
        title: schema.bookMetadata.title,
        hardcoverId: schema.bookMetadata.hardcoverId,
        hardcoverEditionId: schema.bookMetadata.hardcoverEditionId,
        openLibraryId: schema.bookMetadata.openLibraryId,
      })
      .from(schema.bookMetadata)
      .where(eq(schema.bookMetadata.bookId, finalizedBookId))
      .limit(1);
    expect(metadata).toMatchObject({
      title: 'Finalize Success Title',
      hardcoverId: 'finalize-success-book',
      hardcoverEditionId: 'finalize-success-edition',
      openLibraryId: 'OL456W',
    });
    expect(await getBookDockRow(context, bookDockRow.id)).toBeUndefined();
  });

  /**
   * An ebook and its audiobook finalized one after the other land in one folder, so the second joins
   * the book the first created. The book has to open with whichever the library ranks first, not
   * with whichever arrived first.
   */
  describe('when a second format joins a finalized book', () => {
    const metadata = { title: 'Two Media Title', authors: ['Two Media Author'] };

    async function libraryRanking(formatPriority: string[] | null) {
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['epub', 'm4b'] });
      if (formatPriority) {
        await context.db.update(schema.libraries).set({ formatPriority }).where(eq(schema.libraries.id, destination.libraryId));
      }
      return destination;
    }

    async function finalizeInto(destination: Awaited<ReturnType<typeof createLibraryWithFolder>>, fileName: string): Promise<number> {
      const row = await createBookDockRow(context, {
        fileName,
        selectedMetadata: metadata,
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      });
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/book-dock/finalize',
        headers: authHeader(context.adminToken),
        payload: { fileIds: [row.id] },
      });
      expect(response.statusCode).toBe(201);
      const result = (response.json() as BookDockFinalizeResult).results[0];
      expect(result).toMatchObject({ success: true, bookId: expect.any(Number) });
      return result!.bookId!;
    }

    async function primaryFormatOf(bookId: number) {
      const files = await context.db
        .select({ id: schema.bookFiles.id, format: schema.bookFiles.format })
        .from(schema.bookFiles)
        .where(eq(schema.bookFiles.bookId, bookId));
      const [book] = await context.db
        .select({ primaryFileId: schema.books.primaryFileId })
        .from(schema.books)
        .where(eq(schema.books.id, bookId))
        .limit(1);
      return { formats: files.map((file) => file.format).sort(), primary: files.find((file) => file.id === book?.primaryFileId)?.format };
    }

    it('makes the audiobook primary when it joins an ebook in a library that ranks audio first', async () => {
      const destination = await libraryRanking(['m4b', 'epub']);

      const bookId = await finalizeInto(destination, 'two-media-audio-first.epub');
      expect(await primaryFormatOf(bookId)).toEqual({ formats: ['epub'], primary: 'epub' });

      expect(await finalizeInto(destination, 'two-media-audio-first.m4b')).toBe(bookId);
      expect(await primaryFormatOf(bookId)).toEqual({ formats: ['epub', 'm4b'], primary: 'm4b' });
    });

    it('keeps the audiobook primary when an ebook joins it in a library that ranks audio first', async () => {
      const destination = await libraryRanking(['m4b', 'epub']);

      const bookId = await finalizeInto(destination, 'two-media-audio-kept.m4b');
      expect(await finalizeInto(destination, 'two-media-audio-kept.epub')).toBe(bookId);

      expect(await primaryFormatOf(bookId)).toEqual({ formats: ['epub', 'm4b'], primary: 'm4b' });
    });

    it('keeps the ebook primary when an audiobook joins it under the default ranking', async () => {
      const destination = await libraryRanking(null);

      const bookId = await finalizeInto(destination, 'two-media-default.epub');
      expect(await finalizeInto(destination, 'two-media-default.m4b')).toBe(bookId);

      expect(await primaryFormatOf(bookId)).toEqual({ formats: ['epub', 'm4b'], primary: 'epub' });
    });
  });

  /**
   * Issue 1757: finalize filed audiobooks with no per-file duration, and the player derives progress
   * only from those, so listening stayed at 0% and the book never reached Continue Listening until
   * the library was next scanned. These libraries are not watched, so nothing else measures them.
   */
  describe('listening to a filed audiobook', () => {
    const AUDIO_SECONDS = 4;
    const metadata = { title: 'Listening Title', authors: ['Listening Author'] };

    async function finalizeRow(row: { id: number }): Promise<number> {
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/book-dock/finalize',
        headers: authHeader(context.adminToken),
        payload: { fileIds: [row.id] },
      });
      expect(response.statusCode).toBe(201);
      const result = (response.json() as BookDockFinalizeResult).results[0];
      expect(result).toMatchObject({ success: true, bookId: expect.any(Number) });
      return result!.bookId!;
    }

    async function dockAudiobook(destination: Awaited<ReturnType<typeof createLibraryWithFolder>>, fileName: string, selected = {}) {
      const fixture = await createM4bFixture(context.fixture.booksPath, `audio-fixtures/${randomUUID()}.m4b`, {
        title: metadata.title,
        durationSeconds: AUDIO_SECONDS,
      });
      return createBookDockRow(context, {
        fileName,
        content: await readFile(fixture),
        selectedMetadata: { ...metadata, ...selected },
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      });
    }

    async function audioDurations(bookId: number) {
      const files = await context.db
        .select({ format: schema.bookFiles.format, durationSeconds: schema.bookFiles.durationSeconds })
        .from(schema.bookFiles)
        .where(eq(schema.bookFiles.bookId, bookId));
      const [meta] = await context.db
        .select({ durationSeconds: schema.bookMetadata.durationSeconds })
        .from(schema.bookMetadata)
        .where(eq(schema.bookMetadata.bookId, bookId))
        .limit(1);
      return { files: files.filter((file) => file.format === 'm4b').map((file) => file.durationSeconds), book: meta?.durationSeconds ?? null };
    }

    /** What the web player and the iOS app do: read the manifest, then save a position halfway in. */
    async function listenHalfway(bookId: number): Promise<AudiobookPlaybackState> {
      const manifestResponse = await context.app.inject({
        method: 'GET',
        url: `/api/v1/audiobooks/${bookId}/manifest`,
        headers: authHeader(context.adminToken),
      });
      expect(manifestResponse.statusCode).toBe(200);
      const manifest = manifestResponse.json() as AudiobookManifest;
      expect(manifest.assets).toHaveLength(1);
      expect(manifest.assets[0]!.durationMs).toBe(AUDIO_SECONDS * 1000);
      expect(manifest.totalDurationMs).toBe(AUDIO_SECONDS * 1000);

      const saveResponse = await context.app.inject({
        method: 'PUT',
        url: `/api/v1/audiobooks/${bookId}/playback-state`,
        headers: authHeader(context.adminToken),
        payload: {
          assetId: manifest.assets[0]!.assetId,
          positionMs: (AUDIO_SECONDS * 1000) / 2,
          capturedAt: new Date().toISOString(),
          operationId: randomUUID(),
          baseRevision: 0,
          manifestRevision: manifest.revision,
        },
      });
      expect(saveResponse.statusCode).toBe(200);
      return saveResponse.json() as AudiobookPlaybackState;
    }

    async function continueListeningIds(): Promise<number[]> {
      const response = await context.app.inject({
        method: 'GET',
        url: '/api/v1/dashboard/scrollers/continue-listening?limit=50',
        headers: authHeader(context.adminToken),
      });
      expect(response.statusCode).toBe(200);
      return (response.json() as DashboardScrollerResponse).books.map((book) => book.id);
    }

    it('measures a new audiobook, so listening moves its progress and puts it on Continue Listening', async () => {
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['m4b'] });
      // A runtime from a metadata provider: the file's own length replaces it, as a scan would.
      const row = await dockAudiobook(destination, 'listening-new.m4b', { durationSeconds: 3600 });

      const bookId = await finalizeRow(row);

      expect(await audioDurations(bookId)).toEqual({ files: [AUDIO_SECONDS], book: AUDIO_SECONDS });
      expect(await listenHalfway(bookId)).toMatchObject({ percentage: 50, completed: false });
      expect(await continueListeningIds()).toContain(bookId);
    });

    it('measures an audiobook that joins an ebook already on the shelf', async () => {
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['epub', 'm4b'] });
      const ebook = await createBookDockRow(context, {
        fileName: 'listening-joined.epub',
        selectedMetadata: metadata,
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      });
      const bookId = await finalizeRow(ebook);

      expect(await finalizeRow(await dockAudiobook(destination, 'listening-joined.m4b'))).toBe(bookId);

      expect(await audioDurations(bookId)).toEqual({ files: [AUDIO_SECONDS], book: AUDIO_SECONDS });
      expect(await listenHalfway(bookId)).toMatchObject({ percentage: 50, completed: false });
      expect(await continueListeningIds()).toContain(bookId);
    });
  });

  /**
   * Book Dock "Add to existing book": a docked file becomes another format of a book already on the
   * shelf, in that book's own folder, and the book keeps the metadata it has (#1568, #1050).
   */
  describe('adding a docked file to an existing book', () => {
    const original = {
      title: 'Join Target',
      authors: ['Join Author'],
      isbn13: '9780441172719',
      hardcoverId: 'join-target-hc',
      description: 'Original description',
    };

    async function seedBook(destination: Awaited<ReturnType<typeof createLibraryWithFolder>>): Promise<number> {
      const row = await createBookDockRow(context, {
        fileName: `join-target-${randomUUID()}.fb2`,
        selectedMetadata: original,
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      });
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/book-dock/finalize',
        headers: authHeader(context.adminToken),
        payload: { fileIds: [row.id] },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as BookDockFinalizeResult).results[0]!.bookId!;
    }

    async function dockPdf(
      destination: Awaited<ReturnType<typeof createLibraryWithFolder>> | null,
      name: string,
      selectedMetadata: BookDockMetadata,
      uploadedBy?: number,
    ) {
      const fixture = await createPdfFixture(context.fixture.booksPath, `pdf-fixtures/${randomUUID()}.pdf`, selectedMetadata.title ?? 'PDF');
      return createBookDockRow(context, {
        fileName: `${name}-${randomUUID()}.pdf`,
        content: await readFile(fixture),
        selectedMetadata,
        targetLibraryId: destination?.libraryId ?? null,
        targetFolderId: destination?.libraryFolderId ?? null,
        uploadedBy: uploadedBy ?? null,
      });
    }

    async function post<T>(path: 'finalize' | 'finalize/preview', token: string, payload: Record<string, unknown>) {
      const response = await context.app.inject({ method: 'POST', url: `/api/v1/book-dock/${path}`, headers: authHeader(token), payload });
      expect(response.statusCode).toBe(path === 'finalize' ? 201 : 200);
      return response.json() as T;
    }

    async function bookState(bookId: number) {
      const [book] = await context.db.select({ folderPath: schema.books.folderPath }).from(schema.books).where(eq(schema.books.id, bookId)).limit(1);
      const files = await context.db
        .select({ format: schema.bookFiles.format, absolutePath: schema.bookFiles.absolutePath })
        .from(schema.bookFiles)
        .where(eq(schema.bookFiles.bookId, bookId));
      const [metadata] = await context.db
        .select({ title: schema.bookMetadata.title, description: schema.bookMetadata.description, isbn13: schema.bookMetadata.isbn13 })
        .from(schema.bookMetadata)
        .where(eq(schema.bookMetadata.bookId, bookId))
        .limit(1);
      return { folderPath: book!.folderPath, files, metadata };
    }

    it.each(['automatically', 'on manual review'] as const)('joins a requested EPUB %s despite an existing cover.jpg', async (mode) => {
      const manual = mode === 'on manual review';
      const title = `Requested ebook ${mode}`;
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['epub', 'm4b'] });
      const audioPath = await createM4bFixture(context.fixture.rootPath, `${randomUUID()}.m4b`, { title });
      const audio = await createBookDockRow(context, {
        fileName: 'Audiobook.m4b',
        content: await readFile(audioPath),
        selectedMetadata: { title, authors: ['Fixture Author'] },
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      });
      const audioResult = await post<BookDockFinalizeResult>('finalize', context.adminToken, { fileIds: [audio.id] });
      expect(audioResult.succeeded).toBe(1);
      const bookId = audioResult.results[0]!.bookId!;
      const before = await bookState(bookId);
      const coverPath = join(before.folderPath, 'cover.jpg');
      const metadataPath = join(before.folderPath, 'metadata.opf');
      const makeCover = (background: string) =>
        sharp({ create: { width: 24, height: 24, channels: 3, background } })
          .jpeg()
          .toBuffer();
      const existingCover = await makeCover('blue');
      const incomingCover = await makeCover('red');
      await writeFile(coverPath, existingCover);
      if (manual) await writeFile(metadataPath, 'existing audiobook metadata');

      const headers = authHeader(context.adminToken);
      const submit = await context.app.inject({
        method: 'POST',
        url: '/api/v1/book-requests',
        headers,
        payload: { title, mediaKind: 'ebook', targetBookId: bookId },
      });
      expect(submit.statusCode).toBe(201);
      const requestId = submit.json().request.id as number;
      const downloadRoot = directDownloadRoot(context.fixture.booksPath);
      const epubPath = await createEpubFixture(downloadRoot, `${requestId}/Ebook.epub`, { title });
      const release = dirname(epubPath);
      await writeFile(join(release, 'cover.jpg'), incomingCover);
      await writeFile(join(release, 'metadata.opf'), 'incoming ebook metadata');
      const [download] = await context.db
        .insert(schema.bookRequestDownloads)
        .values({ requestId, source: 'direct_url', status: 'importing', releaseTitle: title, contentPath: release, holdForReview: manual })
        .returning();
      expect(await context.app.get(RequestImportService).importDownload(download!)).toBe(true);

      const [staged] = await context.db.select().from(schema.bookRequestDownloads).where(eq(schema.bookRequestDownloads.id, download!.id));
      const fileId = staged!.bookDockFileId!;
      const requestState = async () => (await context.app.inject({ method: 'GET', url: `/api/v1/book-requests/${requestId}`, headers })).json();
      if (manual) {
        await waitForCondition(async () => expect(await requestState()).toMatchObject({ status: 'needs_review' }));
        const review = await context.app.inject({ method: 'GET', url: `/api/v1/admin/book-requests/${requestId}/review`, headers });
        expect(review.json()).toMatchObject({ verification: { score: 100, passed: true }, heldOnRequest: true });

        const payload = { fileIds: [fileId], overrides: [{ fileId, joinBook: { bookId } }] };
        const preview = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, payload);
        expect(preview).toMatchObject({ joining: 1, destinationConflicts: 0, items: [{ status: 'ready', joinsBook: { bookId } }] });

        const epubDestination = join(destination.folderPath, preview.items[0]!.newName!);
        await writeFile(epubDestination, 'existing ebook path');
        const blocked = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, payload);
        expect(blocked).toMatchObject({ destinationConflicts: 1, items: [{ status: 'destination_conflict' }] });
        expect(await post<BookDockFinalizeResult>('finalize', context.adminToken, payload)).toMatchObject({ succeeded: 0, failed: 1 });
        expect(await readFile(epubDestination, 'utf8')).toBe('existing ebook path');
        expect(await getBookDockRow(context, fileId)).toBeDefined();
        await unlink(epubDestination);

        const result = await post<BookDockFinalizeResult>('finalize', context.adminToken, payload);
        expect(result).toMatchObject({ succeeded: 1, failed: 0, results: [{ bookId }] });
      }

      await waitForCondition(async () => expect(await requestState()).toMatchObject({ status: 'available', matchedBookId: bookId }));
      const after = await bookState(bookId);
      expect(after.files.map((file) => file.format).sort()).toEqual(manual ? ['epub', 'm4b'] : ['epub', 'm4b', 'opf']);
      expect(after.metadata).toEqual(before.metadata);
      expect(await readFile(coverPath)).toEqual(existingCover);
      expect(await readFile(metadataPath, 'utf8')).toBe(manual ? 'existing audiobook metadata' : 'incoming ebook metadata');
      expect(await readFile(join(release, 'cover.jpg'))).toEqual(incomingCover);
      expect(await getBookDockRow(context, fileId)).toBeUndefined();
      expect(await readdir(context.fixture.bookDockPath)).toEqual([]);
    });

    it('suggests the book by ISBN, work id, or title and author, then files the format into its folder and keeps its metadata', async () => {
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'] });
      const bookId = await seedBook(destination);
      const before = await bookState(bookId);

      const byIsbn = await dockPdf(destination, 'join-isbn', {
        title: 'Join Target Deluxe',
        authors: ['Another Name'],
        isbn13: '978-0-441-17271-9',
        description: 'Docked description',
      });
      const byTitle = await dockPdf(destination, 'join-title', { title: 'Join Target (Unabridged)', authors: ['Join Author'] });
      const byWork = await dockPdf(destination, 'join-work', { title: 'Retitled Edition', authors: ['Translator'], hardcoverId: 'JOIN-TARGET-HC' });
      const titleOnly = await dockPdf(destination, 'join-none', { title: 'Join Target', authors: ['Somebody Else'] });

      const suggested = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, {
        fileIds: [byIsbn.id, byTitle.id, byWork.id, titleOnly.id],
      });
      const item = (id: number) => suggested.items.find((entry) => entry.fileId === id);
      const book = { bookId, title: 'Join Target', authors: ['Join Author'] };
      expect(item(byIsbn.id)).toMatchObject({
        status: 'ready',
        libraryId: destination.libraryId,
        canJoinBook: true,
        suggestedJoinBook: { ...book, reason: 'isbn' },
      });
      expect(item(byTitle.id)).toMatchObject({ status: 'ready', canJoinBook: true, suggestedJoinBook: { ...book, reason: 'title_author' } });
      expect(item(byWork.id)).toMatchObject({ status: 'ready', canJoinBook: true, suggestedJoinBook: { ...book, reason: 'work_id' } });
      expect(item(titleOnly.id)).toMatchObject({ status: 'ready', canJoinBook: true });
      expect(item(titleOnly.id)).not.toHaveProperty('suggestedJoinBook');
      expect(suggested.joining).toBe(0);

      const joinPayload = { fileIds: [byIsbn.id], overrides: [{ fileId: byIsbn.id, joinBook: { bookId } }] };
      const joined = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, joinPayload);
      expect(joined).toMatchObject({ ready: 1, joining: 1 });
      expect(joined.items[0]).toMatchObject({ status: 'ready', joinsBook: book });
      expect(join(destination.folderPath, joined.items[0]!.newName!).startsWith(`${before.folderPath}/`)).toBe(true);

      const result = await post<BookDockFinalizeResult>('finalize', context.adminToken, joinPayload);
      expect(result).toMatchObject({ succeeded: 1, failed: 0 });
      expect(result.results[0]).toMatchObject({ success: true, bookId });

      const after = await bookState(bookId);
      expect(after.folderPath).toBe(before.folderPath);
      expect(after.files.map((file) => file.format).sort()).toEqual(['fb2', 'pdf']);
      expect(dirname(after.files.find((file) => file.format === 'pdf')!.absolutePath)).toBe(before.folderPath);
      expect(after.metadata).toEqual({ title: 'Join Target', description: 'Original description', isbn13: '9780441172719' });
      expect(after.files).toHaveLength(2);
      expect(await getBookDockRow(context, byIsbn.id)).toBeUndefined();

      // The format is there now, so a second copy of it is no longer suggested.
      const again = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, { fileIds: [byTitle.id, byWork.id] });
      expect(again.items.map((entry) => entry.suggestedJoinBook)).toEqual([undefined, undefined]);
    });

    it("takes the book's library for a file with no destination of its own", async () => {
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'] });
      const bookId = await seedBook(destination);
      const homeless = await dockPdf(null, 'join-homeless', { title: 'Anything' });

      const result = await post<BookDockFinalizeResult>('finalize', context.adminToken, {
        fileIds: [homeless.id],
        overrides: [{ fileId: homeless.id, joinBook: { bookId } }],
      });

      expect(result.results[0]).toMatchObject({ success: true, bookId });
      expect((await bookState(bookId)).files.map((file) => file.format).sort()).toEqual(['fb2', 'pdf']);
    });

    it('holds an unattended duplicate until Keep both, joins on a shared ISBN, and waits for a manager when the uploader may not add books', async () => {
      const suffix = randomUUID().slice(0, 8);
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'], name: `Dupes ${suffix}` });
      const bookId = await seedBook(destination);
      const admin = authHeader(context.adminToken);
      const enabled = await context.app.inject({
        method: 'PUT',
        url: `/api/v1/book-dock/docks/${destination.libraryId}`,
        headers: admin,
        payload: { enabled: true, autoFinalizeEnabled: true, autoFinalizeMetadataMode: 'embedded_only', autoJoin: true },
      });
      expect(enabled.statusCode).toBe(200);
      const dockId = (enabled.json() as LibraryDockAdminEntry).dock!.id;
      const autoFile = context.app.get(BookDockFinalizeService);
      const arriveInDock = async (row: { id: number }) => {
        await context.db.update(schema.bookDockFiles).set({ dockId }).where(eq(schema.bookDockFiles.id, row.id));
        await autoFile.triggerAutoFinalize(row.id);
        return getBookDockRow(context, row.id);
      };

      // A shared ISBN adds the file to the book as another format, with nobody filing it.
      const sameIsbn = await dockPdf(destination, 'auto-join', { title: 'Join Target', authors: ['Join Author'], isbn13: '9780441172719' });
      expect(await arriveInDock(sameIsbn)).toBeUndefined();
      expect((await bookState(bookId)).files.map((file) => file.format).sort()).toEqual(['fb2', 'pdf']);

      // A title and author alone never join: the file waits, naming the book it matches.
      const sameTitle = await dockPdf(destination, 'auto-dupe', { title: 'Join Target: Collector Edition', authors: ['Join Author'] });
      expect(await arriveInDock(sameTitle)).toMatchObject({ holdReason: 'duplicate', holdDetail: { libraryId: destination.libraryId, bookId } });
      const listed = (
        await context.app.inject({ method: 'GET', url: '/api/v1/book-dock/files?limit=100', headers: admin })
      ).json() as BookDockFilesPage;
      expect(listed.items.find((item) => item.id === sameTitle.id)).toMatchObject({ dockId, holdReason: 'duplicate', holdDetail: { bookId } });

      // Keep both files it as a book of its own.
      const kept = await context.app.inject({ method: 'POST', url: `/api/v1/book-dock/files/${sameTitle.id}/keep-both`, headers: admin });
      expect(kept.statusCode).toBe(200);
      await waitForCondition(async () => {
        expect(await getBookDockRow(context, sameTitle.id)).toBeUndefined();
      });
      const shelved = await context.db.select({ id: schema.books.id }).from(schema.books).where(eq(schema.books.libraryId, destination.libraryId));
      expect(shelved).toHaveLength(2);

      // An upload from someone who may not add books waits for a dock manager.
      const member = await createUserAndLogin(context, { permissions: [Permission.BookDockAccess] });
      const upload = await dockPdf(destination, 'auto-member', { title: `Member Upload ${suffix}`, authors: ['Someone'] }, member.userId);
      expect(await arriveInDock(upload)).toMatchObject({ holdReason: 'waiting_for_manager', holdDetail: { libraryId: destination.libraryId } });
    });

    it('never suggests a book sitting loose at the library root, and holds an explicit join to one', async () => {
      const destination = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'] });
      await context.db
        .update(schema.libraries)
        .set({ fileNamingPattern: '<{title}|{originalFilename}> - <{authors:first}>' })
        .where(eq(schema.libraries.id, destination.libraryId));
      const bookId = await seedBook(destination);
      const before = await bookState(bookId);
      // A loose root book is keyed by its own file's path, not by a folder.
      expect(dirname(before.folderPath)).toBe(destination.folderPath);
      expect(before.files.map((file) => file.absolutePath)).toEqual([before.folderPath]);

      const docked = await dockPdf(destination, 'join-root', { title: 'Join Target Deluxe', authors: ['Another Name'], isbn13: original.isbn13 });
      const offer = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, { fileIds: [docked.id] });
      expect(offer.items[0]).toMatchObject({ status: 'ready', canJoinBook: true });
      expect(offer.items[0]).not.toHaveProperty('suggestedJoinBook');

      const joinPayload = { fileIds: [docked.id], overrides: [{ fileId: docked.id, joinBook: { bookId } }] };
      const refused = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, joinPayload);
      expect(refused.items[0]).toMatchObject({ status: 'invalid_target', errorCode: 'BOOK_DOCK_JOIN_ROOT_LEVEL' });
      const result = await post<BookDockFinalizeResult>('finalize', context.adminToken, joinPayload);
      expect(result.results[0]).toMatchObject({ success: false, errorCode: 'BOOK_DOCK_JOIN_ROOT_LEVEL' });
      expect(await getBookDockRow(context, docked.id)).toBeDefined();
      expect((await bookState(bookId)).files.map((file) => file.format)).toEqual(['fb2']);
    });

    it('holds the file with a stable code when the library, the book or the person cannot take the join', async () => {
      const folderLibrary = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'] });
      const otherLibrary = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'] });
      const fileLibrary = await createLibraryWithFolder(context, { mode: 'book_per_file', allowedFormats: ['fb2', 'pdf'] });
      const bookId = await seedBook(folderLibrary);
      const otherBookId = await seedBook(otherLibrary);
      const looseBookId = await seedBook(fileLibrary);

      const wrongLibrary = await dockPdf(otherLibrary, 'join-wrong-library', original);
      const loose = await dockPdf(fileLibrary, 'join-loose', original);
      const refused = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, {
        fileIds: [wrongLibrary.id, loose.id],
        overrides: [
          { fileId: wrongLibrary.id, joinBook: { bookId } },
          { fileId: loose.id, joinBook: { bookId: looseBookId } },
        ],
      });
      expect(refused).toMatchObject({ ready: 0, blocked: 2 });
      expect(refused.items.find((entry) => entry.fileId === wrongLibrary.id)).toMatchObject({
        status: 'invalid_target',
        errorCode: 'BOOK_DOCK_JOIN_OTHER_LIBRARY',
      });
      expect(refused.items.find((entry) => entry.fileId === loose.id)).toMatchObject({
        status: 'invalid_target',
        errorCode: 'BOOK_DOCK_JOIN_FILE_PER_BOOK',
      });

      // A file-per-book library is never offered a join, or a suggestion.
      const looseOffer = await post<BookDockFinalizePreviewResult>('finalize/preview', context.adminToken, { fileIds: [loose.id] });
      expect(looseOffer.items[0]).toMatchObject({ status: 'ready', canJoinBook: false });
      expect(looseOffer.items[0]).not.toHaveProperty('suggestedJoinBook');

      const uploader = await createUserAndLogin(context, { permissions: [Permission.BookDockAccess, Permission.LibraryUpload] });
      await grantLibraryAccess(context, uploader.userId, folderLibrary.libraryId, 'viewer');
      const viewerFile = await dockPdf(folderLibrary, 'join-viewer', original, uploader.userId);

      const viewerOffer = await post<BookDockFinalizePreviewResult>('finalize/preview', uploader.accessToken, { fileIds: [viewerFile.id] });
      expect(viewerOffer.items[0]).toMatchObject({ status: 'ready', canJoinBook: false });
      expect(viewerOffer.items[0]).not.toHaveProperty('suggestedJoinBook');

      const asViewer = (target: number) => ({ fileIds: [viewerFile.id], overrides: [{ fileId: viewerFile.id, joinBook: { bookId: target } }] });
      const notEditor = await post<BookDockFinalizeResult>('finalize', uploader.accessToken, asViewer(bookId));
      expect(notEditor.results[0]).toMatchObject({ success: false, errorCode: 'BOOK_DOCK_JOIN_FORBIDDEN' });
      const unseen = await post<BookDockFinalizePreviewResult>('finalize/preview', uploader.accessToken, asViewer(otherBookId));
      expect(unseen.items[0]).toMatchObject({ status: 'invalid_target', errorCode: 'BOOK_DOCK_JOIN_BOOK_NOT_FOUND' });
      expect(await getBookDockRow(context, viewerFile.id)).toBeDefined();
      expect((await bookState(bookId)).files.map((file) => file.format)).toEqual(['fb2']);

      for (const joinBook of [{ bookId: 'x' }, { bookId: 0 }, { bookId, folderPath: '/tmp' }]) {
        const response = await context.app.inject({
          method: 'POST',
          url: '/api/v1/book-dock/finalize/preview',
          headers: authHeader(context.adminToken),
          payload: { fileIds: [viewerFile.id], overrides: [{ fileId: viewerFile.id, joinBook }] },
        });
        expect(response.statusCode).toBe(400);
      }
    });
  });

  it('finalize writes the dock metadata into the file when the library writes metadata to files', async () => {
    const destination = await createLibraryWithFolder(context, {
      fileWriteEnabled: true,
      fileWriteFb2Enabled: true,
    });
    const uploader = await createUserAndLogin(context, { permissions: [Permission.ManageBookDock] });
    const bookDockRow = await createBookDockRow(context, {
      fileName: 'write-back.fb2',
      content: buildFb2Fixture({ title: 'Uploaded File Title', authors: ['Uploaded File Author'] }),
      embeddedMetadata: { title: 'Uploaded File Title', authors: ['Uploaded File Author'] },
      selectedMetadata: { title: 'Dock Edited Title', authors: ['Dock Edited Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
      uploadedBy: uploader.userId,
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [bookDockRow.id] },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    const finalizedBookId = body.results[0]!.bookId!;

    const [bookFile] = await context.db
      .select({ absolutePath: schema.bookFiles.absolutePath })
      .from(schema.bookFiles)
      .where(eq(schema.bookFiles.bookId, finalizedBookId))
      .limit(1);
    expect(bookFile).toBeDefined();

    // The write is debounced, so the file is polled rather than drained: draining cancels a timer
    // that has not fired yet.
    await waitForCondition(async () => {
      const parsed = await parseFb2File(bookFile!.absolutePath);
      expect(parsed?.title).toBe('Dock Edited Title');
      expect(parsed?.authors.map((author) => author.name)).toEqual(['Dock Edited Author']);

      const [writeLog] = await context.db
        .select({ status: schema.fileWriteLog.status, triggeredBy: schema.fileWriteLog.triggeredBy, userId: schema.fileWriteLog.userId })
        .from(schema.fileWriteLog)
        .where(eq(schema.fileWriteLog.bookId, finalizedBookId))
        .limit(1);
      expect(writeLog).toMatchObject({ status: 'success', triggeredBy: 'auto', userId: uploader.userId });
    });
  });

  it('finalize returns partial success with duplicate and destination conflicts', async () => {
    const destination = await createLibraryWithFolder(context);

    const seedRow = await createBookDockRow(context, {
      fileName: 'seed-duplicate.fb2',
      selectedMetadata: { title: 'Duplicate Seed Title', authors: ['Duplicate Author'], isbn13: '9780306406157' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const seedResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [seedRow.id] },
    });
    const seedBody = seedResponse.json() as BookDockFinalizeResult;
    const existingBookId = seedBody.results[0]!.bookId!;

    const duplicateRow = await createBookDockRow(context, {
      fileName: 'seed-duplicate.fb2',
      selectedMetadata: { title: 'Duplicate Seed Title', authors: ['Duplicate Author'], isbn13: '9780306406157' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const conflictRow = await createBookDockRow(context, {
      fileName: 'name-conflict.fb2',
      selectedMetadata: { title: 'Conflict Title', authors: ['Conflict Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const successRow = await createBookDockRow(context, {
      fileName: 'will-succeed.fb2',
      selectedMetadata: { title: 'Success Title', authors: ['Success Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const previewNamesResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/preview-names',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [conflictRow.id],
        defaultLibraryId: destination.libraryId,
      },
    });
    expect(previewNamesResponse.statusCode).toBe(201);
    const previewRows = previewNamesResponse.json() as Array<{ fileId: number; newName: string }>;
    const conflictNewName = previewRows.find((row) => row.fileId === conflictRow.id)?.newName;
    expect(conflictNewName).toEqual(expect.any(String));

    const existingDestinationPath = join(destination.folderPath, conflictNewName!);
    await mkdir(dirname(existingDestinationPath), { recursive: true });
    await writeFile(existingDestinationPath, 'already exists');

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [duplicateRow.id, conflictRow.id, successRow.id],
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 3, succeeded: 1, failed: 2 });

    const duplicateResult = body.results.find((result) => result.fileId === duplicateRow.id);
    const conflictResult = body.results.find((result) => result.fileId === conflictRow.id);
    const successResult = body.results.find((result) => result.fileId === successRow.id);

    expect(duplicateResult).toMatchObject({
      success: false,
      isDuplicate: true,
      existingBookId,
    });
    expect(conflictResult?.success).toBe(false);
    expect(conflictResult?.message).toContain('already exists at the target location');
    expect(successResult?.success).toBe(true);
    expect(successResult?.bookId).toEqual(expect.any(Number));

    expect(await getBookDockRow(context, duplicateRow.id)).toBeDefined();
    expect(await getBookDockRow(context, conflictRow.id)).toBeDefined();
    expect(await getBookDockRow(context, successRow.id)).toBeUndefined();
  });

  it('finalize preview reports duplicates and discard removes only duplicate candidates', async () => {
    const destination = await createLibraryWithFolder(context);

    const seedRow = await createBookDockRow(context, {
      fileName: 'preview-seed-duplicate.fb2',
      selectedMetadata: { title: 'Preview Duplicate Seed', authors: ['Preview Author'], isbn13: '9780306406157' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const seedResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [seedRow.id] },
    });
    const seedBody = seedResponse.json() as BookDockFinalizeResult;
    const existingBookId = seedBody.results[0]!.bookId!;

    const duplicateRow = await createBookDockRow(context, {
      fileName: 'preview-seed-duplicate.fb2',
      selectedMetadata: { title: 'Preview Duplicate Seed', authors: ['Preview Author'], isbn13: '9780306406157' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const conflictRow = await createBookDockRow(context, {
      fileName: 'preview-name-conflict.fb2',
      selectedMetadata: { title: 'Preview Conflict Title', authors: ['Preview Conflict Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const readyRow = await createBookDockRow(context, {
      fileName: 'preview-ready.fb2',
      selectedMetadata: { title: 'Preview Ready Title', authors: ['Preview Ready Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const previewNamesResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/preview-names',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [conflictRow.id],
        defaultLibraryId: destination.libraryId,
      },
    });
    const previewRows = previewNamesResponse.json() as Array<{ fileId: number; newName: string }>;
    const conflictNewName = previewRows.find((row) => row.fileId === conflictRow.id)?.newName;
    expect(conflictNewName).toEqual(expect.any(String));
    const existingDestinationPath = join(destination.folderPath, conflictNewName!);
    await mkdir(dirname(existingDestinationPath), { recursive: true });
    await writeFile(existingDestinationPath, 'already exists');

    const previewResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize/preview',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [duplicateRow.id, conflictRow.id, readyRow.id],
      },
    });

    expect(previewResponse.statusCode).toBe(200);
    const preview = previewResponse.json() as BookDockFinalizePreviewResult;
    expect(preview).toMatchObject({
      total: 3,
      ready: 1,
      duplicates: 1,
      destinationConflicts: 1,
      missingDestination: 0,
      blocked: 0,
    });
    expect(preview.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fileId: duplicateRow.id, status: 'duplicate', existingBookId }),
        expect.objectContaining({ fileId: conflictRow.id, status: 'destination_conflict' }),
        expect.objectContaining({ fileId: readyRow.id, status: 'ready' }),
      ]),
    );

    const discardResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize/discard-duplicates',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [duplicateRow.id, conflictRow.id, readyRow.id],
      },
    });

    expect(discardResponse.statusCode).toBe(200);
    const discard = discardResponse.json() as BookDockDiscardDuplicatesResult;
    expect(discard).toMatchObject({ total: 3, discarded: 1, skipped: 2, discardedFileIds: [duplicateRow.id] });
    expect(await getBookDockRow(context, duplicateRow.id)).toBeUndefined();
    expect(await getBookDockRow(context, conflictRow.id)).toBeDefined();
    expect(await getBookDockRow(context, readyRow.id)).toBeDefined();
    expect(await fileExists(duplicateRow.absolutePath)).toBe(false);
    expect(await fileExists(conflictRow.absolutePath)).toBe(true);
    expect(await fileExists(readyRow.absolutePath)).toBe(true);
  });

  it('finalize allows the same ISBN when resolved destinations differ', async () => {
    const destination = await createLibraryWithFolder(context);

    const seedRow = await createBookDockRow(context, {
      fileName: 'same-isbn-first.fb2',
      selectedMetadata: { title: 'Same ISBN First', authors: ['Author One'], isbn13: '9780306406157' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const seedResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [seedRow.id] },
    });
    expect(seedResponse.statusCode).toBe(201);
    const seedBody = seedResponse.json() as BookDockFinalizeResult;
    expect(seedBody.results[0]?.success).toBe(true);
    const existingBookId = seedBody.results[0]!.bookId!;

    const candidateRow = await createBookDockRow(context, {
      fileName: 'same-isbn-second.fb2',
      selectedMetadata: { title: 'Same ISBN Second', authors: ['Author Two'], isbn13: '9780306406157' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [candidateRow.id] },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(body.results[0]).toMatchObject({ fileId: candidateRow.id, success: true });
    expect(body.results[0]?.isDuplicate).toBeUndefined();
    expect(body.results[0]?.bookId).toEqual(expect.any(Number));
    expect(body.results[0]?.bookId).not.toBe(existingBookId);
    expect(await getBookDockRow(context, candidateRow.id)).toBeUndefined();
  });

  it.each([
    { mode: 'book_per_folder' as const, fileWriteEnabled: false },
    { mode: 'book_per_folder' as const, fileWriteEnabled: true },
    { mode: 'book_per_file' as const, fileWriteEnabled: false },
    { mode: 'book_per_file' as const, fileWriteEnabled: true },
  ])('preserves separate root books and metadata through repeated scans: $mode, writeBack=$fileWriteEnabled', async ({ mode, fileWriteEnabled }) => {
    const destination = await createLibraryWithFolder(context, { mode, fileWriteEnabled, fileWriteFb2Enabled: fileWriteEnabled });
    const reader = await createUserAndLogin(context);
    await context.db
      .update(schema.libraries)
      .set({ fileNamingPattern: '<{title}|{originalFilename}> - <{authors:first}> - <{year}>' })
      .where(eq(schema.libraries.id, destination.libraryId));

    const bookIds: number[] = [];
    const paths: string[] = [];
    for (const label of ['First', 'Second']) {
      const selectedMetadata = { title: `${label} Edited Title`, authors: [`${label} Edited Author`], publishedYear: 2024 };
      const row = await createBookDockRow(context, {
        fileName: `${label.toLowerCase()}-root.fb2`,
        content: buildFb2Fixture({ title: `${label} Embedded Title`, authors: [`${label} Embedded Author`] }),
        selectedMetadata,
        targetLibraryId: destination.libraryId,
        targetFolderId: destination.libraryFolderId,
      });
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/book-dock/finalize',
        headers: authHeader(context.adminToken),
        payload: { fileIds: [row.id] },
      });
      expect(response.statusCode).toBe(201);
      const result = response.json() as BookDockFinalizeResult;
      expect(result).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
      const bookId = result.results[0]!.bookId!;
      expect(bookIds).not.toContain(bookId);
      bookIds.push(bookId);
      const path = join(destination.folderPath, `${selectedMetadata.title} - ${selectedMetadata.authors[0]} - 2024.fb2`);
      paths.push(path);
      expect(await fileExists(path)).toBe(true);
      expect(await getBookDockRow(context, row.id)).toBeUndefined();

      if (fileWriteEnabled) {
        await waitForCondition(async () => {
          expect((await parseFb2File(path))?.title).toBe(selectedMetadata.title);
          const [log] = await context.db
            .select({ status: schema.fileWriteLog.status })
            .from(schema.fileWriteLog)
            .where(eq(schema.fileWriteLog.bookId, bookId))
            .limit(1);
          expect(log?.status).toBe('success');
        });
      } else {
        expect((await parseFb2File(path))?.title).toBe(`${label} Embedded Title`);
      }

      if (label === 'First') {
        await context.db.insert(schema.userBookStatus).values({ userId: reader.userId, bookId, status: 'reading', source: 'manual' });
      }
    }

    const readBooks = () =>
      context.db
        .select({
          id: schema.books.id,
          status: schema.books.status,
          folderPath: schema.books.folderPath,
          title: schema.bookMetadata.title,
          primaryFileId: schema.books.primaryFileId,
        })
        .from(schema.books)
        .innerJoin(schema.bookMetadata, eq(schema.bookMetadata.bookId, schema.books.id))
        .where(eq(schema.books.libraryId, destination.libraryId))
        .orderBy(schema.books.id);
    const beforeScan = await readBooks();
    expect(beforeScan).toHaveLength(2);
    expect(beforeScan.map((book) => book.id)).toEqual(bookIds);
    expect(beforeScan.map((book) => book.title)).toEqual(['First Edited Title', 'Second Edited Title']);
    expect(beforeScan.map((book) => book.folderPath)).toEqual(paths);
    const readFiles = () =>
      context.db
        .select({ bookId: schema.bookFiles.bookId, publicId: schema.bookFiles.publicId, path: schema.bookFiles.absolutePath })
        .from(schema.bookFiles)
        .where(inArray(schema.bookFiles.bookId, bookIds))
        .orderBy(schema.bookFiles.bookId);
    const beforeFiles = await readFiles();
    expect(beforeFiles.map(({ bookId, path }) => ({ bookId, path }))).toEqual(bookIds.map((bookId, index) => ({ bookId, path: paths[index] })));

    for (let scan = 0; scan < 2; scan++) {
      const { jobId } = await context.app.get(ScannerService).startScan(destination.libraryId, 'manual', true);
      await waitForCondition(async () => {
        const [job] = await context.db.select().from(schema.scanJobs).where(eq(schema.scanJobs.id, jobId)).limit(1);
        expect(job).toMatchObject({ status: 'completed', addedCount: 0, missingCount: 0 });
      });
      expect(await readBooks()).toEqual(beforeScan);
      expect(await readFiles()).toEqual(beforeFiles);
      const statuses = await context.db
        .select({ bookId: schema.userBookStatus.bookId, status: schema.userBookStatus.status, source: schema.userBookStatus.source })
        .from(schema.userBookStatus)
        .where(inArray(schema.userBookStatus.bookId, bookIds));
      expect(statuses).toEqual([{ bookId: bookIds[0], status: 'reading', source: 'manual' }]);
    }
  });

  it('finalize files a book_per_file library under the shipped default pattern folders', async () => {
    const destination = await createLibraryWithFolder(context, { mode: 'book_per_file' });

    const bookDockRow = await createBookDockRow(context, {
      fileName: 'per-file-default-pattern.fb2',
      selectedMetadata: {
        title: 'Caliban Cove',
        authors: ['S.D. Perry'],
        seriesName: 'Resident Evil',
        seriesIndex: '2',
        publishedYear: 2012,
      },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const previewResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/preview-names',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [bookDockRow.id] },
    });

    expect(previewResponse.statusCode).toBe(201);
    const preview = previewResponse.json() as Array<{ fileId: number; newName: string }>;
    expect(preview[0]?.newName).toBe('S.D. Perry/Resident Evil/02. Caliban Cove (2012).fb2');

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [bookDockRow.id] },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(body.results[0]?.newName).toBe(preview[0]?.newName);

    const finalizedBookId = body.results[0]!.bookId!;
    const [book] = await context.db
      .select({ folderPath: schema.books.folderPath })
      .from(schema.books)
      .where(eq(schema.books.id, finalizedBookId))
      .limit(1);
    const [bookFile] = await context.db
      .select({ absolutePath: schema.bookFiles.absolutePath, relPath: schema.bookFiles.relPath })
      .from(schema.bookFiles)
      .where(eq(schema.bookFiles.bookId, finalizedBookId))
      .limit(1);

    const expectedPath = join(destination.folderPath, 'S.D. Perry', 'Resident Evil', '02. Caliban Cove (2012).fb2');
    expect(bookFile?.absolutePath).toBe(expectedPath);
    expect(bookFile?.relPath).toBe('S.D. Perry/Resident Evil/02. Caliban Cove (2012).fb2');
    expect(await fileExists(expectedPath)).toBe(true);
    expect(await fileExists(join(destination.folderPath, '02. Caliban Cove (2012).fb2'))).toBe(false);
    expect(book?.folderPath).toBe(expectedPath);
  });

  it.each([
    { title: 'Folder Only', fileNamingPattern: '<{series}|{title}>/', fileName: 'Some.Series.v01.2024.Digital.epub' },
    { title: 'Original Filename', fileNamingPattern: '{title}/{originalFilename}', fileName: 'request-42-Volume-2.epub' },
  ])('preserves the release filename when filing a single requested file with $fileNamingPattern', async ({ title, fileNamingPattern, fileName }) => {
    const destination = await createLibraryWithFolder(context, { mode: 'book_per_file', allowedFormats: ['epub'] });
    await context.db.update(schema.libraries).set({ fileNamingPattern }).where(eq(schema.libraries.id, destination.libraryId));

    const headers = authHeader(context.adminToken);
    const submit = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-requests',
      headers,
      payload: { title, mediaKind: 'ebook', targetLibraryId: destination.libraryId, targetFolderId: destination.libraryFolderId },
    });
    expect(submit.statusCode).toBe(201);
    const requestId = submit.json().request.id as number;
    const contentPath = await createEpubFixture(directDownloadRoot(context.fixture.booksPath), `${requestId}/${fileName}`, { title });
    const [download] = await context.db
      .insert(schema.bookRequestDownloads)
      .values({ requestId, source: 'direct_url', status: 'importing', releaseTitle: title, contentPath })
      .returning();
    expect(await context.app.get(RequestImportService).importDownload(download!)).toBe(true);

    await waitForCondition(async () => {
      const state = await context.app.inject({ method: 'GET', url: `/api/v1/book-requests/${requestId}`, headers });
      expect(state.json()).toMatchObject({ status: 'available' });
    });
    expect(await readdir(join(destination.folderPath, title))).toEqual([fileName]);
    expect(await readdir(context.fixture.bookDockPath)).toEqual([]);
  });

  /**
   * Issue 2437: a Usenet release with anything beside its book was filed under SABnzbd's job name with
   * every sidecar it came with. The scans are the other half: a cover left in the folder named after
   * the old file would be dropped by the first one.
   */
  it('files a requested Usenet ebook by the pattern, without its release junk, and scans leave it alone', async () => {
    const title = 'Requested from Usenet';
    const clientKey = 'a'.repeat(64);
    const destination = await createLibraryWithFolder(context, { allowedFormats: ['epub'] });
    await context.db
      .update(schema.libraries)
      .set({ fileNamingPattern: '{title}/{title} filed' })
      .where(eq(schema.libraries.id, destination.libraryId));

    const downloadsPath = join(context.fixture.rootPath, `sabnzbd-${randomUUID()}`);
    const [client] = await context.db
      .insert(schema.downloadClients)
      .values({ name: `SABnzbd ${randomUUID()}`, adapterType: 'sabnzbd', baseUrl: 'http://127.0.0.1:9/sabnzbd' })
      .returning();
    await context.db
      .insert(schema.downloadClientPathMappings)
      .values({ downloadClientId: client!.id, remotePath: '/downloads', localPath: downloadsPath });
    const job = `bookorbit-${client!.id}-${clientKey}-Author-Title.2025.EPUB`;
    const release = join(downloadsPath, job);
    await createEpubFixture(downloadsPath, `${job}/${job}.epub`, { title });
    const cover = await sharp({ create: { width: 24, height: 24, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer();
    await mkdir(join(release, job), { recursive: true });
    await writeFile(join(release, job, 'cover.jpg'), cover);
    for (const junk of ['release.nfo', 'release_1.nfo', 'file_id.diz', 'file_id_1.diz']) await writeFile(join(release, junk), 'junk');
    const releaseFiles = (await readdir(release)).sort();

    const headers = authHeader(context.adminToken);
    const submit = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-requests',
      headers,
      payload: { title, mediaKind: 'ebook', targetLibraryId: destination.libraryId, targetFolderId: destination.libraryFolderId },
    });
    expect(submit.statusCode).toBe(201);
    const requestId = submit.json().request.id as number;
    const [download] = await context.db
      .insert(schema.bookRequestDownloads)
      .values({
        requestId,
        downloadClientId: client!.id,
        clientKey,
        source: 'nzb_file',
        status: 'importing',
        releaseTitle: title,
        contentPath: `/downloads/${job}`,
      })
      .returning();
    expect(await context.app.get(RequestImportService).importDownload(download!)).toBe(true);

    await waitForCondition(async () => {
      const state = await context.app.inject({ method: 'GET', url: `/api/v1/book-requests/${requestId}`, headers });
      expect(state.json()).toMatchObject({ status: 'available' });
    });

    const bookFolder = join(destination.folderPath, title);
    const filed = ['cover.jpg', `${title} filed.epub`].sort();
    const readFiled = () =>
      context.db
        .select({ bookId: schema.bookFiles.bookId, path: schema.bookFiles.absolutePath, role: schema.bookFiles.role })
        .from(schema.bookFiles)
        .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
        .where(eq(schema.books.libraryId, destination.libraryId))
        .orderBy(schema.bookFiles.absolutePath);
    expect((await readdir(bookFolder)).sort()).toEqual(filed);
    const before = await readFiled();
    expect(before.map((file) => file.path).sort()).toEqual(filed.map((name) => join(bookFolder, name)));
    expect(new Set(before.map((file) => file.bookId)).size).toBe(1);
    expect(await readdir(context.fixture.bookDockPath)).toEqual([]);
    expect((await readdir(release)).sort()).toEqual(releaseFiles);

    for (let scan = 0; scan < 2; scan++) {
      const { jobId } = await context.app.get(ScannerService).startScan(destination.libraryId, 'manual', true);
      await waitForCondition(async () => {
        const [scanJob] = await context.db.select().from(schema.scanJobs).where(eq(schema.scanJobs.id, jobId)).limit(1);
        expect(scanJob).toMatchObject({ status: 'completed', addedCount: 0, missingCount: 0 });
      });
      expect(await readFiled()).toEqual(before);
    }
  });

  /** "Preferred only" used to leave the other format in the dock, where the next scan took it in as a new book. */
  it.each(['requested', 'dropped by hand'] as const)('settles the format "preferred only" does not keep of a book %s', async (origin) => {
    const requested = origin === 'requested';
    const title = `Preferred only ${origin}`;
    const destination = await createLibraryWithFolder(context, { allowedFormats: ['fb2', 'pdf'] });
    await context.db
      .update(schema.libraries)
      .set({ formatPriority: ['pdf', 'fb2'], fileNamingPattern: '{title}/{title}' })
      .where(eq(schema.libraries.id, destination.libraryId));
    const importFormats = vi.spyOn(context.app.get(AppSettingsService), 'getBookRequestImportFormats').mockResolvedValue('preferred');
    const headers = authHeader(context.adminToken);
    const rescan = () => context.app.inject({ method: 'POST', url: '/api/v1/book-dock/rescan', headers });
    const dock = await realpath(context.fixture.bookDockPath);
    const old = new Date(Date.now() - 120_000);

    try {
      const directory = requested ? join(directDownloadRoot(context.fixture.booksPath), randomUUID()) : join(dock, 'Dropped');
      await mkdir(directory, { recursive: true });
      const fb2Path = join(directory, 'book.fb2');
      await writeFile(fb2Path, buildFb2Fixture({ title }));
      const pdfPath = await createPdfFixture(directory, 'book.pdf', title);
      for (const path of [fb2Path, pdfPath]) await utimes(path, old, old);

      if (requested) {
        const submit = await context.app.inject({
          method: 'POST',
          url: '/api/v1/book-requests',
          headers,
          payload: { title, mediaKind: 'ebook', targetLibraryId: destination.libraryId, targetFolderId: destination.libraryFolderId },
        });
        expect(submit.statusCode).toBe(201);
        const requestId = submit.json().request.id as number;
        const [download] = await context.db
          .insert(schema.bookRequestDownloads)
          .values({ requestId, source: 'direct_url', status: 'importing', releaseTitle: title, contentPath: directory })
          .returning();
        expect(await context.app.get(RequestImportService).importDownload(download!)).toBe(true);
        await waitForCondition(async () => {
          const state = await context.app.inject({ method: 'GET', url: `/api/v1/book-requests/${requestId}`, headers });
          expect(state.json()).toMatchObject({ status: 'available' });
        });
      } else {
        expect((await rescan()).statusCode).toBe(204);
        const [row] = await context.db.select().from(schema.bookDockFiles);
        await waitForBookDockStatus(context, row!.id, ['ready']);
        const response = await context.app.inject({
          method: 'POST',
          url: '/api/v1/book-dock/finalize',
          headers,
          payload: { fileIds: [row!.id], defaultLibraryId: destination.libraryId, defaultFolderId: destination.libraryFolderId },
        });
        expect(response.json()).toMatchObject({ succeeded: 1, failed: 0 });
      }

      const files = await context.db
        .select({ relPath: schema.bookFiles.relPath, format: schema.bookFiles.format })
        .from(schema.bookFiles)
        .innerJoin(schema.books, eq(schema.books.id, schema.bookFiles.bookId))
        .where(eq(schema.books.libraryId, destination.libraryId));
      expect(files).toEqual([{ relPath: `${title}/${title}.pdf`, format: 'pdf' }]);

      expect((await rescan()).statusCode).toBe(204);
      expect(await context.db.select().from(schema.bookDockFiles)).toEqual([]);
      expect((await readdir(dock, { recursive: true })).sort()).toEqual(requested ? [] : ['Dropped', join('Dropped', 'book.fb2')]);
    } finally {
      importFormats.mockRestore();
    }
  });

  it('finalize treats title duplicates as exact matches instead of wildcard patterns', async () => {
    const destination = await createLibraryWithFolder(context);

    const seedRow = await createBookDockRow(context, {
      fileName: 'seed-wildcard-duplicate.fb2',
      selectedMetadata: { title: 'The Real Title', authors: ['Seed Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const seedResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [seedRow.id] },
    });
    expect(seedResponse.statusCode).toBe(201);
    expect((seedResponse.json() as BookDockFinalizeResult).results[0]?.success).toBe(true);

    const wildcardTitleRow = await createBookDockRow(context, {
      fileName: 'wildcard-title.fb2',
      selectedMetadata: { title: 'The %', authors: ['Wildcard Author'] },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: { fileIds: [wildcardTitleRow.id] },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(body.results[0]).toMatchObject({ fileId: wildcardTitleRow.id, success: true });
    expect(body.results[0]?.isDuplicate).toBeUndefined();
  });

  it('finalize selectAll honors status/search filters and excluded ids', async () => {
    const destination = await createLibraryWithFolder(context);

    const selected = await createBookDockRow(context, {
      fileName: 'batch-finalize-target-1.fb2',
      selectedMetadata: { title: 'Batch Finalize 1' },
      status: 'ready',
    });
    const excluded = await createBookDockRow(context, {
      fileName: 'batch-finalize-target-2.fb2',
      selectedMetadata: { title: 'Batch Finalize 2' },
      status: 'ready',
    });
    const unselected = await createBookDockRow(context, {
      fileName: 'other-finalize-target.fb2',
      selectedMetadata: { title: 'Other Finalize Target' },
      status: 'ready',
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        selectAll: true,
        status: 'ready',
        search: 'batch-finalize-target',
        excludedIds: [excluded.id],
        defaultLibraryId: destination.libraryId,
        defaultFolderId: destination.libraryFolderId,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(await getBookDockRow(context, selected.id)).toBeUndefined();
    expect(await getBookDockRow(context, excluded.id)).toBeDefined();
    expect(await getBookDockRow(context, unselected.id)).toBeDefined();
  });

  it('finalize marks missing file ids as failures instead of silently skipping them', async () => {
    const destination = await createLibraryWithFolder(context);
    const successfulRow = await createBookDockRow(context, {
      fileName: 'missing-id-success.fb2',
      selectedMetadata: { title: 'Missing Id Success' },
      targetLibraryId: destination.libraryId,
      targetFolderId: destination.libraryFolderId,
    });
    const missingId = successfulRow.id + 50_000;

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [successfulRow.id, missingId],
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 2, succeeded: 1, failed: 1 });
    expect(body.results.find((result) => result.fileId === missingId)).toMatchObject({
      success: false,
      message: 'Library Dock file not found',
    });
    expect(await getBookDockRow(context, successfulRow.id)).toBeUndefined();
  });

  it('enforces Book Dock permission and library access for finalize', async () => {
    const noPermissionUser = await createUserAndLogin(context);
    const accessOnlyUser = await createUserAndLogin(context, {
      permissions: [Permission.BookDockAccess],
    });
    const withPermissionUser = await createUserAndLogin(context, {
      permissions: [Permission.BookDockAccess, Permission.LibraryUpload],
    });
    const destination = await createLibraryWithFolder(context);
    const bookDockRow = await createBookDockRow(context, {
      fileName: 'permission-check.fb2',
      selectedMetadata: { title: 'Permission Check' },
      status: 'ready',
      uploadedBy: withPermissionUser.userId,
    });

    const forbiddenSummary = await context.app.inject({
      method: 'GET',
      url: '/api/v1/book-dock/summary',
      headers: authHeader(noPermissionUser.accessToken),
    });
    expect(forbiddenSummary.statusCode).toBe(403);

    const allowedSummary = await context.app.inject({
      method: 'GET',
      url: '/api/v1/book-dock/summary',
      headers: authHeader(withPermissionUser.accessToken),
    });
    expect(allowedSummary.statusCode).toBe(200);

    const missingUploadPermission = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(accessOnlyUser.accessToken),
      payload: {
        fileIds: [bookDockRow.id],
        defaultLibraryId: destination.libraryId,
        defaultFolderId: destination.libraryFolderId,
      },
    });
    expect(missingUploadPermission.statusCode).toBe(403);
    expect(missingUploadPermission.json()).toMatchObject({ message: `Missing permission: ${Permission.LibraryUpload}` });

    const noAccessFinalize = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(withPermissionUser.accessToken),
      payload: {
        fileIds: [bookDockRow.id],
        defaultLibraryId: destination.libraryId,
        defaultFolderId: destination.libraryFolderId,
      },
    });

    expect(noAccessFinalize.statusCode).toBe(201);
    const noAccessBody = noAccessFinalize.json() as BookDockFinalizeResult;
    expect(noAccessBody).toMatchObject({ total: 1, succeeded: 0, failed: 1 });
    expect(noAccessBody.results[0]?.message).toContain('No access to this library');
    expect(await getBookDockRow(context, bookDockRow.id)).toBeDefined();

    await grantLibraryAccess(context, withPermissionUser.userId, destination.libraryId);

    const withAccessFinalize = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(withPermissionUser.accessToken),
      payload: {
        fileIds: [bookDockRow.id],
        defaultLibraryId: destination.libraryId,
        defaultFolderId: destination.libraryFolderId,
      },
    });

    expect(withAccessFinalize.statusCode).toBe(201);
    expect(withAccessFinalize.json()).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(await getBookDockRow(context, bookDockRow.id)).toBeUndefined();
  });

  it('rejects invalid request payloads and supports retry-fetch recovery', async () => {
    const invalidPayloadResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/bulk-edit',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [123],
        fields: { title: 'Invalid' },
        enabledFields: ['title'],
        mergeArrays: false,
        unexpected: true,
      },
    });

    expect(invalidPayloadResponse.statusCode).toBe(400);
    const invalidBody = invalidPayloadResponse.json() as { message?: string[] };
    expect(invalidBody.message).toContain('property unexpected should not exist');

    const targetValidationResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/set-target',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [],
        targetLibraryId: 1,
      },
    });

    expect(targetValidationResponse.statusCode).toBe(400);
    expect(targetValidationResponse.json()).toMatchObject({
      message: 'targetLibraryId and targetFolderId must both be set or both be null',
    });

    const finalizeValidationResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [123],
        defaultLibraryId: 1,
      },
    });

    expect(finalizeValidationResponse.statusCode).toBe(400);
    expect(finalizeValidationResponse.json()).toMatchObject({
      message: expect.arrayContaining(['defaultLibraryId and defaultFolderId must either both be provided or both be omitted']),
    });

    const bypassValidationResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [123],
        overrides: [{ fileId: 123, skipDuplicateCheck: true }],
      },
    });

    expect(bypassValidationResponse.statusCode).toBe(400);
    expect(bypassValidationResponse.json()).toMatchObject({
      message: expect.arrayContaining(['overrides.0.property skipDuplicateCheck should not exist']),
    });

    const retriableErrorRow = await createBookDockRow(context, {
      fileName: 'retry-fetch.fb2',
      status: 'error',
      errorMessage: 'Previous metadata failure',
      content: buildFb2Fixture({
        title: 'Retry Fetch Title',
        authors: ['Retry Author'],
      }),
    });
    const nonErrorRow = await createBookDockRow(context, {
      fileName: 'retry-ignore.fb2',
      status: 'ready',
    });

    const retryResponse = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/files/retry-fetch',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [retriableErrorRow.id, nonErrorRow.id],
      },
    });

    expect(retryResponse.statusCode).toBe(201);
    expect(retryResponse.json()).toEqual({ total: 2, queued: 1 });

    const retried = await waitForBookDockStatus(context, retriableErrorRow.id, ['ready']);
    expect(retried.errorMessage).toBeNull();
  });

  it('rejects unsupported upload formats', async () => {
    const response = await uploadBookDockFile(context, {
      token: context.adminToken,
      fileName: 'unsupported.txt',
      content: 'not a supported book format',
      contentType: 'text/plain',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      message: expect.stringContaining('Unsupported file type .txt'),
    });
  });

  it('returns destination validation failure when folder does not belong to selected library', async () => {
    const destinationA = await createLibraryWithFolder(context);
    const destinationB = await createLibraryWithFolder(context);
    const row = await createBookDockRow(context, {
      fileName: 'folder-mismatch.fb2',
      selectedMetadata: { title: 'Folder Mismatch' },
    });

    const response = await context.app.inject({
      method: 'POST',
      url: '/api/v1/book-dock/finalize',
      headers: authHeader(context.adminToken),
      payload: {
        fileIds: [row.id],
        defaultLibraryId: destinationA.libraryId,
        defaultFolderId: destinationB.libraryFolderId,
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json() as BookDockFinalizeResult;
    expect(body).toMatchObject({ total: 1, succeeded: 0, failed: 1 });
    expect(body.results[0]?.message).toContain('Folder does not belong to this library');
    expect(await getBookDockRow(context, row.id)).toBeDefined();
  });
});
