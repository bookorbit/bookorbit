import { useI18n } from 'vue-i18n'

import type { ScrollerConfig, DashboardShelfType, ScrollerType } from '@bookorbit/types'
import type { MessageSchema } from '@/i18n'
import type { BoardItem } from '../lib/board-order'
import { isListShelfType, shelfListId } from '../lib/list-shelf'
import type { DashboardWidgetType } from '../lib/widget-lineup'

type WidgetNameKey = keyof MessageSchema['dashboard']['settings']['widgetNames'] & keyof MessageSchema['dashboard']['settings']['widgetDescriptions']
type ShelfNameKey = keyof MessageSchema['dashboard']['settings']['shelfNames'] & keyof MessageSchema['dashboard']['settings']['shelfDescriptions']

// Typed against the English catalog so a renamed or removed message fails typecheck
// instead of silently rendering a raw key path.
const WIDGET_NAME_KEYS: Record<DashboardWidgetType, WidgetNameKey> = {
  'reading-streak': 'readingStreak',
  'currently-reading': 'currentlyReading',
  'reading-goal': 'readingGoal',
  'monthly-challenge': 'monthlyChallenge',
  'highlight-of-the-day': 'highlightOfTheDay',
  'time-to-read': 'timeToRead',
  'pick-for-me': 'pickForMe',
  'your-week': 'yourWeek',
  'your-series': 'yourSeries',
  'your-authors': 'yourAuthors',
  'where-were-we': 'whereWereWe',
  'on-its-way': 'onItsWay',
}

const SHELF_NAME_KEYS: Record<ScrollerType, ShelfNameKey> = {
  'recently-added': 'recentlyAdded',
  'continue-reading': 'continueReading',
  'continue-listening': 'continueListening',
  'want-to-read': 'wantToRead',
  'up-next-in-series': 'upNextInSeries',
  random: 'random',
  'smart-scope': 'smartScope',
  collection: 'collection',
}

/** What brings a card onto the page that has nothing to show yet. */
const WIDGET_WAIT_KEYS: Partial<Record<DashboardWidgetType, keyof MessageSchema['dashboard']['arrange']['waiting']>> = {
  'currently-reading': 'openBook',
  'where-were-we': 'openBook',
  'your-week': 'readingDay',
  'reading-streak': 'readingDay',
  'highlight-of-the-day': 'highlight',
  'your-series': 'series',
  'on-its-way': 'request',
}

export function useDashboardLabels() {
  const { t } = useI18n()

  function widgetName(type: DashboardWidgetType): string {
    return t(`dashboard.settings.widgetNames.${WIDGET_NAME_KEYS[type]}`)
  }

  function widgetDescription(type: DashboardWidgetType): string {
    return t(`dashboard.settings.widgetDescriptions.${WIDGET_NAME_KEYS[type]}`)
  }

  function widgetWait(type: DashboardWidgetType): string {
    return t(`dashboard.arrange.waiting.${WIDGET_WAIT_KEYS[type] ?? 'other'}`)
  }

  function shelfTypeName(type: DashboardShelfType): string {
    if (type === 'discovery') return t('discover.title')
    return t(`dashboard.settings.shelfNames.${SHELF_NAME_KEYS[type]}`)
  }

  function shelfDescription(type: DashboardShelfType): string {
    if (type === 'discovery') return t('discover.dashboard')
    return t(`dashboard.settings.shelfDescriptions.${SHELF_NAME_KEYS[type]}`)
  }

  // A Smart Scope or collection shelf is titled with the name its owner gave it, which is content and
  // stays untranslated. Every other shelf resolves from its type: the persisted `label` predates
  // localization and holds a fixed English string that would survive a language change.
  function shelfTitle(scroller: ScrollerConfig): string {
    if (!isListShelfType(scroller.type)) return shelfTypeName(scroller.type)
    const listName = shelfListId(scroller) ? scroller.label.trim() : ''
    return listName || shelfTypeName(scroller.type)
  }

  function itemName(item: BoardItem): string {
    if (item.kind === 'shelf') return shelfTitle(item.shelf)
    return item.type === 'get-started' ? t('dashboard.widgets.getStarted.title') : widgetName(item.type)
  }

  return { widgetName, widgetDescription, widgetWait, shelfTypeName, shelfDescription, shelfTitle, itemName }
}
