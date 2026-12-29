import type { Ref } from 'vue'

/**
 * Who moved the page: the reader, the EPUB's own narration, whose sentence is saved along with it, or
 * the audiobook, whose saves move this EPUB's place by themselves.
 */
export type RelocationSource = 'text' | 'narration' | 'audiobook'

/** Something that can read the open EPUB aloud, such as its own narration or a synthesized voice. */
export interface ListenSource {
  /** Whether it can speak for this book. */
  readonly isAvailable: Readonly<Ref<boolean>>
  /** Whether a person recorded it, which is what the header button promises. */
  readonly isRecorded: boolean
  /** Whether the header button shows it as on. */
  readonly isSpeaking: Readonly<Ref<boolean>>
  /** What to tell a reader who turns the page while that is not allowed; null whenever it is. */
  readonly pageLock?: Readonly<Ref<string | null>>
  /** Whether it decides the reader's place right now, so a newer one from another device is not offered. */
  readonly holdsPlace: Readonly<Ref<boolean>>
  /** Finds out whether it is available. Undefined when that is known already. */
  prepare?: () => Promise<unknown> | undefined
  /** The header button. */
  toggle: () => Promise<void> | void
  /** Speaks from a selected passage. */
  playFrom: (range: Range | null) => Promise<void>
  pageTurnedByHand?: () => void
  relocationSource?: () => RelocationSource
}
