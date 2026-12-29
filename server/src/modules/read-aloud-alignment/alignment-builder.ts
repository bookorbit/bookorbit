import { posix } from 'node:path';

import * as unzipper from 'unzipper';

import type { ReadAloudSourceTrack } from '../../db/schema';
import type { CfiNode } from '../position-converter/cfi.utils';
import { chapterTextHash, namesakeIndex } from '../position-converter/chapter-match';
import { loadChapterFromZip, readEpubSpine } from '../position-converter/epub-dom.service';
import type { ChapterDocument } from '../position-converter/position-converter.core';
import type { TextRange } from '../position-converter/position-converter.service';
import { buildEpubMediaOverlayPlaylistFromFile } from '../reader/epub/epub-media-overlay';
import type { AlignmentChapter } from './alignment-timeline';

/** The aligner numbers a word inside its sentence, so what is left of the id without it names the sentence. */
const WORD_SUFFIX = /-w\d+$/;

/**
 * Turns the EPUB a read-aloud job made into timings on the plain EPUB it was made from. The job's
 * EPUB marks up the text and can gain pages of its own, so a chapter is found by name and its
 * sentences are carried over by how far into the text they are, which the markup does not change.
 * Pages the plain EPUB does not have are left out: no reader can be on them.
 */
export async function buildAlignment(params: {
  alignedEpubPath: string;
  epubPath: string;
  audioFileIds: readonly number[];
  sourceTracks: readonly ReadAloudSourceTrack[];
}): Promise<AlignmentChapter[]> {
  const [playlist, alignedZip, zip] = await Promise.all([
    buildEpubMediaOverlayPlaylistFromFile(params.alignedEpubPath, 0, null, { timingsOnly: true }),
    unzipper.Open.file(params.alignedEpubPath),
    unzipper.Open.file(params.epubPath),
  ]);
  const [alignedSpine, spine] = await Promise.all([readEpubSpine(alignedZip), readEpubSpine(zip)]);
  const tracks = new Map(
    params.sourceTracks.map((track) => [track.name, { audio: params.audioFileIds.indexOf(track.sourceFileId), start: track.startSeconds }]),
  );

  const chapters: AlignmentChapter[] = [];
  for (const section of playlist.sections) {
    const alignedHref = alignedSpine.hrefs[section.index];
    const chapterIndex = alignedHref === undefined ? null : namesakeIndex(spine.hrefs, alignedHref);
    if (alignedHref === undefined || chapterIndex === null) continue;
    const href = spine.hrefs[chapterIndex]!;
    const [aligned, plain] = await Promise.all([loadChapterFromZip(alignedZip, alignedHref), loadChapterFromZip(zip, href)]);
    const sameText = aligned !== null && plain !== null && chapterTextHash(aligned) === chapterTextHash(plain);
    const places = sameText ? textPlaces(aligned) : null;

    const chapter: AlignmentChapter = {
      href,
      chapterIndex,
      textHash: sameText ? chapterTextHash(plain) : null,
      starts: [],
      ...(sameText ? { ends: [] } : {}),
      audio: [],
      begins: [],
      durations: [],
    };
    const sentences = new SentenceStarts();
    for (const item of playlist.items) {
      if (item.sectionIndex !== section.index || !item.durationSeconds) continue;
      const track = tracks.get(posix.basename(item.audioHref));
      if (!track || track.audio < 0) throw new Error('The alignment names audio the job was not given');
      const place = places && item.textFragment ? places.get(item.textFragment) : undefined;
      if (places && place === undefined) continue;
      if (place) {
        sentences.add(item.textFragment!, chapter.starts.length);
        chapter.starts.push(place.start);
        chapter.ends!.push(place.end);
      }
      chapter.audio.push(track.audio);
      chapter.begins.push(Math.round((track.start + item.clipBeginSeconds) * 1000));
      chapter.durations.push(Math.round(item.durationSeconds * 1000));
    }
    if (sentences.byWord) chapter.sentences = sentences.starts;
    if (chapter.begins.length > 0) chapters.push(chapter);
  }
  return chapters;
}

/** Notes which entry opens each sentence, for a chapter timed by the word. */
class SentenceStarts {
  readonly starts: number[] = [];
  byWord = false;
  private current: string | null = null;

  add(fragment: string, index: number): void {
    const sentence = fragment.replace(WORD_SUFFIX, '');
    this.byWord ||= sentence !== fragment;
    if (sentence === this.current) return;
    this.current = sentence;
    this.starts.push(index);
  }
}

/** Where the text of every element with an id starts and ends, read once: a chapter can hold thousands of sentences. */
function textPlaces(doc: ChapterDocument): Map<string, TextRange> {
  const places = new Map<string, TextRange>();
  const pending: CfiNode[] = [doc.root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const id = node.attribs?.id;
    if (id !== undefined && !places.has(id)) {
      const first = doc.index.firstRunWithin(node);
      const last = doc.index.lastRunWithin(node);
      const end = last ? last.collapsedStart + last.collapsedLength : 0;
      if (first && end > first.collapsedStart) places.set(id, { start: first.collapsedStart, end });
    }
    for (const child of (node.children ?? []).toReversed()) pending.push(child);
  }
  return places;
}
