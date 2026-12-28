import { CircleSlash, Copy, Layers, Split } from '@lucide/vue'
import type { Component } from 'vue'
import type { NameState } from '@bookorbit/types'

/** The filter's dot and the row's label share one colour. */
export const STATE_ICONS: Record<NameState, Component> = { same: Copy, similar: Layers, several: Split, empty: CircleSlash }

export const STATE_PILLS: Record<NameState, string> = {
  same: 'bg-[var(--pill-source-blue)]/12 text-[var(--pill-source-blue)]',
  similar: 'bg-[var(--pill-source-purple)]/12 text-[var(--pill-source-purple)]',
  several: 'bg-[var(--pill-source-green)]/12 text-[var(--pill-source-green)]',
  empty: 'bg-[var(--pill-warning)]/12 text-[var(--pill-warning)]',
}

export const STATE_DOTS: Record<NameState, string> = {
  same: 'bg-[var(--pill-source-blue)]',
  similar: 'bg-[var(--pill-source-purple)]',
  several: 'bg-[var(--pill-source-green)]',
  empty: 'bg-[var(--pill-warning)]',
}
