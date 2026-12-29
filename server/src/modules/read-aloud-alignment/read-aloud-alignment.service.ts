import { Injectable } from '@nestjs/common';

import type { ReadAloudSourceTrack } from '../../db/schema';
import { namesakeIndex } from '../position-converter/chapter-match';
import { PositionConverterService, type TextPoint } from '../position-converter/position-converter.service';
import { buildAlignment } from './alignment-builder';
import { AlignmentTimeline, decodeAlignment, encodeAlignment } from './alignment-timeline';
import { type AlignedAudioFile, ReadAloudAlignmentRepository, type SavedAlignment } from './read-aloud-alignment.repository';

const TIMELINE_CACHE_MAX = 8;
const PLACEMENT_CACHE_MAX = 100;
const DURATION_TOLERANCE_SECONDS = 1;

export type AlignmentFile = { id: number; fileHash: string | null; durationSeconds: number | null };

export type BookAlignment = SavedAlignment & {
  /** Whether the EPUB and every audio file are still what was aligned. A stale one must not move anyone's place. */
  current: boolean;
};

/** Where in an EPUB's spine a timed chapter is, and whether it reads word for word as when it was timed. */
export type ChapterPlace = { sectionIndex: number | null; sameText: boolean };

export type AlignmentSummary = { chapters: number; sentences: number };

/** Keeps the timings a read-aloud job finds, and answers which sentence is spoken when. */
@Injectable()
export class ReadAloudAlignmentService {
  private readonly timelines = new Map<number, Promise<AlignmentTimeline | null>>();
  private readonly placements = new Map<string, Promise<ChapterPlace[]>>();

  constructor(
    private readonly repository: ReadAloudAlignmentRepository,
    private readonly positionConverter: PositionConverterService,
  ) {}

  /**
   * Saves the timings of a finished job over any the EPUB already has. Null, saving nothing, when no
   * sentence could be placed in the EPUB's own text.
   */
  async save(params: {
    jobId: string;
    epub: { id: number; hash: string; path: string };
    audio: readonly AlignedAudioFile[];
    alignedEpubPath: string;
    sourceTracks: readonly ReadAloudSourceTrack[];
  }): Promise<AlignmentSummary | null> {
    const chapters = await buildAlignment({
      alignedEpubPath: params.alignedEpubPath,
      epubPath: params.epub.path,
      audioFileIds: params.audio.map((file) => file.audioFileId),
      sourceTracks: params.sourceTracks,
    });
    const placed = chapters.filter((chapter) => chapter.textHash !== null);
    if (placed.length === 0) return null;
    await this.repository.replace({
      epubFileId: params.epub.id,
      epubHash: params.epub.hash,
      jobId: params.jobId,
      chapters: encodeAlignment(chapters),
      audio: params.audio,
    });
    return { chapters: placed.length, sentences: placed.reduce((total, chapter) => total + chapter.starts.length, 0) };
  }

  /** The book's alignments, the primary EPUB's first and then the newest. */
  async findForBook(bookId: number, files: readonly AlignmentFile[], primaryFileId: number | null): Promise<BookAlignment[]> {
    const saved = await this.repository.findByBook(bookId);
    if (saved.length === 0) return [];
    const byId = new Map(files.map((file) => [file.id, file]));
    const changed = saved.flatMap((alignment) =>
      [{ id: alignment.epubFileId, hash: alignment.epubHash }, ...alignment.audio.map((file) => ({ id: file.audioFileId, hash: file.fileHash }))]
        .filter(({ id, hash }) => byId.has(id) && byId.get(id)!.fileHash !== hash)
        .map(({ id }) => id),
    );
    const rewritten = await this.repository.findRewrittenHashes([...new Set(changed)]);
    const isSameFile = (fileId: number, hash: string) => {
      const fileHash = byId.get(fileId)?.fileHash;
      return !!fileHash && (fileHash === hash || rewritten.get(fileId)?.has(hash) === true);
    };

    const checked = await Promise.all(
      saved.map(async (alignment): Promise<BookAlignment> => {
        const sameAudio =
          alignment.audio.length === alignment.audioFileCount &&
          alignment.audio.every(
            (file) =>
              isSameFile(file.audioFileId, file.fileHash) &&
              Math.abs((byId.get(file.audioFileId)!.durationSeconds ?? Infinity) - file.durationSeconds) <= DURATION_TOLERANCE_SECONDS,
          );
        const current = sameAudio && (isSameFile(alignment.epubFileId, alignment.epubHash) || (await this.readsTheSame(alignment)));
        return { ...alignment, current };
      }),
    );
    return checked.sort(
      (a, b) =>
        Number(b.epubFileId === primaryFileId) - Number(a.epubFileId === primaryFileId) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.id - a.id,
    );
  }

