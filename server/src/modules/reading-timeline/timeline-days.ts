import type {
  ActivityMediaBucket,
  ReadingSessionType,
  ReadingStatsDevice,
  ReadingTimelineAchievement,
  ReadingTimelineBookHighlights,
  ReadingTimelineBriefSittings,
  ReadingTimelineDay,
  ReadingTimelineHighlight,
  ReadingTimelineJournalEntry,
  ReadingTimelineMilestone,
  ReadingTimelineMoreSittings,
  ReadingTimelineOrder,
  ReadingTimelineSession,
  ReadingTimelineSitting,
} from '@bookorbit/types';
import { READING_TIMELINE_DAY_ROWS, READING_TIMELINE_DAY_ROWS_FULL, READING_TIMELINE_HIGHLIGHTS_MAX } from '@bookorbit/types';

import { addDateKeyDays, splitReadingSessionByDay } from '../../common/utils/reading-daily-stats.utils';
import { toTimeZoneStartOfDay } from '../../common/utils/timezone.utils';

const SITTING_GAP_MS = 10 * 60_000;
/** Shorter sittings share the day's "opened briefly" line. */
export const BRIEF_SITTING_SECONDS = 60;

export interface TimelineSessionRow {
  id: number;
  bookId: number;
  workKey: string;
  format: string | null;
  source: ReadingStatsDevice;
  sessionType: ReadingSessionType;
  startedAt: Date;
  endedAt: Date;
  durationSeconds: number;
  progressDelta: number | null;
  endProgress: number | null;
}

export interface TimelineReadRow {
  attemptId: number;
  bookId: number | null;
  workKey: string;
  title: string | null;
  startedOn: string | null;
  endedOn: string | null;
  outcome: 'completed' | 'skimmed' | 'abandoned' | null;
  rating: number | null;
  earlierReads: number;
}

export interface TimelineHighlightRow extends ReadingTimelineHighlight {
  bookId: number;
  workKey: string;
  day: string;
  /** Highlights in the book that day, however many rows were sent. */
  bookDayCount: number;
}

export interface TimelineRows {
  sessions: TimelineSessionRow[];
  reads: TimelineReadRow[];
  highlights: TimelineHighlightRow[];
  journal: (ReadingTimelineJournalEntry & { day: string })[];
  achievements: (ReadingTimelineAchievement & { day: string })[];
  /** Seconds the daily totals hold beyond the sessions, by day. */
  removedSeconds: Map<string, number>;
}

export interface TimelineRange {
  /** First and last day to build, both included. Null leaves that side open. */
  from: string | null;
  to: string | null;
}

export function mediumOf(sessionType: string): ActivityMediaBucket {
  return sessionType === 'read' ? 'reading' : 'listening';
}

const clampPercent = (value: number): number => Math.min(100, Math.max(0, value));

/** The parts of one session on each day it touches, with the position reached by the end of each part. */
export function sessionParts(row: TimelineSessionRow, timeZone: string): { day: string; part: ReadingTimelineSession; start: Date; end: Date }[] {
  const segments = splitReadingSessionByDay(row, timeZone);
  const measured = row.endProgress !== null && row.progressDelta !== null;
  const wholeFrom = measured ? row.endProgress! - row.progressDelta! : null;
  let spent = 0;
  return segments.map((segment, index) => {
    const last = index === segments.length - 1;
    const reached = (seconds: number) => (measured ? clampPercent(wholeFrom! + row.progressDelta! * (seconds / row.durationSeconds)) : null);
    const progressFrom = reached(spent);
    spent += segment.readingSeconds;
    const dayStart = toTimeZoneStartOfDay(segment.day, timeZone);
    const dayEnd = toTimeZoneStartOfDay(addDateKeyDays(segment.day, 1), timeZone);
    return {
      day: segment.day,
      start: row.startedAt > dayStart ? row.startedAt : dayStart,
      end: row.endedAt < dayEnd ? row.endedAt : dayEnd,
      part: {
        id: row.id,
        startedAt: row.startedAt.toISOString(),
        endedAt: row.endedAt.toISOString(),
        durationSeconds: row.durationSeconds,
        secondsOnDay: segment.readingSeconds,
        progressFrom,
        // Only the last part ends where the session did; an earlier one knows its end only by the session's own gain.
        progressTo: last ? row.endProgress : reached(spent),
        endProgress: row.endProgress,
        device: row.source,
        sessionType: row.sessionType,
        format: row.format,
      },
    };
  });
}

