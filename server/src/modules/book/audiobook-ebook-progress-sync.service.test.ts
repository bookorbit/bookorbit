import { stat } from 'node:fs/promises';

import { AlignmentTimeline } from '../read-aloud-alignment/alignment-timeline';
import { buildEpubMediaOverlayPlaylistFromFile } from '../reader/epub/epub-media-overlay';
import { AudiobookEbookProgressSyncService } from './audiobook-ebook-progress-sync.service';

vi.mock('node:fs/promises', () => ({ stat: vi.fn() }));
vi.mock('../reader/epub/epub-media-overlay', () => ({ buildEpubMediaOverlayPlaylistFromFile: vi.fn() }));

const mockStat = vi.mocked(stat);
const mockBuildPlaylist = vi.mocked(buildEpubMediaOverlayPlaylistFromFile);

const SOURCE_TIME = new Date('2026-09-19T12:00:00.000Z');

function makeFiles(audioDuration: number | null = 100) {
  return {
    primaryFileId: 20,
    files: [
      {
        id: 10,
        absolutePath: '/library/audio.mp3',
        format: 'mp3',
        role: 'content',
        fileHash: 'audio-hash',
        sortOrder: 0,
        durationSeconds: audioDuration,
        mediaOverlayAvailable: false,
        mediaOverlayDurationSeconds: null,
      },
      {
        id: 20,
        absolutePath: '/library/standard.epub',
        format: 'epub',
        role: 'content',
        fileHash: 'original-epub-hash',
        sortOrder: 1,
        durationSeconds: null,
        mediaOverlayAvailable: false,
        mediaOverlayDurationSeconds: null,
      },
      {
        id: 30,
        absolutePath: '/library/read-along.epub',
        format: 'epub',
        role: 'content',
        fileHash: 'read-aloud-epub-hash',
        sortOrder: 2,
        durationSeconds: null,
        mediaOverlayAvailable: true,
        mediaOverlayDurationSeconds: 100,
      },
    ],
  };
}

function makePlaylist() {
  return {
    bookId: 5,
    fileId: 30,
    durationSeconds: 100,
    sections: [],
    resources: [{ href: 'OPS/audio.mp3', mediaType: 'audio/mpeg', size: 200 }],
    items: [
      {
        index: 0,
        sectionIndex: 0,
        smilHref: 'OPS/chapter.smil',
        textHref: 'OPS/chapter.xhtml',
        textFragment: 'first',
        audioHref: 'OPS/audio.mp3',
        audioMimeType: 'audio/mpeg',
        clipBeginSeconds: 0,
        clipEndSeconds: 50,
        durationSeconds: 50,
        label: null,
      },
      {
        index: 1,
        sectionIndex: 0,
        smilHref: 'OPS/chapter.smil',
        textHref: 'OPS/chapter.xhtml',
        textFragment: 'second',
        audioHref: 'OPS/audio.mp3',
        audioMimeType: 'audio/mpeg',
        clipBeginSeconds: 50,
        clipEndSeconds: 100,
        durationSeconds: 50,
        label: null,
      },
    ],
  };
}

function makePlaylistWithZeroLengthClip() {
  const playlist = makePlaylist();
  return {
    ...playlist,
    items: [
      { ...playlist.items[0]!, textFragment: 'before', clipEndSeconds: 40, durationSeconds: 40 },
      {
        ...playlist.items[1]!,
        textFragment: 'zero',
        clipBeginSeconds: 40,
        clipEndSeconds: 40,
        durationSeconds: 0,
      },
      {
        ...playlist.items[1]!,
        index: 2,
        textFragment: 'after',
        clipBeginSeconds: 40,
        clipEndSeconds: 100,
        durationSeconds: 60,
      },
    ],
  };
}

/**
 * Three sections of one audio track, the middle one holding a clip that has no duration: a Storyteller
 * clip that ends before it begins, which is how it marks the end of an audio track.
 */
function makePlaylistWithUnknownLengthClip() {
  const playlist = makePlaylist();
  const clip = (index: number, fragment: string, begin: number, end: number | null) => ({
    ...playlist.items[0]!,
    index,
    sectionIndex: index,
    textFragment: fragment,
    clipBeginSeconds: begin,
    clipEndSeconds: end,
    durationSeconds: end === null ? null : end - begin,
  });
  return { ...playlist, durationSeconds: 100, items: [clip(0, 'a', 0, 50), clip(1, 'n', 50, null), clip(2, 'b', 50, 100)] };
}

/** A narration that clips three sentences out of a 1000 second track, leaving long stretches of music and silence between them. */
function makeGappedPlaylist() {
  const playlist = makePlaylist();
  const clip = (index: number, fragment: string, begin: number, end: number) => ({
    ...playlist.items[0]!,
    index,
    textFragment: fragment,
    clipBeginSeconds: begin,
    clipEndSeconds: end,
    durationSeconds: end - begin,
  });
  return { ...playlist, durationSeconds: 300, items: [clip(0, 'a', 0, 100), clip(1, 'b', 500, 600), clip(2, 'c', 900, 1000)] };
}

/** A Storyteller read-along EPUB beside the original, with the audiobook never imported. */
function makeFilesWithoutAudio() {
  const files = makeFiles();
  return { ...files, primaryFileId: 30, files: files.files.filter((file) => file.format === 'epub') };
}

function makeFixture(audioDuration = 100, syncFiles: ReturnType<typeof makeFiles> = makeFiles(audioDuration)) {
  const bookRepo = {
    findReadAloudAudioSource: vi.fn().mockResolvedValue(null),
    findRewrittenHashes: vi.fn().mockResolvedValue(new Map()),
    findReadAloudSyncMode: vi.fn().mockResolvedValue('auto'),
    findAudioEbookProgressSyncFiles: vi.fn().mockResolvedValue(syncFiles),
    upsertSyncedEpubProgressIfNewer: vi.fn().mockResolvedValue(true),
    syncKoboReadingStateFromProgress: vi.fn().mockResolvedValue(undefined),
    upsertAudioProgress: vi.fn().mockResolvedValue({ revision: 2 }),
  };
  const positionConverter = {
    fragmentToPositions: vi.fn(({ bookFileId, fragment }: { bookFileId: number; fragment: string }) =>
      Promise.resolve({ status: 'exact', cfi: `epubcfi(${bookFileId}-${fragment})`, koreaderProgress: `/body/${bookFileId}/${fragment}` }),
    ),
    nearestFragmentForPosition: vi.fn().mockResolvedValue({ status: 'exact', fragment: 'second', chapterIndex: 0 }),
  };
  const alignments = {
    findForBook: vi.fn().mockResolvedValue([]),
    timelineOf: vi.fn().mockResolvedValue(null),
    audioAt: vi.fn().mockResolvedValue(null),
  };
  return {
    bookRepo,
    positionConverter,
    alignments,
    service: new AudiobookEbookProgressSyncService(bookRepo as never, positionConverter as never, alignments as never),
  };
}

