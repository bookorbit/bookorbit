import { posix } from 'node:path';

import * as unzipper from 'unzipper';

import type { ReadAloudSourceTrack } from '../../db/schema';
import type { CfiNode } from '../position-converter/cfi.utils';
import { chapterTextHash, namesakeIndex } from '../position-converter/chapter-match';
import { loadChapterFromZip, readEpubSpine } from '../position-converter/epub-dom.service';
import type { ChapterDocument } from '../position-converter/position-converter.core';
import { buildEpubMediaOverlayPlaylistFromFile } from '../reader/epub/epub-media-overlay';
import type { AlignmentChapter } from './alignment-timeline';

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
    const starts = sameText ? sentenceStarts(aligned) : null;

    const chapter: AlignmentChapter = {
      href,
      chapterIndex,
      textHash: sameText ? chapterTextHash(plain) : null,
      starts: [],
      audio: [],
      begins: [],
      durations: [],
    };
    for (const item of playlist.items) {
      if (item.sectionIndex !== section.index || !item.durationSeconds) continue;
      const track = tracks.get(posix.basename(item.audioHref));
      if (!track || track.audio < 0) throw new Error('The alignment names audio the job was not given');
      const start = starts && item.textFragment ? starts.get(item.textFragment) : undefined;
      if (starts && start === undefined) continue;
      if (start !== undefined) chapter.starts.push(start);
      chapter.audio.push(track.audio);
      chapter.begins.push(Math.round((track.start + item.clipBeginSeconds) * 1000));
      chapter.durations.push(Math.round(item.durationSeconds * 1000));
    }
    if (chapter.begins.length > 0) chapters.push(chapter);
  }
  return chapters;
}

/** Where the text of every element with an id starts, read once: a chapter can hold thousands of sentences. */
function sentenceStarts(doc: ChapterDocument): Map<string, number> {
  const starts = new Map<string, number>();
  const pending: CfiNode[] = [doc.root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    const id = node.attribs?.id;
    if (id !== undefined && !starts.has(id)) {
      const run = doc.index.firstRunWithin(node);
      if (run && run.collapsedLength > 0) starts.set(id, run.collapsedStart);
    }
    for (const child of (node.children ?? []).toReversed()) pending.push(child);
  }
  return starts;
}
