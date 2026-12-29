import { Injectable, NotFoundException } from '@nestjs/common';

import type { NarrationChapterTimings, NarrationTimings } from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { audiobookLayout } from '../../../common/utils/audiobook-chapters.utils';
import { PositionConverterService } from '../../position-converter/position-converter.service';
import { alignedAudioOffsetsMs } from '../../read-aloud-alignment/aligned-audio';
import type { AlignmentTimeline } from '../../read-aloud-alignment/alignment-timeline';
import { type ChapterPlace, ReadAloudAlignmentService } from '../../read-aloud-alignment/read-aloud-alignment.service';
import { BookRepository } from '../book.repository';
import { BookService } from '../book.service';
import { narrationSpans, textRanges, unitsInTimeOrder } from './narration-units';

/** The timings that fit an EPUB, on the clock of the audiobook its book plays today. */
type FittingTimings = { timeline: AlignmentTimeline; places: ChapterPlace[]; offsets: (number | null)[] };

/** Tells a reader which stretch of an EPUB is spoken when in the book's audiobook. Reads only: nobody's place moves. */
@Injectable()
export class NarrationTimingsService {
  constructor(
    private readonly bookService: BookService,
    private readonly bookRepo: BookRepository,
    private readonly alignments: ReadAloudAlignmentService,
    private readonly positionConverter: PositionConverterService,
  ) {}

  async getTimings(bookId: number, fileId: number, user: RequestUser): Promise<NarrationTimings> {
    const fitting = await this.findFitting(bookId, fileId, user);
    if (typeof fitting === 'string') return { status: fitting };
    const spans = narrationSpans(fitting.timeline.chapters, fitting.places, fitting.offsets);
    if (spans.length === 0) return { status: 'none' };
    const syncsProgress = (await this.bookRepo.findReadAloudSyncMode(user.id, bookId)) !== 'disabled';
    return { status: 'ready', syncsProgress, spans };
  }

  async getChapter(bookId: number, sectionIndex: number, fileId: number, user: RequestUser): Promise<NarrationChapterTimings> {
    const timings: NarrationChapterTimings = { sectionIndex, cfis: [], startsMs: [], endsMs: [] };
    const fitting = await this.findFitting(bookId, fileId, user);
    if (typeof fitting === 'string') return timings;
    const place = fitting.places.findIndex((candidate) => candidate.sameText && candidate.sectionIndex === sectionIndex);
    const chapter = fitting.timeline.chapters[place];
    if (!chapter || chapter.textHash === null) return timings;

    const { href, chapterIndex, textHash } = chapter;
    const cfis = await this.positionConverter.textRangesToCfis({
      bookFileId: fileId,
      chapter: { href, chapterIndex, textHash },
      ranges: textRanges(chapter),
    });
    if (!cfis) return timings;

    const opensSentence = chapter.sentences && new Set(chapter.sentences);
    if (opensSentence) timings.sentences = [];
    let sentenceOpens = false;
    for (const { index, startMs, endMs } of unitsInTimeOrder(chapter, fitting.offsets)) {
      sentenceOpens ||= opensSentence?.has(index) ?? false;
      const cfi = cfis[index];
      if (!cfi) continue;
      if (sentenceOpens) timings.sentences!.push(timings.cfis.length);
      sentenceOpens = false;
      timings.cfis.push(cfi);
      timings.startsMs.push(startMs);
      timings.endsMs.push(endMs);
    }
    return timings;
  }

  /** The EPUB's own timings first, then any other copy's whose chapters read the same. */
  private async findFitting(bookId: number, fileId: number, user: RequestUser): Promise<FittingTimings | 'none' | 'outdated'> {
    await this.bookService.verifyBookAccess(bookId, user);
    const book = await this.bookRepo.findAudioEbookProgressSyncFiles(bookId);
    const epub = book?.files.find((file) => file.id === fileId && file.format?.toLowerCase() === 'epub');
    if (!book || !epub) throw new NotFoundException('EPUB file not found');

    const saved = await this.alignments.findForBook(bookId, book.files, fileId);
    const layout = audiobookLayout(book.files);
    for (const alignment of saved.filter(({ current }) => current)) {
      const timeline = await this.alignments.timelineOf(alignment);
      const places = await this.alignments.placeChapters(alignment, fileId);
      if (!timeline || !places.some(({ sameText }) => sameText)) continue;
      return { timeline, places, offsets: alignedAudioOffsetsMs(alignment, layout) };
    }
    return saved.some(({ current }) => !current) ? 'outdated' : 'none';
  }
}