describe('AudiobookEbookProgressSyncService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ mtimeMs: 1234 } as never);
    mockBuildPlaylist.mockResolvedValue(makePlaylist());
  });

  it('syncs either encoding to the EPUB and resumes the preferred one from text', async () => {
    const book = makeFiles();
    book.files.push({ ...book.files[0]!, id: 11, format: 'm4b', absolutePath: '/library/audio.m4b', fileHash: 'version' });
    const { service, bookRepo } = makeFixture(100, book);
    for (const currentFileId of [10, 11]) {
      await expect(
        service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId, positionSeconds: 75, percentage: 75, syncKobo: false }),
      ).resolves.toBe(true);
      expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenLastCalledWith(
        expect.objectContaining({ fileId: 30, positionSeconds: 75, percentage: 75 }),
      );
    }
    await expect(
      service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId: 30, positionSeconds: 75, percentage: 75, syncKobo: false }),
    ).resolves.toBe(false);
    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 20, percentage: 75, cfi: 'epubcfi(/6/4)', sourceUpdatedAt: SOURCE_TIME }),
    ).resolves.toBe(true);
    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 11, 50, 50, SOURCE_TIME);
  });

  it('maps accepted audiobook progress to both the normal and read-along EPUB', async () => {
    const { service, bookRepo, positionConverter } = makeFixture();

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds: 75,
        percentage: 75,
        syncKobo: true,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledTimes(2);
    // The plain EPUB has no narration to resume, so it gets the text position without a marker.
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        userId: 7,
        fileId: 20,
        percentage: 75,
        positionSeconds: null,
        mediaOverlayFragment: null,
        mediaOverlaySectionIndex: null,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    );
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        userId: 7,
        fileId: 30,
        percentage: 75,
        positionSeconds: 75,
        mediaOverlayFragment: 'OPS/chapter.xhtml#second',
        mediaOverlaySectionIndex: 0,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    );
    expect(bookRepo.syncKoboReadingStateFromProgress).toHaveBeenCalledWith(7, 20, 75, null, null, null, null);
    expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith(
      expect.objectContaining({ bookFileId: 20, sourceBookFileId: 30, fragment: 'second' }),
    );
  });

  it.each([40, 75, 100])('skips a zero-length media-overlay clip when mapping %s seconds', async (positionSeconds) => {
    const { service, bookRepo, positionConverter } = makeFixture();
    mockBuildPlaylist.mockResolvedValueOnce(makePlaylistWithZeroLengthClip());

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds,
        percentage: positionSeconds,
        syncKobo: false,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(positionConverter.fragmentToPositions).toHaveBeenCalledTimes(2);
    expect(positionConverter.fragmentToPositions).toHaveBeenNthCalledWith(1, expect.objectContaining({ fragment: 'after' }));
    expect(positionConverter.fragmentToPositions).toHaveBeenNthCalledWith(2, expect.objectContaining({ fragment: 'after' }));
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledTimes(2);
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        fileId: 20,
        cfi: 'epubcfi(20-after)',
        percentage: positionSeconds,
        positionSeconds: null,
        mediaOverlayFragment: null,
      }),
    );
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        fileId: 30,
        percentage: positionSeconds,
        positionSeconds,
        mediaOverlayFragment: 'OPS/chapter.xhtml#after',
      }),
    );
  });

  it('puts the EPUBs on the sentence an audiobook position falls in when an earlier clip has no duration', async () => {
    const { service, positionConverter } = makeFixture();
    mockBuildPlaylist.mockResolvedValue(makePlaylistWithUnknownLengthClip());

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds: 75,
        percentage: 75,
        syncKobo: false,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(positionConverter.fragmentToPositions).toHaveBeenCalledTimes(2);
    expect(positionConverter.fragmentToPositions).toHaveBeenNthCalledWith(1, expect.objectContaining({ chapterIndex: 2, fragment: 'b' }));
    expect(positionConverter.fragmentToPositions).toHaveBeenNthCalledWith(2, expect.objectContaining({ chapterIndex: 2, fragment: 'b' }));
  });

  it('does not replace or forward a newer EPUB position', async () => {
    const { service, bookRepo } = makeFixture();
    bookRepo.upsertSyncedEpubProgressIfNewer.mockResolvedValue(false);

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds: 25,
        percentage: 25,
        syncKobo: true,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(false);

    expect(bookRepo.syncKoboReadingStateFromProgress).not.toHaveBeenCalled();
  });

  it('maps an EPUB position to revision-safe audiobook progress and the sibling EPUB', async () => {
    const { service, bookRepo, positionConverter } = makeFixture();

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 20,
        percentage: 75,
        cfi: 'epubcfi(/6/4)',
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 50, 50, SOURCE_TIME);
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 30, percentage: 50, positionSeconds: 50, sourceUpdatedAt: SOURCE_TIME }),
    );
    expect(positionConverter.nearestFragmentForPosition).toHaveBeenCalledWith(expect.objectContaining({ bookFileId: 20, sourceBookFileId: 30 }));
  });

  it('keeps both positions when some of the declared narration audio is missing', async () => {
    const playlist = makePlaylist();
    const missingAudio = { href: 'OPS/missing.mp3', mediaType: 'audio/mpeg', size: 0 };
    playlist.items[1]!.audioHref = missingAudio.href;
    playlist.resources.push(missingAudio);
    mockBuildPlaylist.mockResolvedValue(playlist);
    const { service, bookRepo } = makeFixture();

    await expect(service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 30, percentage: 75, cfi: 'epubcfi(/6/4)' })).resolves.toBe(false);
    await expect(
      service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId: 10, positionSeconds: 75, percentage: 75, syncKobo: true }),
    ).resolves.toBe(false);
    expect(bookRepo.upsertAudioProgress).not.toHaveBeenCalled();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('places audiobook progress on the sentence being spoken when the narration leaves gaps in the audio', async () => {
    mockBuildPlaylist.mockResolvedValue(makeGappedPlaylist());
    const { service, bookRepo } = makeFixture(1000);

    await expect(
      service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId: 10, positionSeconds: 550, percentage: 55, syncKobo: false }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 30, positionSeconds: 150, mediaOverlayFragment: 'OPS/chapter.xhtml#b', percentage: 50 }),
    );
  });

  it('moves to the sentence about to be spoken while the audiobook plays through a gap', async () => {
    mockBuildPlaylist.mockResolvedValue(makeGappedPlaylist());
    const { service, bookRepo } = makeFixture(1000);

    await service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId: 10, positionSeconds: 800, percentage: 80, syncKobo: false });

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 30, positionSeconds: 200, mediaOverlayFragment: 'OPS/chapter.xhtml#c' }),
    );
  });

  it('maps an EPUB position to the audiobook second its sentence starts at when the narration leaves gaps', async () => {
    mockBuildPlaylist.mockResolvedValue(makeGappedPlaylist());
    const { service, bookRepo, positionConverter } = makeFixture(1000);
    positionConverter.nearestFragmentForPosition.mockResolvedValue({ status: 'exact', fragment: 'b', chapterIndex: 0 });

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 20, percentage: 40, cfi: 'epubcfi(/6/4)', sourceUpdatedAt: SOURCE_TIME }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 500, 50, SOURCE_TIME);
  });

  it('skips a zero-length clip when propagating an EPUB narration position to a sibling', async () => {
    const { service, bookRepo, positionConverter } = makeFixture();
    mockBuildPlaylist.mockResolvedValueOnce(makePlaylistWithZeroLengthClip());

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 30,
        percentage: 75,
        positionSeconds: 75,
        mediaOverlayFragment: 'OPS/chapter.xhtml#after',
        mediaOverlaySectionIndex: 0,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 75, 75, SOURCE_TIME);
    expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith(
      expect.objectContaining({ bookFileId: 20, sourceBookFileId: 30, fragment: 'after' }),
    );
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 20, cfi: 'epubcfi(20-after)', positionSeconds: null, mediaOverlayFragment: null }),
    );
  });

  it('follows the text position of a plain EPUB that sends back a narration marker an older sync left on it', async () => {
    const { service, bookRepo, positionConverter } = makeFixture();

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 20,
        percentage: 75,
        cfi: 'epubcfi(/6/4)',
        positionSeconds: 10,
        mediaOverlayFragment: 'OPS/chapter.xhtml#first',
        mediaOverlaySectionIndex: 0,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    // The stale marker names 'first' at 10 seconds; the page the reader is on resolves to 'second'.
    expect(positionConverter.nearestFragmentForPosition).toHaveBeenCalledWith(expect.objectContaining({ bookFileId: 20, cfi: 'epubcfi(/6/4)' }));
    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 50, 50, SOURCE_TIME);
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 30, positionSeconds: 50, mediaOverlayFragment: 'OPS/chapter.xhtml#second' }),
    );
  });

  it('writes a read-along position to the plain sibling without a narration marker', async () => {
    const { service, bookRepo } = makeFixture();

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 30, percentage: 75, cfi: 'epubcfi(/6/4)', sourceUpdatedAt: SOURCE_TIME }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 50, 50, SOURCE_TIME);
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledOnce();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({
        fileId: 20,
        percentage: 50,
        positionSeconds: null,
        mediaOverlayFragment: null,
        mediaOverlaySectionIndex: null,
      }),
    );
  });

  it('stops sibling propagation when a newer audiobook state rejects the source write', async () => {
    const { service, bookRepo } = makeFixture();
    bookRepo.upsertAudioProgress.mockResolvedValue(undefined);

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 20,
        percentage: 75,
        cfi: 'epubcfi(/6/4)',
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(false);

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('syncs narration to the audiobook without moving a sibling text position', async () => {
    const { service, bookRepo } = makeFixture();

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 30,
        percentage: 32,
        positionSeconds: 10,
        mediaOverlayFragment: 'OPS/chapter.xhtml#first',
        mediaOverlaySectionIndex: 0,
        sourceUpdatedAt: SOURCE_TIME,
        syncSiblingEpubs: false,
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 10, 10, SOURCE_TIME);
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  describe('when the EPUB visits the last track before Chapter One', () => {
    function withSourceMap(sourceHash = 'audio-hash', audiobookSeconds = 53) {
      const fixture = makeFixture(audiobookSeconds);
      const tracks = [
        { name: '00001-00001.mp4', sourceFileId: 10, startSeconds: 0, endSeconds: 8 },
        { name: '00001-00002.mp4', sourceFileId: 10, startSeconds: 8, endSeconds: 26 },
        { name: '00001-00003.mp4', sourceFileId: 10, startSeconds: 26, endSeconds: 53 },
      ];
      fixture.bookRepo.findReadAloudAudioSource.mockResolvedValue({
        id: 'job',
        input: { audioFileIds: [10], sourceHashes: { 10: sourceHash } },
        map: { outputHash: 'read-aloud-epub-hash', tracks },
      });
      const playlist = makePlaylist();
      const orderedClips = [
        { track: 0, begin: 0, end: 8, fragment: 'dedication' },
        { track: 2, begin: 19, end: 27, fragment: 'epigraph' },
        { track: 1, begin: 0, end: 18, fragment: 'chapter-one' },
        { track: 2, begin: 0, end: 19, fragment: 'coda' },
      ];
      mockBuildPlaylist.mockResolvedValue({
        ...playlist,
        durationSeconds: 53,
        items: orderedClips.map(({ track, begin, end, fragment }, index) => ({
          ...playlist.items[0]!,
          index,
          sectionIndex: index,
          audioHref: `OPS/Audio/${tracks[track]!.name}`,
          textFragment: fragment,
          clipBeginSeconds: begin,
          clipEndSeconds: end,
          durationSeconds: end - begin,
        })),
      });
      return fixture;
    }

    it('saves Chapter One at 8 seconds, including when the audiobook has extra closing audio', async () => {
      const { service, bookRepo } = withSourceMap('audio-hash', 70);
      await expect(
        service.syncFromEbookProgress({
          userId: 7,
          bookId: 5,
          bookFileId: 30,
          percentage: 32,
          positionSeconds: 16,
          mediaOverlayFragment: 'OPS/chapter.xhtml#chapter-one',
          mediaOverlaySectionIndex: 2,
          sourceUpdatedAt: SOURCE_TIME,
          syncSiblingEpubs: false,
        }),
      ).resolves.toBe(true);
      expect(bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 10, 8, (8 / 70) * 100, SOURCE_TIME);
    });

    it.each([
      [9, 17, 2, 'chapter-one'],
      [27, 35, 3, 'coda'],
      [46, 9, 1, 'epigraph'],
    ])('maps audiobook second %i to narration second %i', async (audioSeconds, positionSeconds, section, fragment) => {
      const { service, bookRepo } = withSourceMap();
      await expect(
        service.syncFromAudioProgress({
          userId: 7,
          bookId: 5,
          currentFileId: 10,
          positionSeconds: audioSeconds,
          percentage: 50,
          syncKobo: false,
        }),
      ).resolves.toBe(true);
      expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
        expect.objectContaining({
          fileId: 30,
          positionSeconds,
          mediaOverlayFragment: `OPS/chapter.xhtml#${fragment}`,
          mediaOverlaySectionIndex: section,
        }),
      );
    });

    it('validates a generated overlay against the original encoding even when another is preferred', async () => {
      const { service, bookRepo } = withSourceMap();
      const book = makeFiles(53);
      book.files.push({ ...book.files[0]!, id: 11, format: 'm4b', absolutePath: '/library/audio.m4b', fileHash: 'version' });
      bookRepo.findAudioEbookProgressSyncFiles.mockResolvedValue(book);
      const progress = { userId: 7, bookId: 5, currentFileId: 11, positionSeconds: 9, percentage: 17, syncKobo: false };
      await expect(service.syncFromAudioProgress(progress)).resolves.toBe(true);
      expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(expect.objectContaining({ fileId: 30, positionSeconds: 17 }));
      book.files[0]!.fileHash = 'changed';
      await expect(service.syncFromAudioProgress(progress)).resolves.toBe(false);
    });

    it('refuses to carry audiobook progress if the source file has changed', async () => {
      const { service, bookRepo } = withSourceMap('different-hash');
      await expect(
        service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId: 10, positionSeconds: 9, percentage: 17, syncKobo: false }),
      ).resolves.toBe(false);
      expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['the audiobook', { 10: 'audio-hash-before-metadata' }, 'read-aloud-epub-hash', 10, 'audio-hash-before-metadata'],
    ['the read-along', { 10: 'audio-hash' }, 'epub-hash-before-metadata', 30, 'epub-hash-before-metadata'],
  ])('keeps a generated read-along in sync after BookOrbit writes metadata into %s', async (_, sourceHashes, outputHash, fileId, oldHash) => {
    const { service, bookRepo } = makeFixture();
    bookRepo.findReadAloudAudioSource.mockResolvedValue({
      id: 'job',
      input: { audioFileIds: [10], sourceHashes },
      map: { outputHash, tracks: [{ name: '00001-00001.mp4', sourceFileId: 10, startSeconds: 0, endSeconds: 100 }] },
    });
    const playlist = makePlaylist();
    playlist.items = playlist.items.map((item) => ({ ...item, audioHref: 'OPS/Audio/00001-00001.mp4' }));
    mockBuildPlaylist.mockResolvedValue(playlist);
    const listen = () =>
      service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId: 10, positionSeconds: 75, percentage: 75, syncKobo: false });

    await expect(listen()).resolves.toBe(false);
    expect(bookRepo.findRewrittenHashes).toHaveBeenCalledWith([fileId]);

    mockBuildPlaylist.mockResolvedValue({ ...playlist });
    mockStat.mockResolvedValue({ mtimeMs: 5678 } as never);
    bookRepo.findRewrittenHashes.mockResolvedValue(new Map([[fileId, new Set([oldHash])]]));
    await expect(listen()).resolves.toBe(true);
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(expect.objectContaining({ fileId: 30, positionSeconds: 75 }));
  });

  it('rejects mapping when audiobook and overlay durations exceed tolerance', async () => {
    const { service, bookRepo } = makeFixture(120);

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds: 50,
        percentage: 50,
        syncKobo: false,
      }),
    ).resolves.toBe(false);

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('does no mapping work when read-aloud sync is disabled', async () => {
    const { service, bookRepo } = makeFixture();
    bookRepo.findReadAloudSyncMode.mockResolvedValue('disabled');

    await expect(
      service.syncFromAudioProgress({
        userId: 7,
        bookId: 5,
        currentFileId: 10,
        positionSeconds: 50,
        percentage: 50,
        syncKobo: false,
      }),
    ).resolves.toBe(false);

    expect(bookRepo.findAudioEbookProgressSyncFiles).not.toHaveBeenCalled();
    expect(mockBuildPlaylist).not.toHaveBeenCalled();
  });
});

