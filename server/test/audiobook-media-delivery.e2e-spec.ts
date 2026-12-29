import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { eq } from 'drizzle-orm';
import type { AudiobookManifest, EpubMediaOverlayPlaylist } from '@bookorbit/types';

import { audiobookProgress, bookFileAudioTimelines, bookFiles, bookMetadata, books } from '../src/db/schema';
import { EpubMediaOverlayBackfillService } from '../src/modules/book/epub-media-overlay-backfill.service';
import { closeE2EContext, createE2EContext, seedLibrary, triggerAndWaitForLibraryScan, type E2EContext } from './e2e/app-harness';

const run = promisify(execFile);
const requireInstaller = createRequire(__filename);
const ffmpeg = (requireInstaller('@ffmpeg-installer/ffmpeg') as { path: string }).path;
const oldCheck = new Date('2000-01-01T00:00:00Z');

async function writeEpub(path: string, title: string, audio: [Buffer | null, Buffer | null]) {
  const zip = new ZipWriter(new Uint8ArrayWriter());
  const entries = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml':
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OPS/book.opf': `<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:${title}</dc:identifier><dc:title>${title}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta><meta property="media:duration">00:00:12</meta><meta property="media:duration" refines="#smil">00:00:12</meta></metadata>
      <manifest>
        <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml" media-overlay="smil"/>
        <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        <item id="smil" href="chapter.smil" media-type="application/smil+xml"/>
        <item id="first" href="track1.m4a" media-type="audio/mp4"/>
        <item id="second" href="track2.m4a" media-type="audio/mp4"/>
      </manifest>
      <spine><itemref idref="chapter"/></spine>
    </package>`,
    'OPS/chapter.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body><div><p id="intro">The first sentence.</p><p id="later">The next sentence.</p></div></body></html>',
    'OPS/nav.xhtml':
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">Chapter</a></li></ol></nav></body></html>',
    'OPS/chapter.smil':
      '<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><seq><par><text src="chapter.xhtml#intro"/><audio src="track1.m4a" clipBegin="0s" clipEnd="6s"/></par><par><text src="chapter.xhtml#later"/><audio src="track2.m4a" clipBegin="0s" clipEnd="6s"/></par></seq></body></smil>',
  };
  for (const [name, content] of Object.entries(entries)) {
    await zip.add(name, new Uint8ArrayReader(Buffer.from(content)), { level: 0, useWebWorkers: false });
  }
  for (const [index, bytes] of audio.entries()) {
    if (bytes !== null) await zip.add(`OPS/track${index + 1}.m4a`, new Uint8ArrayReader(bytes), { level: 0, useWebWorkers: false });
  }
  await writeFile(path, await zip.close());
}

describe('Audiobook and EPUB narration delivery (e2e)', { timeout: 60_000 }, () => {
  let ctx: E2EContext;
  let root: string;
  let audioPath: string;
  let audioBytes: Buffer;
  let assetUrl: string;

  async function getFile(id: number) {
    const [file] = await ctx.db.select().from(bookFiles).where(eq(bookFiles.id, id));
    return file!;
  }

  async function readEpub(title: string) {
    const [book] = await ctx.db
      .select({ id: books.id })
      .from(books)
      .where(eq(books.folderPath, join(root, title)));
    const files = await ctx.db.select().from(bookFiles).where(eq(bookFiles.bookId, book!.id));
    const file = files.find((candidate) => candidate.format === 'epub')!;
    return {
      bookId: book!.id,
      file,
      url: `/api/v1/epub/${book!.id}/media-overlay`,
      query: `?fileId=${file.id}`,
    };
  }

  function get(url: string, headers: Record<string, string> = {}) {
    return ctx.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${ctx.adminToken}`, ...headers } });
  }

  beforeAll(async () => {
    ctx = await createE2EContext({ isolateAppData: true, compress: true, realMetadata: true });
    root = await mkdtemp(join(tmpdir(), 'bookorbit-media-delivery-'));
    const stripped = join(root, 'Stripped');
    await mkdir(stripped);
    audioPath = join(stripped, 'Stripped.m4b');
    await run(ffmpeg, [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=12',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      audioPath,
    ]);
    audioBytes = await readFile(audioPath);
    expect(audioBytes.length).toBeGreaterThan(65_536);
    await writeEpub(join(stripped, 'Stripped.epub'), 'Stripped', [null, null]);
    for (const [title, resources] of [
      ['Intact', [audioBytes, audioBytes]],
      ['Partial', [null, audioBytes]],
      ['Empty', [Buffer.alloc(0), Buffer.alloc(0)]],
    ] satisfies Array<[string, [Buffer | null, Buffer | null]]>) {
      await mkdir(join(root, title));
      await writeEpub(join(root, title, `${title}.epub`), title, resources);
    }

    const versions = join(root, 'Versions');
    await mkdir(versions);
    const m4b = join(versions, 'Book.m4b');
    await run(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=12', '-c:a', 'aac', m4b]);
    await run(ffmpeg, ['-nostdin', '-v', 'error', '-i', m4b, '-c:a', 'libopus', join(versions, 'Book.opus')]);
    const recording = await readFile(m4b);
    await writeEpub(join(versions, 'Book.epub'), 'Versions', [recording, recording]);

    const { libraryId } = await seedLibrary(ctx.db, { rootPath: root, mode: 'book_per_folder' });
    await triggerAndWaitForLibraryScan(ctx, libraryId);
    const { bookId } = await readEpub('Stripped');
    const response = await get(`/api/v1/audiobooks/${bookId}/manifest`);
    expect(response.statusCode).toBe(200);
    const [asset] = response.json<AudiobookManifest>().assets;
    expect(asset!.durationMs).toBe(12_000);
    assetUrl = `/api/v1/audiobooks/${bookId}/assets/${asset!.assetId}/content`;
  });

  afterAll(async () => {
    if (ctx) await closeE2EContext(ctx);
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('plays one recording once when M4B and Opus encodings sit beside its read-along EPUB', async () => {
    const { bookId, file } = await readEpub('Versions');
    const progressUrl = `/api/v1/books/files/${file.id}/progress`;
    const detail = (await get(`/api/v1/books/${bookId}`)).json();
    expect(detail.files.map((file: { format: string }) => file.format)).toEqual(['epub', 'm4b', 'opus']);
    const [stored] = await ctx.db.select({ duration: bookMetadata.durationSeconds }).from(bookMetadata).where(eq(bookMetadata.bookId, bookId));
    expect(stored?.duration).toBe(12);
    expect(detail.audioMetadata.durationSeconds).toBe(12);
    expect(detail.readAloudSync).toMatchObject({ state: 'enabled', audioDurationSeconds: 12, overlayDurationSeconds: 12 });
    expect((await get(`/api/v1/books/${bookId}/read-aloud-sync`)).json()).toEqual(detail.readAloudSync);

    const url = `/api/v1/audiobooks/${bookId}`;
    const manifest = (await get(url + '/manifest')).json<AudiobookManifest>();
    expect(manifest.totalDurationMs).toBe(12_000);
    expect(manifest.assets).toEqual([expect.objectContaining({ format: 'm4b', durationMs: 12_000 })]);
    expect(manifest.chapters).toEqual([]);
    const assetId = manifest.assets[0]!.assetId;
    const files = await ctx.db.select().from(bookFiles).where(eq(bookFiles.bookId, bookId));
    const alternate = 'aud_' + files.find((file) => file.format === 'opus')!.publicId;
    expect((await get(url + '/assets/' + alternate + '/content')).statusCode).toBe(200);

    let baseRevision = 0;
    async function savePosition(source: string, positionMs: number, percentage: number) {
      const response = await ctx.app.inject({
        method: 'PUT',
        url: url + '/playback-state',
        headers: { authorization: `Bearer ${ctx.adminToken}` },
        payload: {
          assetId: source,
          positionMs,
          baseRevision,
          manifestRevision: manifest.revision,
          capturedAt: new Date().toISOString(),
          operationId: randomUUID(),
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ assetId, positionMs, percentage, completed: percentage === 100 });
      baseRevision = response.json().revision;
    }
    await savePosition(alternate, 120, 1);
    await savePosition(alternate, 6000, 50);
    expect((await get(progressUrl)).json()).toMatchObject({ positionSeconds: 6, percentage: 50 });

    const saved = await ctx.app.inject({
      method: 'POST',
      url: progressUrl,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: {
        source: 'narration',
        percentage: 75,
        positionSeconds: 9,
        mediaOverlayFragment: 'OPS/chapter.xhtml#later',
        mediaOverlaySectionIndex: 0,
      },
    });
    expect([200, 201, 204]).toContain(saved.statusCode);
    const resumed = (await get(url + '/playback-state')).json();
    expect(resumed).toMatchObject({ assetId, positionMs: 9000, percentage: 75 });
    baseRevision = resumed.revision;

    await savePosition(assetId, 6000, 50);
    await savePosition(assetId, 12000, 100);
    expect((await get(url + '/playback-state')).json()).toMatchObject({ assetId, percentage: 100, completed: true });
    expect((await get(`/api/v1/books/${bookId}`)).json().readStatus.status).toBe('read');
  });

  it('serves exact bytes for full, closed, open, clamped and suffix requests', async () => {
    const size = audioBytes.length;
    const full = await get(assetUrl);
    expect(full.statusCode).toBe(200);
    expect(full.rawPayload.equals(audioBytes)).toBe(true);
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers['content-type']).toBe('audio/mp4');
    expect(full.headers['content-disposition']).toContain('Stripped.m4b');
    for (const [range, start, end] of [
      ['bytes=0-15', 0, 15],
      ['bytes=100-', 100, size - 1],
      ['bytes=0-999999999', 0, size - 1],
      ['bytes=-65536', size - 65_536, size - 1],
      ['BYTES=0-15', 0, 15],
    ] as const) {
      const result = await get(assetUrl, { range, 'accept-encoding': 'gzip, br' });
      expect(result.statusCode, range).toBe(206);
      expect(result.headers['content-range']).toBe(`bytes ${start}-${end}/${size}`);
      expect(Number(result.headers['content-length'])).toBe(end - start + 1);
      expect(result.headers['content-encoding']).toBeUndefined();
      expect(result.rawPayload.equals(audioBytes.subarray(start, end + 1))).toBe(true);
    }

    const beyond = await get(assetUrl, { range: `bytes=${size}-` });
    expect(beyond.statusCode).toBe(416);
    expect(beyond.headers['content-range']).toBe(`bytes */${size}`);
  });

  it('resumes only against the current file validator', async () => {
    const full = await get(assetUrl);
    const etag = full.headers.etag as string;
    const lastModified = full.headers['last-modified'] as string;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(Number.isFinite(Date.parse(lastModified))).toBe(true);
    expect((await get(assetUrl, { 'if-none-match': etag })).statusCode).toBe(304);
    const range = 'bytes=100-199';
    for (const validator of [etag, lastModified]) {
      const resumed = await get(assetUrl, { range, 'if-range': validator });
      expect(resumed.statusCode).toBe(206);
      expect(resumed.rawPayload.equals(audioBytes.subarray(100, 200))).toBe(true);
    }

    const current = await stat(audioPath);
    await utimes(audioPath, current.atime, new Date(current.mtimeMs + 10_000));
    const stale = await get(assetUrl, { range, 'if-range': etag });
    expect(stale.statusCode).toBe(200);
    expect(stale.headers.etag).not.toBe(etag);
    expect(stale.headers['content-range']).toBeUndefined();
    expect(stale.rawPayload.equals(audioBytes)).toBe(true);
  });

  it.each([
    ['Stripped', false, [404, 404]],
    ['Empty', false, [404, 404]],
    ['Intact', true, [200, 200]],
    ['Partial', true, [404, 200]],
  ] as const)('reports %s narration from the audio entries actually in the ZIP', async (title, available, audioStatuses) => {
    const { file, url, query } = await readEpub(title);
    expect(file.mediaOverlayAvailable).toBe(available);
    expect(file.mediaOverlayDurationSeconds).toBe(available ? 12 : null);
    const response = await get(url + query);
    expect(response.statusCode).toBe(200);
    const playlist = response.json<EpubMediaOverlayPlaylist>();
    expect(playlist.items.map(({ textFragment }) => textFragment)).toEqual(available ? ['intro', 'later'] : []);
    expect(playlist.durationSeconds).toBe(available ? 12 : null);
    for (const [index, expected] of audioStatuses.entries()) {
      const audio = await get(`${url}/file/OPS/track${index + 1}.m4a${query}`);
      expect(audio.statusCode).toBe(expected);
      if (expected === 200) expect(audio.rawPayload.equals(audioBytes)).toBe(true);
    }
  });

  it('blocks sync from stale positives and repairs them without rewriting saved reading progress', async () => {
    const stripped = await readEpub('Stripped');
    const intact = await readEpub('Intact');
    for (const { file } of [stripped, intact]) {
      await ctx.db
        .update(bookFiles)
        .set({ mediaOverlayAvailable: true, mediaOverlayCheckedAt: oldCheck, mediaOverlayDurationSeconds: 12 })
        .where(eq(bookFiles.id, file.id));
    }
    const snapshot = await getFile(intact.file.id);
    const stats = await stat(stripped.file.absolutePath);
    await ctx.db
      .insert(bookFileAudioTimelines)
      .values({ fileId: stripped.file.id, sizeBytes: stats.size, mtimeMs: stats.mtimeMs, totalSeconds: 12 })
      .onConflictDoNothing();

    const progressUrl = `/api/v1/books/files/${stripped.file.id}/progress`;
    const saved = await ctx.app.inject({
      method: 'POST',
      url: progressUrl,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
      payload: { percentage: 50, cfi: 'epubcfi(/6/2!/4/2/4/1:0)', source: 'text' },
    });
    expect([200, 201, 204]).toContain(saved.statusCode);
    expect(await ctx.db.select().from(audiobookProgress).where(eq(audiobookProgress.bookId, stripped.bookId))).toEqual([]);

    const backfill = ctx.app.get(EpubMediaOverlayBackfillService);
    const offlinePath = intact.file.absolutePath + '.offline';
    await rename(intact.file.absolutePath, offlinePath);
    try {
      await backfill.runOnce();
      expect(await getFile(intact.file.id)).toMatchObject({ mediaOverlayAvailable: true, mediaOverlayCheckedAt: oldCheck });
      expect(await getFile(stripped.file.id)).toMatchObject({ mediaOverlayAvailable: false, mediaOverlayDurationSeconds: null });
      expect(await ctx.db.select().from(bookFileAudioTimelines).where(eq(bookFileAudioTimelines.fileId, stripped.file.id))).toEqual([]);
    } finally {
      await rename(offlinePath, intact.file.absolutePath);
    }
    await backfill.runOnce();
    const recovered = await getFile(intact.file.id);
    expect(recovered).toMatchObject({ mediaOverlayAvailable: true, mediaOverlayDurationSeconds: 12, updatedAt: snapshot.updatedAt });
    expect(recovered.mediaOverlayCheckedAt!.getTime()).toBeGreaterThan(oldCheck.getTime());
    const result = await get(progressUrl);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ percentage: 50, cfi: 'epubcfi(/6/2!/4/2/4/1:0)' });
  });
});
