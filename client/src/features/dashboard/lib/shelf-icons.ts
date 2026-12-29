import type { Component } from 'vue'
import { Aperture, BookMarked, BookmarkPlus, Compass, FolderOpen, Headphones, ListOrdered, Shuffle, Sparkles } from '@lucide/vue'
import type { DashboardShelfType } from '@bookorbit/types'

export const SHELF_ICONS: Record<DashboardShelfType, Component> = {
  'continue-reading': BookMarked,
  'continue-listening': Headphones,
  'want-to-read': BookmarkPlus,
  'up-next-in-series': ListOrdered,
  'recently-added': Sparkles,
  random: Shuffle,
  discovery: Compass,
  'smart-scope': Aperture,
  collection: FolderOpen,
}