describe('AudiobookEbookProgressSyncService sibling EPUBs without an audiobook', () => {
  const KOREADER_XPOINTER = '/body/DocFragment[1]/body/p[3]/text().0';

  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ mtimeMs: 1234 } as never);
    mockBuildPlaylist.mockResolvedValue(makePlaylist());
  });

  describe('with a clip earlier in the narration that has no duration', () => {
    it('puts the plain sibling on the sentence a device reached, not on the clip without a duration', async () => {
      const { service, bookRepo, positionConverter } = makeFixture(100, makeFilesWithoutAudio());
      mockBuildPlaylist.mockResolvedValue(makePlaylistWithUnknownLengthClip());
      positionConverter.nearestFragmentForPosition.mockResolvedValue({ status: 'exact', fragment: 'b', chapterIndex: 2 });

      await expect(
        service.syncFromEbookProgress({
          userId: 7,
          bookId: 5,
          bookFileId: 30,
          percentage: 49.73,
          cfi: 'epubcfi(/6/6)',
          koreaderProgress: KOREADER_XPOINTER,
          sourceUpdatedAt: SOURCE_TIME,
        }),
      ).resolves.toBe(true);

      expect(positionConverter.fragmentToPositions).toHaveBeenCalledOnce();
      expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith({ bookFileId: 20, sourceBookFileId: 30, chapterIndex: 2, fragment: 'b' });
      expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
        expect.objectContaining({ fileId: 20, cfi: 'epubcfi(20-b)', koreaderProgress: '/body/20/b', percentage: 49.73 }),
      );
    });

    it('puts the plain sibling on the sentence a narration marker names', async () => {
      const { service, positionConverter } = makeFixture(100, makeFilesWithoutAudio());
      mockBuildPlaylist.mockResolvedValue(makePlaylistWithUnknownLengthClip());

      await expect(
        service.syncFromEbookProgress({
          userId: 7,
          bookId: 5,
          bookFileId: 30,
          percentage: 75,
          positionSeconds: 75,
          mediaOverlayFragment: 'OPS/chapter.xhtml#b',
          mediaOverlaySectionIndex: 2,
          sourceUpdatedAt: SOURCE_TIME,
        }),
      ).resolves.toBe(true);

      expect(positionConverter.fragmentToPositions).toHaveBeenCalledOnce();
      expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith({ bookFileId: 20, sourceBookFileId: 30, chapterIndex: 2, fragment: 'b' });
    });
  });

  it('carries a device position on the original EPUB to the read-along copy', async () => {
    const { service, bookRepo, positionConverter } = makeFixture(100, makeFilesWithoutAudio());

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 20,
        percentage: 69,
        cfi: 'epubcfi(/6/4)',
        koreaderProgress: KOREADER_XPOINTER,
        sourceUpdatedAt: SOURCE_TIME,
        savedFrom: 'Kitchen Kobo',
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).not.toHaveBeenCalled();
    expect(positionConverter.nearestFragmentForPosition).toHaveBeenCalledWith(
      expect.objectContaining({ bookFileId: 20, sourceBookFileId: 30, cfi: 'epubcfi(/6/4)', xpointer: KOREADER_XPOINTER }),
    );
    expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith({ bookFileId: 30, sourceBookFileId: 30, chapterIndex: 0, fragment: 'second' });
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledOnce();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith({
      userId: 7,
      fileId: 30,
      cfi: 'epubcfi(30-second)',
      koreaderProgress: '/body/30/second',
      percentage: 69,
      positionSeconds: 50,
      mediaOverlayFragment: 'OPS/chapter.xhtml#second',
      mediaOverlaySectionIndex: 0,
      sourceUpdatedAt: SOURCE_TIME,
      savedFrom: 'Kitchen Kobo',
    });
  });

  it('carries a web position on the read-along copy to the original without a narration marker', async () => {
    const { service, bookRepo, positionConverter } = makeFixture(100, makeFilesWithoutAudio());

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 30,
        percentage: 67,
        cfi: 'epubcfi(/6/4)',
        koreaderProgress: KOREADER_XPOINTER,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(positionConverter.nearestFragmentForPosition).toHaveBeenCalledWith(expect.objectContaining({ bookFileId: 30, sourceBookFileId: 30 }));
    expect(positionConverter.fragmentToPositions).toHaveBeenCalledWith({ bookFileId: 20, sourceBookFileId: 30, chapterIndex: 0, fragment: 'second' });
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledOnce();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith({
      userId: 7,
      fileId: 20,
      cfi: 'epubcfi(20-second)',
      koreaderProgress: '/body/20/second',
      percentage: 67,
      positionSeconds: null,
      mediaOverlayFragment: null,
      mediaOverlaySectionIndex: null,
      sourceUpdatedAt: SOURCE_TIME,
      savedFrom: null,
    });
  });

  it('parses nothing for a read-along EPUB that has no sibling and no audiobook', async () => {
    const readAlongOnly = makeFilesWithoutAudio();
    readAlongOnly.files = readAlongOnly.files.filter((file) => file.id === 30);
    const { service, bookRepo, positionConverter } = makeFixture(100, readAlongOnly);

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 30, percentage: 67, cfi: 'epubcfi(/6/4)', sourceUpdatedAt: SOURCE_TIME }),
    ).resolves.toBe(false);

    expect(mockStat).not.toHaveBeenCalled();
    expect(mockBuildPlaylist).not.toHaveBeenCalled();
    expect(positionConverter.nearestFragmentForPosition).not.toHaveBeenCalled();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('parses nothing for a narration write that did not move the text position', async () => {
    const { service, bookRepo, positionConverter } = makeFixture(100, makeFilesWithoutAudio());

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 30,
        percentage: 32,
        positionSeconds: 10,
        mediaOverlayFragment: 'OPS/chapter.xhtml#first',
        mediaOverlaySectionIndex: 0,
        sourceUpdatedAt: SOURCE_TIME,
        syncSiblingEpubs: false,
      }),
    ).resolves.toBe(false);

    expect(mockBuildPlaylist).not.toHaveBeenCalled();
    expect(positionConverter.nearestFragmentForPosition).not.toHaveBeenCalled();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('keeps every copy on its own position when read-aloud sync is disabled', async () => {
    const { service, bookRepo } = makeFixture(100, makeFilesWithoutAudio());
    bookRepo.findReadAloudSyncMode.mockResolvedValue('disabled');

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 20, percentage: 69, koreaderProgress: KOREADER_XPOINTER }),
    ).resolves.toBe(false);

    expect(bookRepo.findAudioEbookProgressSyncFiles).not.toHaveBeenCalled();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it.each([
    ['its duration is too far from the narration', () => makeFixture(120)],
    ['a file has no duration', () => makeFixture(100, makeFiles(null))],
  ])('syncs the sibling EPUB by text when the audiobook cannot be mapped because %s', async (_reason, fixture) => {
    const { service, bookRepo } = fixture();

    await expect(
      service.syncFromEbookProgress({
        userId: 7,
        bookId: 5,
        bookFileId: 20,
        percentage: 69,
        koreaderProgress: KOREADER_XPOINTER,
        sourceUpdatedAt: SOURCE_TIME,
      }),
    ).resolves.toBe(true);

    expect(bookRepo.upsertAudioProgress).not.toHaveBeenCalled();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledOnce();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 30, percentage: 69, positionSeconds: 50, mediaOverlayFragment: 'OPS/chapter.xhtml#second' }),
    );
  });

  it('writes nothing when the copies do not share the chapter text', async () => {
    const { service, bookRepo, positionConverter } = makeFixture(100, makeFilesWithoutAudio());
    positionConverter.fragmentToPositions.mockResolvedValue({ status: 'failed', reason: 'chapter_text_mismatch' } as never);

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 30, percentage: 67, cfi: 'epubcfi(/6/4)', sourceUpdatedAt: SOURCE_TIME }),
    ).resolves.toBe(false);

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('writes nothing when the position cannot be placed on the narration', async () => {
    const { service, bookRepo, positionConverter } = makeFixture(100, makeFilesWithoutAudio());
    positionConverter.nearestFragmentForPosition.mockResolvedValue({ status: 'failed', reason: 'no_candidate_fragments' });

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 20, percentage: 69, koreaderProgress: KOREADER_XPOINTER }),
    ).resolves.toBe(false);

    expect(positionConverter.fragmentToPositions).not.toHaveBeenCalled();
    expect(bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('reports no sync when the sibling already holds a newer position', async () => {
    const { service, bookRepo } = makeFixture(100, makeFilesWithoutAudio());
    bookRepo.upsertSyncedEpubProgressIfNewer.mockResolvedValue(false);

    await expect(
      service.syncFromEbookProgress({ userId: 7, bookId: 5, bookFileId: 20, percentage: 69, koreaderProgress: KOREADER_XPOINTER }),
    ).resolves.toBe(false);

    expect(bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledOnce();
  });
});