/** Position from the first part to the last. Positions, never summed gains: rereading a page would count twice. */
export function progressSpan(parts: Pick<ReadingTimelineSession, 'progressFrom' | 'progressTo'>[]): {
  progressFrom: number | null;
  progressTo: number | null;
} {
  const last = parts.findLast((part) => part.progressTo !== null);
  if (!last) return { progressFrom: null, progressTo: null };
  return { progressFrom: parts[0]!.progressFrom, progressTo: last.progressTo };
}

interface OpenSitting {
  bookId: number;
  workKey: string;
  medium: ActivityMediaBucket;
  start: Date;
  end: Date;
  seconds: number;
  crossesMidnight: boolean;
  parts: ReadingTimelineSession[];
}

interface DayDraft {
  day: string;
  pieces: { row: TimelineSessionRow; part: ReadingTimelineSession; start: Date; end: Date; crosses: boolean }[];
  reads: { read: TimelineReadRow; kind: ReadingTimelineMilestone['kind'] }[];
  highlights: TimelineHighlightRow[];
  journal: ReadingTimelineJournalEntry[];
  achievements: ReadingTimelineAchievement[];
  removedSeconds: number;
}

function sittingsOf(pieces: DayDraft['pieces']): OpenSitting[] {
  const sittings: OpenSitting[] = [];
  const latest = new Map<string, OpenSitting>();
  const ordered = [...pieces].sort((a, b) => a.start.getTime() - b.start.getTime() || a.row.id - b.row.id);
  for (const piece of ordered) {
    const medium = mediumOf(piece.row.sessionType);
    const key = `${piece.row.bookId}:${medium}`;
    const open = latest.get(key);
    if (open && piece.start.getTime() - open.end.getTime() < SITTING_GAP_MS) {
      open.parts.push(piece.part);
      if (piece.end > open.end) open.end = piece.end;
      open.seconds += piece.part.secondsOnDay;
      open.crossesMidnight ||= piece.crosses;
      continue;
    }
    const sitting: OpenSitting = {
      bookId: piece.row.bookId,
      workKey: piece.row.workKey,
      medium,
      start: piece.start,
      end: piece.end,
      seconds: piece.part.secondsOnDay,
      crossesMidnight: piece.crosses,
      parts: [piece.part],
    };
    latest.set(key, sitting);
    sittings.push(sitting);
  }
  return sittings;
}

function milestoneOf(read: TimelineReadRow, kind: ReadingTimelineMilestone['kind']): ReadingTimelineMilestone {
  const days =
    read.startedOn && read.endedOn
      ? Math.round((Date.parse(`${read.endedOn}T00:00:00Z`) - Date.parse(`${read.startedOn}T00:00:00Z`)) / 86_400_000) + 1
      : null;
  return {
    attemptId: read.attemptId,
    kind,
    bookId: read.bookId,
    title: read.title,
    startedOn: read.startedOn,
    endedOn: read.endedOn,
    days,
    rating: kind === 'started' ? null : read.rating,
    earlierReads: read.earlierReads,
  };
}

const distance = (sitting: OpenSitting, at: number): number =>
  at < sitting.start.getTime() ? sitting.start.getTime() - at : at > sitting.end.getTime() ? at - sitting.end.getTime() : 0;

const highlightOf = ({ id, text, note, color, createdAt }: TimelineHighlightRow): ReadingTimelineHighlight => ({ id, text, note, color, createdAt });