  /** The timings themselves. Null when they are gone, or were written by a later version. */
  async timelineOf(alignment: Pick<SavedAlignment, 'id'>): Promise<AlignmentTimeline | null> {
    return remember(this.timelines, alignment.id, TIMELINE_CACHE_MAX, async () => {
      const payload = await this.repository.findChapters(alignment.id);
      const chapters = payload && decodeAlignment(payload);
      return chapters ? new AlignmentTimeline(chapters) : null;
    });
  }

  /**
   * When a reader's place is spoken, for a place in any EPUB whose chapter reads the same as the one
   * aligned. A section nobody narrates, such as the cover, takes the first sentence after it, or the
   * last one before it when nothing after is narrated. Null for a place in text that was never
   * aligned, which may be another edition: its order says nothing about this narration.
   */
  async audioAt(
    timeline: AlignmentTimeline,
    epubFileId: number,
    point: TextPoint,
  ): Promise<{ audio: number; seconds: number; narratedSeconds: number } | null> {
    const hrefs = await this.positionConverter.getSpineHrefs(epubFileId);
    if (!hrefs) return null;
    const placed = timeline.chapters
      .map((chapter, index) => ({ chapter, index, at: namesakeIndex(hrefs, chapter.href) }))
      .filter((entry): entry is typeof entry & { at: number } => entry.at !== null);

    const sameText = timeline.chapters.map((chapter, index) => ({ chapter, index })).filter(({ chapter }) => chapter.textHash === point.textHash);
    const own = sameText.find(({ index }) => placed.some((entry) => entry.index === index && entry.at === point.chapterIndex)) ?? sameText[0];
    if (own) return timeline.audioAt(own.index, point.cp);
    if (placed.some((entry) => entry.at === point.chapterIndex)) return null;

    const byPlace = placed.toSorted((a, b) => a.at - b.at);
    const next = byPlace.find((entry) => entry.at > point.chapterIndex);
    const neighbour = next ?? byPlace.findLast((entry) => entry.at < point.chapterIndex);
    if (!neighbour || neighbour.chapter.textHash === null) return null;
    const { href, chapterIndex, textHash } = neighbour.chapter;
    if ((await this.positionConverter.findChapterIndex(epubFileId, { href, chapterIndex, textHash })) !== neighbour.at) return null;
    return next ? timeline.firstOf(neighbour.index) : timeline.lastOf(neighbour.index);
  }

  /** Each timed chapter's place in any EPUB of the book, in the timeline's own order. Empty when either cannot be read. */
  async placeChapters(alignment: Pick<SavedAlignment, 'id'>, epubFileId: number): Promise<ChapterPlace[]> {
    const version = await this.positionConverter.getFileVersion(epubFileId);
    if (version === null) return [];
    return remember(this.placements, `${alignment.id}:${epubFileId}:${version}`, PLACEMENT_CACHE_MAX, async () => {
      const [timeline, hrefs] = await Promise.all([this.timelineOf(alignment), this.positionConverter.getSpineHrefs(epubFileId)]);
      if (!timeline || !hrefs) return [];
      const places: ChapterPlace[] = [];
      for (const { href, chapterIndex, textHash } of timeline.chapters) {
        const found = textHash === null ? null : await this.positionConverter.findChapterIndex(epubFileId, { href, chapterIndex, textHash });
        places.push({ sectionIndex: found ?? namesakeIndex(hrefs, href), sameText: found !== null });
      }
      return places;
    });
  }

  /** Whether every chapter whose text was timed still reads word for word as it did in a changed EPUB. */
  private async readsTheSame(alignment: SavedAlignment): Promise<boolean> {
    const [timeline, places] = await Promise.all([this.timelineOf(alignment), this.placeChapters(alignment, alignment.epubFileId)]);
    if (!timeline || places.length === 0) return false;
    return timeline.chapters.every(({ textHash }, index) => textHash === null || places[index]!.sameText);
  }
}

/** Holds the most recently used answers. One that failed is asked again. */
function remember<K, V>(cache: Map<K, Promise<V>>, key: K, max: number, load: () => Promise<V>): Promise<V> {
  const known = cache.get(key);
  const value = known ?? load();
  cache.delete(key);
  cache.set(key, value);
  if (!known) {
    value.catch(() => cache.delete(key));
    for (const oldest of cache.keys()) {
      if (cache.size <= max) break;
      cache.delete(oldest);
    }
  }
  return value;
}