describe('AudiobookEbookProgressSyncService narration following the text', () => {
  const NARRATED_AT = new Date('2026-09-19T11:00:00.000Z');

  function makeNarrationFixture(progress: Record<string, unknown> | null) {
    const fixture = makeFixture(100, makeFilesWithoutAudio());
    Object.assign(fixture.bookRepo, {
      findProgress: vi.fn().mockResolvedValue(progress),
      advanceNarrationMarker: vi.fn().mockResolvedValue(true),
    });
    return fixture as typeof fixture & {
      bookRepo: typeof fixture.bookRepo & { findProgress: ReturnType<typeof vi.fn>; advanceNarrationMarker: ReturnType<typeof vi.fn> };
    };
  }

  const marker = (fragment: string) => ({
    positionSeconds: null,
    mediaOverlayFragment: `OPS/chapter.xhtml#${fragment}`,
    mediaOverlaySectionIndex: 0,
    narrationUpdatedAt: NARRATED_AT,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ mtimeMs: 1234 } as never);
    mockBuildPlaylist.mockResolvedValue(makePlaylist());
  });

  const reading = { userId: 7, bookId: 5, bookFileId: 30, percentage: 60, cfi: 'epubcfi(/6/4!/4/90/1:0)', sourceUpdatedAt: SOURCE_TIME };

  // A page reached on a Kobo, a phone or the web is where listening should pick up.
  it('moves the marker to the sentence a newer page reached', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture(marker('first'));

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(true);

    expect(positionConverter.nearestFragmentForPosition).toHaveBeenCalledWith(
      expect.objectContaining({ bookFileId: 30, cfi: reading.cfi, sourceBookFileId: 30 }),
    );
    expect(bookRepo.advanceNarrationMarker).toHaveBeenCalledWith({
      userId: 7,
      fileId: 30,
      mediaOverlayFragment: 'OPS/chapter.xhtml#second',
      mediaOverlaySectionIndex: 0,
      percentage: 60,
      sourceUpdatedAt: SOURCE_TIME,
    });
  });

  // A page starts behind the sentence being narrated on it; turning to it must not replay audio.
  it('leaves a marker the page has not passed', async () => {
    const { service, bookRepo } = makeNarrationFixture(marker('second'));

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(false);
    expect(bookRepo.advanceNarrationMarker).not.toHaveBeenCalled();
  });

  it('leaves a marker less than a page ahead of a newer page', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture(marker('second'));
    positionConverter.nearestFragmentForPosition.mockResolvedValueOnce({ status: 'exact', fragment: 'first', chapterIndex: 0 });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(false);
    expect(bookRepo.advanceNarrationMarker).not.toHaveBeenCalled();
  });

  // Going back pages to read them again takes the narration along.
  it('pulls the marker back to a newer page well behind it', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture(marker('second'));
    const playlist = makePlaylist();
    mockBuildPlaylist.mockResolvedValueOnce({
      ...playlist,
      durationSeconds: 300,
      items: [
        { ...playlist.items[0]!, clipEndSeconds: 150, durationSeconds: 150 },
        { ...playlist.items[1]!, clipBeginSeconds: 150, clipEndSeconds: 300, durationSeconds: 150 },
      ],
    });
    positionConverter.nearestFragmentForPosition.mockResolvedValueOnce({ status: 'exact', fragment: 'first', chapterIndex: 0 });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(true);
    expect(bookRepo.advanceNarrationMarker).toHaveBeenCalledWith(expect.objectContaining({ mediaOverlayFragment: 'OPS/chapter.xhtml#first' }));
  });

  it('pulls the marker back to a newer page in an earlier chapter', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture({ ...marker('second'), mediaOverlaySectionIndex: 1 });
    const playlist = makePlaylist();
    mockBuildPlaylist.mockResolvedValueOnce({
      ...playlist,
      items: [playlist.items[0]!, { ...playlist.items[1]!, sectionIndex: 1, textHref: 'OPS/chapter.xhtml' }],
    });
    positionConverter.nearestFragmentForPosition.mockResolvedValueOnce({ status: 'exact', fragment: 'first', chapterIndex: 0 });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(true);
    expect(bookRepo.advanceNarrationMarker).toHaveBeenCalledWith(expect.objectContaining({ mediaOverlaySectionIndex: 0 }));
  });

  it('leaves narration saved after the page', async () => {
    const { service, bookRepo } = makeNarrationFixture({ ...marker('first'), narrationUpdatedAt: new Date('2026-09-19T12:30:00.000Z') });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(false);
    expect(bookRepo.advanceNarrationMarker).not.toHaveBeenCalled();
  });

  it('starts a file that was never narrated at the sentence the reader reached', async () => {
    const { service, bookRepo } = makeNarrationFixture({
      positionSeconds: null,
      mediaOverlayFragment: null,
      mediaOverlaySectionIndex: null,
      narrationUpdatedAt: null,
    });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(true);
    expect(bookRepo.advanceNarrationMarker).toHaveBeenCalledWith(expect.objectContaining({ mediaOverlayFragment: 'OPS/chapter.xhtml#second' }));
  });

  it('places a marker saved only as seconds by its sentence', async () => {
    const { service, bookRepo } = makeNarrationFixture({ ...marker('first'), mediaOverlayFragment: null, positionSeconds: 75 });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(false);
    expect(bookRepo.advanceNarrationMarker).not.toHaveBeenCalled();
  });

  it('does nothing for a file without narration', async () => {
    const { service, bookRepo } = makeNarrationFixture(marker('first'));

    await expect(service.advanceNarrationToText({ ...reading, bookFileId: 20 })).resolves.toBe(false);
    expect(bookRepo.findProgress).not.toHaveBeenCalled();
    expect(bookRepo.advanceNarrationMarker).not.toHaveBeenCalled();
  });

  it('reports a failure without throwing', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture(marker('first'));
    positionConverter.nearestFragmentForPosition.mockRejectedValueOnce(new Error('unreadable chapter'));

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(false);
    expect(bookRepo.advanceNarrationMarker).not.toHaveBeenCalled();
  });

  // The cover has no narration of its own; a reader back on it is before the first sentence.
  it('pulls the marker back to the first narrated sentence for a page on the cover', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture({ ...marker('second'), mediaOverlaySectionIndex: 2 });
    const playlist = makePlaylist();
    mockBuildPlaylist.mockResolvedValueOnce({
      ...playlist,
      items: [
        { ...playlist.items[0]!, sectionIndex: 1 },
        { ...playlist.items[1]!, sectionIndex: 2 },
      ],
    });
    positionConverter.nearestFragmentForPosition.mockResolvedValueOnce({ status: 'failed', reason: 'no_candidate_fragments', chapterIndex: 0 });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(true);
    expect(bookRepo.advanceNarrationMarker).toHaveBeenCalledWith(
      expect.objectContaining({ mediaOverlayFragment: 'OPS/chapter.xhtml#first', mediaOverlaySectionIndex: 1 }),
    );
  });

  it('carries the marker to the last narrated sentence for a page past the narration', async () => {
    const { service, bookRepo, positionConverter } = makeNarrationFixture(marker('first'));
    positionConverter.nearestFragmentForPosition.mockResolvedValueOnce({ status: 'failed', reason: 'no_candidate_fragments', chapterIndex: 5 });

    await expect(service.advanceNarrationToText(reading)).resolves.toBe(true);
    expect(bookRepo.advanceNarrationMarker).toHaveBeenCalledWith(expect.objectContaining({ mediaOverlayFragment: 'OPS/chapter.xhtml#second' }));
  });
});

