import type { ReadingStatsDevice, ReadingTimelineCalendarDay, ReadingTimelineMonth } from '@bookorbit/types';
import { READING_TIMELINE_DAY_ROWS, READING_TIMELINE_DAY_ROWS_FULL } from '@bookorbit/types';

import type { TimelineCalendarGroup, TimelineCalendarNote } from './reading-timeline.repository';
import { BRIEF_SITTING_SECONDS } from './timeline-days';

/** Longer runs of one kind of milestone share a line. */
const MILESTONE_LINES_MAX = 3;

interface DayTotals {
  day: string;
  seconds: number;
  listeningSeconds: number;
  /** Seconds per edition and medium: about one line each. */
  stretches: Map<string, number>;
  notes: Partial<Record<TimelineCalendarNote['kind'], number>>;
  removed: boolean;
}

interface MonthTotals {
  readingSeconds: number;
  listeningSeconds: number;
  seconds: number;
  daysRead: number;
  titles: Set<string>;
  finished: number;
  highlights: number;
  devices: Map<ReadingStatsDevice, number>;
  longestDay: ReadingTimelineMonth['longestDay'];
}

function linesOf(day: DayTotals): number {
  const stretches = [...day.stretches.values()];
  const long = stretches.filter((seconds) => seconds >= BRIEF_SITTING_SECONDS).length;
  const rows = long > READING_TIMELINE_DAY_ROWS_FULL ? READING_TIMELINE_DAY_ROWS + 1 : long;
  const run = (count = 0) => (count > MILESTONE_LINES_MAX ? 1 : count);
  // A milestone or highlight of a book read that day sits on its row, so these only add lines of their own without one.
  const loose = long > 0 ? 0 : run((day.notes.completed ?? 0) + (day.notes.stopped ?? 0)) + run(day.notes.started) + (day.notes.highlight ? 1 : 0);
  return rows + (long < stretches.length ? 1 : 0) + loose + (day.notes.journal ?? 0) + (day.notes.achievement ? 1 : 0) + (day.removed ? 1 : 0);
}

/** Every day and month with something to show, oldest first, from per-day totals. */
export function buildTimelineCalendar(
  groups: readonly TimelineCalendarGroup[],
  notes: readonly TimelineCalendarNote[],
  removedSeconds: ReadonlyMap<string, number>,
): { days: ReadingTimelineCalendarDay[]; months: ReadingTimelineMonth[] } {
  const days = new Map<string, DayTotals>();
  const months = new Map<string, MonthTotals>();
  const dayAt = (day: string): DayTotals => {
    let found = days.get(day);
    if (!found) days.set(day, (found = { day, seconds: 0, listeningSeconds: 0, stretches: new Map(), notes: {}, removed: false }));
    return found;
  };
  const monthAt = (day: string): MonthTotals => {
    const key = day.slice(0, 7);
    let found = months.get(key);
    if (!found) {
      found = {
        readingSeconds: 0,
        listeningSeconds: 0,
        seconds: 0,
        daysRead: 0,
        titles: new Set(),
        finished: 0,
        highlights: 0,
        devices: new Map(),
        longestDay: null,
      };
      months.set(key, found);
    }
    return found;
  };

  for (const group of groups) {
    const day = dayAt(group.day);
    const month = monthAt(group.day);
    const stretch = `${group.bookId}:${group.medium}`;
    day.seconds += group.seconds;
    day.stretches.set(stretch, (day.stretches.get(stretch) ?? 0) + group.seconds);
    month.titles.add(group.workKey);
    month.devices.set(group.device, (month.devices.get(group.device) ?? 0) + group.seconds);
    if (group.medium === 'listening') {
      day.listeningSeconds += group.seconds;
      month.listeningSeconds += group.seconds;
    } else month.readingSeconds += group.seconds;
  }
  for (const [day, seconds] of removedSeconds) {
    const totals = dayAt(day);
    totals.seconds += seconds;
    totals.removed = true;
  }
  for (const { kind, day, count } of notes) {
    dayAt(day).notes[kind] = count;
    if (kind === 'completed') monthAt(day).finished += count;
    if (kind === 'highlight') monthAt(day).highlights += count;
  }

  const ordered = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const day of ordered) {
    const month = monthAt(day.day);
    month.seconds += day.seconds;
    if (day.seconds === 0) continue;
    month.daysRead += 1;
    if (!month.longestDay || day.seconds > month.longestDay.seconds) month.longestDay = { day: day.day, seconds: day.seconds };
  }

  return {
    days: ordered.map((day) => ({ day: day.day, seconds: day.seconds, listeningSeconds: day.listeningSeconds, lines: linesOf(day) })),
    months: [...months]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, { titles, devices, ...totals }]) => ({
        month,
        ...totals,
        books: titles.size,
        devices: [...devices].map(([device, seconds]) => ({ device, seconds })).sort((a, b) => b.seconds - a.seconds),
      })),
  };
}
