import type { BookOrbitClient } from '../api.js';
import { mergeDailyStats } from '../daily.js';
import { frontmatter, formatHours, inlineField, isoDayKey, mdTable } from '../markdown.js';
import { computeStreaks, dateKeyInTimeZone, daysSinceStartOfYear, type StreakSummary } from '../stats.js';
import type { BookCard, UserDailyReadingStat, UserGoalTrajectory, UserStatisticsSummary } from '../types.js';

export interface OverviewData {
  summary: UserStatisticsSummary;
  goal: UserGoalTrajectory | null;
  streak: StreakSummary;
  streakWindowDays: number;
  currentlyReading: BookCard[];
  heatmapDays: UserDailyReadingStat[];
}

export async function fetchOverviewData(client: BookOrbitClient, windowDays: number): Promise<OverviewData> {
  const historyDays = Math.max(windowDays, 365);
  const [summary, me, heatmap, daily, shelf] = await Promise.all([
    client.getUserSummary(),
    client.getMe(),
    client.getReadingHeatmap(historyDays),
    client.getDailyReading(historyDays),
    client.getScroller('continue-reading', 25),
  ]);
  const history = mergeDailyStats(heatmap, daily);

  const timezone = me.settings?.timezone || 'UTC';
  const todayKey = dateKeyInTimeZone(new Date(), timezone);
  const readingGoal = me.settings?.dashboardConfig?.readingGoal ?? null;
  // The trajectory endpoint windows by UTC and caps goalBooks at 240, so do not
  // forward a saved goal that the UI allows (up to 300). Override the displayed
  // target with the saved value after reading the completion count.
  const trajectory = readingGoal ? await client.getGoalTrajectory({ days: daysSinceStartOfYear(isoDayKey(new Date())) }) : null;
  const goal = trajectory && readingGoal ? { ...trajectory, goalBooks: readingGoal } : null;

  return {
    summary,
    goal,
    streak: computeStreaks(history, todayKey),
    streakWindowDays: historyDays,
    currentlyReading: shelf.books,
    heatmapDays: history.slice(-windowDays),
  };
}

function streakLine(days: boolean[]): string {
  return days.map((read, i) => `${i === days.length - 1 ? 'today ' : ''}${read ? '▰' : '▱'}`).join(' ');
}

function primaryFormat(book: BookCard): string {
  return book.files.find((file) => file.role === 'primary')?.format ?? book.files[0]?.format ?? '-';
}

export function renderOverview(data: OverviewData, generatedAt: string): string {
  const { summary, goal, streak, streakWindowDays, currentlyReading, heatmapDays } = data;
  const parts: string[] = [];

  parts.push(
    frontmatter({
      tags: ['bookorbit', 'dashboard'],
      generated: generatedAt,
      'bookorbit-note': 'overview',
      'streak-window-days': streakWindowDays,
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
  parts.push('', `Computed from the last ${streakWindowDays} days.`, '', `Last 7 days:  ${streakLine(streak.lastSevenDays)}`, '');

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