function buildDay(draft: DayDraft, order: ReadingTimelineOrder, full: boolean): ReadingTimelineDay | null {
  const open = sittingsOf(draft.pieces);
  const built = new Map<OpenSitting, ReadingTimelineSitting>();
  const byTitle = new Map<string, OpenSitting[]>();
  for (const sitting of open) {
    const title = byTitle.get(sitting.workKey);
    if (title) title.push(sitting);
    else byTitle.set(sitting.workKey, [sitting]);
  }

  for (const sitting of open) {
    const title = byTitle.get(sitting.workKey)!;
    // The day's position is that of the edition read last: a page of one edition is not a page of another.
    const lastEdition = title.at(-1)!.bookId;
    built.set(sitting, {
      key: String(sitting.parts[0]!.id),
      bookId: sitting.bookId,
      medium: sitting.medium,
      startedAt: sitting.start.toISOString(),
      endedAt: sitting.end.toISOString(),
      crossesMidnight: sitting.crossesMidnight,
      seconds: sitting.seconds,
      ...progressSpan(sitting.parts),
      devices: [...new Set(sitting.parts.map((part) => part.device))],
      formats: [...new Set(sitting.parts.flatMap((part) => (part.format ? [part.format] : [])))],
      sessions: sitting.parts,
      milestones: [],
      highlightCount: 0,
      highlights: [],
      titleDay:
        title.length < 2
          ? null
          : {
              seconds: title.reduce((sum, item) => sum + item.seconds, 0),
              listeningSeconds: title.reduce((sum, item) => sum + (item.medium === 'listening' ? item.seconds : 0), 0),
              sittings: title.length,
              ...progressSpan(title.filter((item) => item.bookId === lastEdition).flatMap((item) => item.parts)),
            },
    });
  }

  const long = open.filter((sitting) => sitting.seconds >= BRIEF_SITTING_SECONDS);
  const short = open.filter((sitting) => sitting.seconds < BRIEF_SITTING_SECONDS);
  const longOf = (workKey: string) => long.filter((sitting) => sitting.workKey === workKey);

  const ends: ReadingTimelineMilestone[] = [];
  const starts: ReadingTimelineMilestone[] = [];
  for (const { read, kind } of draft.reads) {
    const milestone = milestoneOf(read, kind);
    const rows = longOf(read.workKey);
    const opened = kind === 'started' ? short.find((sitting) => sitting.workKey === read.workKey) : undefined;
    const carrier = (kind === 'started' ? rows[0] : rows.at(-1)) ?? opened;
    if (carrier) built.get(carrier)!.milestones.push(milestone);
    else (kind === 'started' ? starts : ends).push(milestone);
  }

  const highlights = new Map<number, ReadingTimelineBookHighlights>();
  const marksByBook = new Map<number, TimelineHighlightRow[]>();
  for (const mark of draft.highlights) {
    const marks = marksByBook.get(mark.bookId);
    if (marks) marks.push(mark);
    else marksByBook.set(mark.bookId, [mark]);
  }
  for (const [bookId, marks] of marksByBook) {
    const rows = longOf(marks[0]!.workKey);
    const unsent = marks[0]!.bookDayCount - marks.length;
    if (rows.length === 0) {
      highlights.set(bookId, {
        bookId,
        highlightCount: marks[0]!.bookDayCount,
        highlights: marks.slice(0, READING_TIMELINE_HIGHLIGHTS_MAX).map(highlightOf),
      });
      continue;
    }
    for (const mark of marks) {
      const at = Date.parse(mark.createdAt);
      const nearest = rows.reduce((best, sitting) => (distance(sitting, at) < distance(best, at) ? sitting : best));
      const target = built.get(nearest)!;
      target.highlightCount += 1;
      if (target.highlights.length < READING_TIMELINE_HIGHLIGHTS_MAX) target.highlights.push(highlightOf(mark));
    }
    if (unsent > 0) built.get(rows.at(-1)!)!.highlightCount += unsent;
  }

  const ordered = (list: OpenSitting[]) => (order === 'newest' ? list.toReversed() : list).map((sitting) => built.get(sitting)!);
  const sittings = ordered(long);
  const shown = full || sittings.length <= READING_TIMELINE_DAY_ROWS_FULL ? sittings : sittings.slice(0, READING_TIMELINE_DAY_ROWS);
  const rest = sittings.slice(shown.length);
  const more: ReadingTimelineMoreSittings | null =
    rest.length === 0
      ? null
      : {
          sittings: rest.length,
          seconds: rest.reduce((sum, sitting) => sum + sitting.seconds, 0),
          ended: rest.flatMap((sitting) => sitting.milestones).filter((milestone) => milestone.kind === 'completed').length,
          bookIds: [...new Set(rest.map((sitting) => sitting.bookId))],
        };
  const brief: ReadingTimelineBriefSittings | null =
    short.length === 0
      ? null
      : {
          books: new Set(short.map((sitting) => sitting.workKey)).size,
          seconds: short.reduce((sum, sitting) => sum + sitting.seconds, 0),
          sittings: ordered(short),
        };

  const listeningSeconds = open.reduce((sum, sitting) => sum + (sitting.medium === 'listening' ? sitting.seconds : 0), 0);
  const readingSeconds = open.reduce((sum, sitting) => sum + sitting.seconds, 0) - listeningSeconds;
  const day: ReadingTimelineDay = {
    day: draft.day,
    seconds: readingSeconds + listeningSeconds + draft.removedSeconds,
    readingSeconds,
    listeningSeconds,
    removedSeconds: draft.removedSeconds,
    sittings: shown,
    more,
    brief,
    milestones: [...ends, ...starts],
    achievements: draft.achievements,
    highlights: [...highlights.values()],
    journal: draft.journal,
  };
  const empty =
    open.length === 0 &&
    day.removedSeconds === 0 &&
    day.milestones.length === 0 &&
    day.achievements.length === 0 &&
    day.highlights.length === 0 &&
    day.journal.length === 0;
  return empty ? null : day;
}

