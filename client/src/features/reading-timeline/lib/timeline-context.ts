import { inject, provide, type ComputedRef, type InjectionKey } from 'vue'
import type { ReadingTimelineBook } from '@bookorbit/types'
import type { SessionEdit } from '../composables/useSessionEditing'

/** What every line of the list needs, whichever level it sits at. */
export interface TimelineContext {
  timezone: ComputedRef<string>
  today: ComputedRef<string>
  /** Only one title is shown, so lines can leave its name out. */
  oneBook: ComputedRef<boolean>
  /** Any filter is on: quiet days then only mean nothing matched. */
  filtered: ComputedRef<boolean>
  bookOf: (id: number | null) => ReadingTimelineBook | null
  isOpen: (key: string) => boolean
  toggle: (key: string) => void
  showOnlyBook: (bookId: number) => void
  /** Opens the dialog for a change to what was recorded. */
  edit: (change: SessionEdit) => void
}

const KEY: InjectionKey<TimelineContext> = Symbol('reading-timeline')

export function provideTimeline(context: TimelineContext): void {
  provide(KEY, context)
}

export function useTimelineContext(): TimelineContext {
  const context = inject(KEY)
  if (!context) throw new Error('Timeline lines render inside the Timeline page')
  return context
}