describe('AudiobookEbookProgressSyncService narration after a reset', () => {
  const RESET_AT = new Date('2026-10-17T16:00:00.000Z');

  function makeResetFixture() {
    const fixture = makeFixture(100, makeFiles());
    const startNarrationAfterReset = vi.fn().mockResolvedValue(true);
    Object.assign(fixture.bookRepo, { startNarrationAfterReset });
    return { ...fixture, startNarrationAfterReset };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ mtimeMs: 1234 } as never);
    mockBuildPlaylist.mockResolvedValue(makePlaylist());
  });

  // A player paused before the reset compares its own marker with this one, so it asks first.
  it('leaves each read-along on its first narrated sentence, stamped with the reset', async () => {
    const { service, startNarrationAfterReset } = makeResetFixture();

    await service.startNarrationAfterReset({ userId: 7, bookId: 5, resetAt: RESET_AT });

    expect(startNarrationAfterReset).toHaveBeenCalledOnce();
    expect(startNarrationAfterReset).toHaveBeenCalledWith({
      userId: 7,
      fileId: 30,
      mediaOverlayFragment: 'OPS/chapter.xhtml#first',
      mediaOverlaySectionIndex: 0,
      resetAt: RESET_AT,
    });
  });

  it('leaves a read-along alone when only another file was reset', async () => {
    const { service, startNarrationAfterReset } = makeResetFixture();

    await service.startNarrationAfterReset({ userId: 7, bookId: 5, fileIds: [20], resetAt: RESET_AT });

    expect(startNarrationAfterReset).not.toHaveBeenCalled();
  });

  it('reports a failure without throwing', async () => {
    const { service, startNarrationAfterReset } = makeResetFixture();
    mockBuildPlaylist.mockRejectedValueOnce(new Error('unreadable package'));

    await expect(service.startNarrationAfterReset({ userId: 7, bookId: 5, resetAt: RESET_AT })).resolves.toBeUndefined();
    expect(startNarrationAfterReset).not.toHaveBeenCalled();
  });
});