/** Turns what was recorded in a range into days, in the order asked for. Days with nothing to show are left out. */
export function buildTimelineDays(
  rows: TimelineRows,
  options: { timeZone: string; range: TimelineRange; order: ReadingTimelineOrder; full?: boolean },
): ReadingTimelineDay[] {
  const { range } = options;
  const drafts = new Map<string, DayDraft>();
  const within = (day: string) => (range.from === null || day >= range.from) && (range.to === null || day <= range.to);
  const draft = (day: string): DayDraft => {
    let found = drafts.get(day);
    if (!found) {
      found = { day, pieces: [], reads: [], highlights: [], journal: [], achievements: [], removedSeconds: 0 };
      drafts.set(day, found);
    }
    return found;
  };

  for (const row of rows.sessions) {
    const parts = sessionParts(row, options.timeZone);
    for (const { day, part, start, end } of parts) {
      if (within(day)) draft(day).pieces.push({ row, part, start, end, crosses: parts.length > 1 });
    }
  }
  for (const read of rows.reads) {
    if (read.outcome && read.endedOn && within(read.endedOn)) draft(read.endedOn).reads.push({ read, kind: read.outcome });
    // A read that began and ended the same day is one line: its ending says "in one day".
    const oneDay = read.outcome !== null && read.startedOn === read.endedOn;
    if (read.startedOn && !oneDay && within(read.startedOn)) draft(read.startedOn).reads.push({ read, kind: 'started' });
  }
  for (const mark of rows.highlights) if (within(mark.day)) draft(mark.day).highlights.push(mark);
  for (const { day, ...entry } of rows.journal) if (within(day)) draft(day).journal.push(entry);
  for (const { day, ...achievement } of rows.achievements) if (within(day)) draft(day).achievements.push(achievement);
  for (const [day, seconds] of rows.removedSeconds) if (within(day)) draft(day).removedSeconds = seconds;

  const direction = options.order === 'newest' ? -1 : 1;
  return [...drafts.values()]
    .sort((a, b) => direction * a.day.localeCompare(b.day))
    .flatMap((item) => buildDay(item, options.order, options.full === true) ?? []);
}
