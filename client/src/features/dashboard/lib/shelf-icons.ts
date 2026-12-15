import type { Component } from 'vue'
import { Aperture, BookMarked, BookmarkPlus, Headphones, ListOrdered, Shuffle, Sparkles } from '@lucide/vue'
import type { ScrollerType } from '@bookorbit/types'

export const SHELF_ICONS: Record<ScrollerType, Component> = {
  'continue-reading': BookMarked,
  'continue-listening': Headphones,
  'want-to-read': BookmarkPlus,
  'up-next-in-series': ListOrdered,
  'recently-added': Sparkles,
  random: Shuffle,
  'smart-scope': Aperture,
}
