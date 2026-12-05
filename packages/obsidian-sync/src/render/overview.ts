import type { BookOrbitClient } from '../api.js';
import { frontmatter, formatHours, inlineField, mdTable } from '../markdown.js';
import { computeStreaks, type StreakSummary } from '../stats.js';
import type { BookCard, DashboardScrollerResponse, UserDailyReadingStat, UserGoalTrajectory, UserStatisticsSummary } from '../types.js';

export interface OverviewData {
  summary: UserStatisticsSummary;
  goal: UserGoalTrajectory | null;
  streak: StreakSummary;
  currentlyReading: BookCard[];
  heatmapDays: UserDailyReadingStat[];
}

export async function fetchOverviewData(client: BookOrbitClient, windowDays: number): Promise<OverviewData> {
  const [summary, goal, heatmap, currentlyReading] = await Promise.all([
    client.getUserSummary().catch(() => null),
    client.getGoalTrajectory().catch(() => null),
    client.getReadingHeatmap(windowDays).catch(() => [] as UserDailyReadingStat[]),
    client
      .getScroller('continue-reading', 25)
      .catch(() => null)
      .then((shelf: DashboardScrollerResponse | null) => shelf?.books ?? []),
  ]);
  return {
    summary: summary ?? {
      trackedBooks: 0,
      startedBooks: 0,
      inProgressBooks: 0,
      completedBooks: 0,
      meanProgressPercent: 0,
    },
    goal,
    streak: computeStreaks(heatmap),
    currentlyReading,
    heatmapDays: heatmap,
  };
}

function streakLine(days: boolean[]): string {
  return days.map((read, i) => `${i === days.length - 1 ? 'today ' : ''}${read ? '▰' : '▱'}`).join(' ');
}

function primaryFormat(book: BookCard): string {
  return book.files.find((file) => file.role === 'primary')?.format ?? book.files[0]?.format ?? '-';
}

export function renderOverview(data: OverviewData, generatedAt: string): string {
  const { summary, goal, streak, currentlyReading, heatmapDays } = data;
  const parts: string[] = [];

  parts.push(
    frontmatter({
      tags: ['bookorbit', 'dashboard'],
      generated: generatedAt,
      'bookorbit-note': 'overview',
    }),
    '# 📊 BookOrbit Dashboard',
    '',
    `> Synced ${generatedAt.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}`,
    '',
  );

  /* ---- Reading stats ---- */
  parts.push('## Reading Stats', '');
  parts.push(inlineField('tracked-books', summary.trackedBooks));
  parts.push(inlineField('started-books', summary.startedBooks));
  parts.push(inlineField('in-progress-books', summary.inProgressBooks));
  parts.push(inlineField('completed-books', summary.completedBooks));
  parts.push(inlineField('mean-progress-percent', `${summary.meanProgressPercent}%`));

  const totalSeconds = heatmapDays.reduce((sum, day) => sum + day.readingSeconds, 0);
  const activeDays = heatmapDays.filter((day) => day.readingSeconds > 0).length;
  if (heatmapDays.length) {
    parts.push(inlineField('reading-hours', formatHours(totalSeconds)));
    parts.push(inlineField('reading-days', activeDays));
  }
  parts.push('');

  /* ---- Reading goal (goal trajectory is on the open API) ---- */
  const latest = goal?.points.at(-1);
  if (goal && goal.goalBooks > 0 && latest) {
    parts.push('## 🎯 Reading Goal', '');
    parts.push(inlineField('goal-books', goal.goalBooks));
    parts.push(inlineField('goal-completed', latest.actualCumulative));
    parts.push(inlineField('goal-year', latest.year));
    parts.push('', `Progress: ${latest.actualCumulative} / ${goal.goalBooks} (${Math.round((latest.actualCumulative / goal.goalBooks) * 100)}%)`, '');
  }

  /* ---- Streak ---- */
  parts.push('## 🔥 Reading Streak', '');
  parts.push(inlineField('current-streak', streak.current));
  parts.push(inlineField('longest-streak', streak.longest));
  parts.push('', `Last 7 days:  ${streakLine(streak.lastSevenDays)}`, '');

  /* ---- Currently reading ---- */
  if (currentlyReading.length) {
    parts.push('## 📖 Currently Reading', '');
    const rows = currentlyReading.map((book) => [
      book.title ?? '(untitled)',
      book.authors.join(', ') || '-',
      `${Math.round(book.readingProgress ?? 0)}%`,
      primaryFormat(book),
    ]);
    parts.push(mdTable(['Book', 'Author(s)', 'Progress', 'Format'], rows), '');
  }

  /* ---- Navigation ---- */
  parts.push(
    '## Related notes',
    '',
    '- [[Reading Heatmap]] - daily reading time',
    '- [[Reading Log]] - currently reading, recent sessions, finishes',
    '- [[Library Stats]] - formats, genres, authors',
    '- [[Highlights]] - annotations & highlights',
    '',
  );

  return parts.join('\n');
}