describe('AudiobookEbookProgressSyncService with timings saved without a read-along', () => {
  const chapter = (name: string, chapterIndex: number, audio: number, begins: number[]) => ({
    href: `${name}.xhtml`,
    chapterIndex,
    textHash: name,
    starts: begins.map((_, index) => index * 50),
    audio: begins.map(() => audio),
    begins: begins.map((begin) => begin * 1000),
    durations: begins.map(() => 10_000),
  });
  const timeline = new AlignmentTimeline([chapter('one', 1, 0, [5, 20]), chapter('two', 2, 1, [0, 30])]);
  const alignment = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    epubFileId: 20,
    current: true,
    createdAt: SOURCE_TIME,
    audio: [
      { position: 0, audioFileId: 10 },
      { position: 1, audioFileId: 11 },
    ],
    ...overrides,
  });
  const POINT = { href: 'two.xhtml', chapterIndex: 2, textHash: 'two', cp: 60 };

  function makeAlignedFixture(edit: (files: ReturnType<typeof makeFiles>['files']) => ReturnType<typeof makeFiles>['files'] = (files) => files) {
    const [audio, epub] = makeFiles().files;
    const files = [audio!, { ...audio!, id: 11, absolutePath: '/library/audio-2.mp3', sortOrder: 1, durationSeconds: 60 }, epub!];
    const fixture = makeFixture(100, { primaryFileId: 20, files: edit(files) });
    fixture.alignments.findForBook.mockResolvedValue([alignment()]);
    fixture.alignments.timelineOf.mockResolvedValue(timeline);
    const positionConverter = Object.assign(fixture.positionConverter, {
      textPointToPositions: vi.fn(({ bookFileId, point }: { bookFileId: number; point: typeof POINT }) =>
        Promise.resolve({ cfi: `cfi-${bookFileId}-${point.textHash}:${point.cp}`, koreaderProgress: `x-${bookFileId}` }),
      ),
      locateTextPoint: vi.fn().mockResolvedValue(POINT),
    });
    return { ...fixture, positionConverter };
  }
  const listen = (fixture: ReturnType<typeof makeAlignedFixture>, currentFileId: number, positionSeconds: number) =>
    fixture.service.syncFromAudioProgress({ userId: 7, bookId: 5, currentFileId, positionSeconds, percentage: 1, syncKobo: true, savedFrom: 'iOS' });
  const read = (fixture: ReturnType<typeof makeAlignedFixture>, extra: Record<string, unknown> = {}) =>
    fixture.service.syncFromEbookProgress({
      userId: 7,
      bookId: 5,
      bookFileId: 20,
      percentage: 80,
      koreaderProgress: '/body/DocFragment[3]/body/p/text().60',
      sourceUpdatedAt: SOURCE_TIME,
      ...extra,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({ mtimeMs: 1234, size: 1 } as never);
    mockBuildPlaylist.mockResolvedValue(makePlaylist());
  });

  it('follows the audiobook into the plain EPUB, from any of its files', async () => {
    const fixture = makeAlignedFixture();
    await expect(listen(fixture, 11, 33)).resolves.toBe(true);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        fileId: 20,
        cfi: 'cfi-20-two:50',
        koreaderProgress: 'x-20',
        percentage: (33 / 40) * 100,
        positionSeconds: null,
        mediaOverlayFragment: null,
        mediaOverlaySectionIndex: null,
        savedFrom: 'iOS',
      }),
    );
    expect(fixture.bookRepo.syncKoboReadingStateFromProgress).toHaveBeenCalledWith(7, 20, (33 / 40) * 100, null, null, null, null);
    expect(mockBuildPlaylist).not.toHaveBeenCalled();
  });

  it('follows the text into the right file of the audiobook', async () => {
    const fixture = makeAlignedFixture();
    fixture.alignments.audioAt.mockResolvedValue({ audio: 1, seconds: 30, narratedSeconds: 30 });
    await expect(read(fixture)).resolves.toBe(true);
    expect(fixture.alignments.audioAt).toHaveBeenCalledWith(timeline, 20, POINT);
    expect(fixture.bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 11, 30, (130 / 160) * 100, SOURCE_TIME);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('carries the place on to the other EPUBs of the book, when asked to', async () => {
    const fixture = makeAlignedFixture((files) => [...files, { ...files[2]!, id: 21 }]);
    fixture.alignments.audioAt.mockResolvedValue({ audio: 1, seconds: 30, narratedSeconds: 30 });
    await read(fixture);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fileId: 21, cfi: 'cfi-21-two:60', percentage: 75 }),
    );
    fixture.bookRepo.upsertSyncedEpubProgressIfNewer.mockClear();
    await expect(read(fixture, { syncSiblingEpubs: false })).resolves.toBe(true);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
  });

  it('moves nobody by a stale alignment', async () => {
    const fixture = makeAlignedFixture();
    fixture.alignments.findForBook.mockResolvedValue([alignment({ current: false })]);
    await expect(listen(fixture, 11, 33)).resolves.toBe(false);
    await expect(read(fixture)).resolves.toBe(false);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).not.toHaveBeenCalled();
    expect(fixture.bookRepo.upsertAudioProgress).not.toHaveBeenCalled();
    expect(fixture.alignments.timelineOf).not.toHaveBeenCalled();
  });

  it('does nothing for audio that was never aligned', async () => {
    const fixture = makeAlignedFixture();
    fixture.alignments.findForBook.mockResolvedValue([alignment({ audio: [{ position: 0, audioFileId: 10 }] })]);
    await expect(listen(fixture, 11, 33)).resolves.toBe(false);
  });

  it('serves the same recording in another format', async () => {
    const m4b = { id: 12, format: 'm4b', absolutePath: '/library/audio.m4b', fileHash: 'm4b-hash' };
    const fixture = makeAlignedFixture((files) => [files[0]!, { ...files[0]!, ...m4b }, files[2]!]);
    fixture.alignments.findForBook.mockResolvedValue([alignment({ audio: [{ position: 0, audioFileId: 10 }] })]);
    await expect(listen(fixture, 12, 22)).resolves.toBe(true);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenCalledWith(expect.objectContaining({ cfi: 'cfi-20-one:50' }));
    fixture.alignments.audioAt.mockResolvedValue({ audio: 0, seconds: 20, narratedSeconds: 10 });
    await expect(read(fixture)).resolves.toBe(true);
    expect(fixture.bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 12, 20, 20, SOURCE_TIME);
  });

  it('steps in for a read-along that cannot place the audio, and keeps its narration marker on the page', async () => {
    const readAlong = makeFiles().files[2]!;
    const fixture = makeAlignedFixture((files) => [...files, readAlong]);
    fixture.bookRepo.findReadAloudAudioSource.mockResolvedValue({
      id: 'job',
      input: { audioFileIds: [10], sourceHashes: { 10: 'replaced-since' } },
      map: { outputHash: 'read-aloud-epub-hash', tracks: [] },
    });
    fixture.alignments.audioAt.mockResolvedValue({ audio: 1, seconds: 30, narratedSeconds: 30 });
    await expect(listen(fixture, 11, 33)).resolves.toBe(true);
    expect(fixture.bookRepo.upsertSyncedEpubProgressIfNewer).toHaveBeenLastCalledWith(
      expect.objectContaining({ fileId: 30, positionSeconds: 50, mediaOverlayFragment: 'OPS/chapter.xhtml#second', mediaOverlaySectionIndex: 0 }),
    );
    await expect(read(fixture)).resolves.toBe(true);
    expect(fixture.bookRepo.upsertAudioProgress).toHaveBeenCalledWith(7, 5, 11, 30, (130 / 160) * 100, SOURCE_TIME);
  });

  it('leaves a working read-along in charge', async () => {
    const readAlong = makeFiles().files[2]!;
    const fixture = makeAlignedFixture((files) => [files[0]!, files[2]!, readAlong]);
    await expect(listen(fixture, 10, 75)).resolves.toBe(true);
    expect(fixture.alignments.findForBook).not.toHaveBeenCalled();
  });

  it('reports the alignment in use, or that the only one is stale', async () => {
    const { service, alignments } = makeAlignedFixture();
    const older = new Date('2026-01-01T00:00:00.000Z');
    alignments.findForBook.mockResolvedValue([alignment({ current: false }), alignment({ id: 2, createdAt: older })]);
    await expect(service.alignmentStatus(5, [])).resolves.toEqual({ current: true, alignedAt: older });
    alignments.findForBook.mockResolvedValue([alignment({ current: false })]);
    await expect(service.alignmentStatus(5, [])).resolves.toEqual({ current: false, alignedAt: SOURCE_TIME });
    alignments.findForBook.mockResolvedValue([]);
    await expect(service.alignmentStatus(5, [])).resolves.toBeNull();
  });
});
