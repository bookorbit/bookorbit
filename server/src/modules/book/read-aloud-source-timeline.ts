import { posix } from 'node:path';
import { addAbortSignal, Readable } from 'node:stream';

import type { EpubMediaOverlayPlaylist } from '@bookorbit/types';
import * as unzipper from 'unzipper';

import { findEpubZipEntry } from '../reader/epub/epub-media-overlay';
import { buildMappedAudioTimeline, type AudioTimelineTrack, type MappedAudioTimeline } from '../reader/epub/epub-media-overlay-timeline';
import type { BookRepository } from './book.repository';

const MAX_LEGACY_TRACKS = 256;
const MAX_LEGACY_TRACK_BYTES = 256 * 1024 * 1024;
const MAX_LEGACY_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
const LEGACY_PROBE_TIMEOUT_MS = 12_000;
const SOURCE_DURATION_TOLERANCE_SECONDS = 1;

export type AudioSyncFile = {
  id: number;
  absolutePath: string;
  format: string | null;
  sortOrder: number | null;
  durationSeconds: number | null;
  fileHash: string | null;
};
export type ReadAloudSyncFile = Pick<AudioSyncFile, 'id' | 'absolutePath' | 'fileHash'>;
type Source = NonNullable<Awaited<ReturnType<BookRepository['findReadAloudAudioSource']>>>;

export async function resolveReadAloudSourceTimeline(
  playlist: EpubMediaOverlayPlaylist,
  epub: ReadAloudSyncFile,
  audiobook: readonly AudioSyncFile[],
  source: Source,
  /** Earlier hashes of a file that BookOrbit alone has rewritten since, see `findRewrittenFileHashes`. */
  rewrittenHashes: ReadonlyMap<number, ReadonlySet<string>> = new Map(),
): Promise<MappedAudioTimeline | null | undefined> {
  const isSameContent = (fileId: number, storedHash: string | null | undefined, fileHash: string | null) =>
    !!storedHash && !!fileHash && (storedHash === fileHash || rewrittenHashes.get(fileId)?.has(storedHash) === true);
  const hrefs = [...new Set(playlist.items.map((item) => item.audioHref))];
  const numberedTracks = hrefs.map((href) => {
    const [, file, track] = /(?:^|\/)Audio\/(\d{5})-(\d{5})\.[a-z0-9]+$/i.exec(href) ?? [];
    return { href, file: Number(file), track: Number(track) };
  });
  const orderedTracks = numberedTracks.toSorted((a, b) => a.file - b.file || a.track - b.track);
  const reordered = numberedTracks.every(({ file, track }) => file > 0 && track > 0) && orderedTracks.some((entry, i) => entry !== numberedTracks[i]);
  if (!source.map && !reordered) return undefined;

  const files = new Map<number, { start: number; duration: number }>();
  let total = 0;
  for (const file of audiobook) {
    const { id, durationSeconds, fileHash } = file;
    if (
      !isSameContent(id, source.input.sourceHashes[id], fileHash) ||
      durationSeconds === null ||
      !Number.isFinite(durationSeconds) ||
      durationSeconds <= 0
    ) {
      return null;
    }
    files.set(id, { start: total, duration: durationSeconds });
    total += durationSeconds;
  }
  if (files.size !== source.input.audioFileIds.length || source.input.audioFileIds.some((id) => !files.has(id))) return null;

  const tracks = new Map<string, AudioTimelineTrack>();
  if (source.map) {
    if (!isSameContent(epub.id, source.map.outputHash, epub.fileHash)) return null;
    const byName = new Map(source.map.tracks.map((track) => [track.name, track]));
    if (byName.size !== source.map.tracks.length) return null;
    for (const href of hrefs) {
      const track = byName.get(posix.basename(href));
      const file = track && files.get(track.sourceFileId);
      if (!track || !file || track.endSeconds > file.duration + SOURCE_DURATION_TOLERANCE_SECONDS) return null;
      tracks.set(href, { href, startSeconds: file.start + track.startSeconds, spanSeconds: track.endSeconds - track.startSeconds });
    }
  } else {
    if (audiobook.some((file, i) => file.id !== source.input.audioFileIds[i])) return null;
    let file = 0;
    let track = 0;
    for (const entry of orderedTracks) {
      if (entry.file === file + 1 && entry.track === 1) {
        file = entry.file;
        track = 0;
      }
      if (entry.file !== file || entry.track !== ++track) return null;
    }
    if (file !== audiobook.length) return null;

    const durations = await readLegacyTrackDurations(
      epub.absolutePath,
      orderedTracks.map((entry) => entry.href),
    );
    if (!durations) return null;
    let seconds = 0;
    let currentFile = 0;
    for (const [index, entry] of orderedTracks.entries()) {
      const sourceFile = files.get(audiobook[entry.file - 1]!.id)!;
      if (entry.file !== currentFile) {
        currentFile = entry.file;
        seconds = 0;
      }
      const spanSeconds = durations[index]!;
      tracks.set(entry.href, { href: entry.href, startSeconds: sourceFile.start + seconds, spanSeconds });
      seconds += spanSeconds;
      if (orderedTracks[index + 1]?.file !== entry.file && Math.abs(seconds - sourceFile.duration) > SOURCE_DURATION_TOLERANCE_SECONDS) {
        return null;
      }
    }
  }
  return buildMappedAudioTimeline(playlist.items, tracks, total);
}

async function readLegacyTrackDurations(path: string, hrefs: readonly string[]): Promise<number[] | null> {
  if (hrefs.length > MAX_LEGACY_TRACKS) return null;

  const signal = AbortSignal.timeout(LEGACY_PROBE_TIMEOUT_MS);
  try {
    const [zip, { parseStream }] = await Promise.all([unzipper.Open.file(path), import('music-metadata')]);
    const durations: number[] = [];
    let declaredBytes = 0;
    for (const href of hrefs) {
      signal.throwIfAborted();
      const entry = findEpubZipEntry(zip.files, href);
      if (!entry || entry.uncompressedSize <= 0 || entry.uncompressedSize > MAX_LEGACY_TRACK_BYTES) return null;
      declaredBytes += entry.uncompressedSize;
      if (declaredBytes > MAX_LEGACY_AUDIO_BYTES) return null;
      const input = addAbortSignal(signal, entry.stream() as Readable);
      let bytes = 0;
      const bounded = Readable.from(
        (async function* () {
          for await (const chunk of input) {
            bytes += (chunk as Buffer).length;
            if (bytes > entry.uncompressedSize) throw new Error('EPUB audio entry exceeds its declared size');
            yield chunk as Buffer;
          }
        })(),
        { objectMode: false },
      );
      try {
        const metadata = await parseStream(bounded, { path: href, size: entry.uncompressedSize }, { duration: true, skipCovers: true });
        const seconds = metadata.format.containerDuration ?? metadata.format.duration;
        if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return null;
        durations.push(seconds);
      } finally {
        bounded.destroy();
        input.destroy();
      }
    }
    return durations;
  } catch {
    return null;
  }
}
