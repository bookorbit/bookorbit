import type { Component } from 'vue'
import {
  BookOpen,
  CalendarDays,
  Dices,
  Download,
  Flame,
  Highlighter,
  LibraryBig,
  ListChecks,
  ScrollText,
  Swords,
  Target,
  Timer,
  Users,
} from '@lucide/vue'

import type { DashboardCardType } from './board-order'

export const WIDGET_ICONS: Record<DashboardCardType, Component> = {
  'currently-reading': BookOpen,
  'reading-goal': Target,
  'time-to-read': Timer,
  'pick-for-me': Dices,
  'your-week': CalendarDays,
  'reading-streak': Flame,
  'your-series': LibraryBig,
  'highlight-of-the-day': Highlighter,
  'monthly-challenge': Swords,
  'your-authors': Users,
  'where-were-we': ScrollText,
  'on-its-way': Download,
  'get-started': ListChecks,
}
