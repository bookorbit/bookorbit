import { Ban, Bookmark, Building2, EqualNot, GitMerge, Languages, Library, Mic, Tag, Users } from '@lucide/vue'
import type { Component } from 'vue'
import type { EntityType, NamesSummary } from '@bookorbit/types'

export const REMEMBERED_SECTIONS = ['merges', 'kept-apart', 'blocked-genres'] as const
export type RememberedSection = (typeof REMEMBERED_SECTIONS)[number]
export type NamesSection = EntityType | RememberedSection

/** The order of the list down the side. */
export const NAME_KINDS: readonly EntityType[] = ['author', 'genre', 'tag', 'narrator', 'series', 'publisher', 'language']

export const SECTION_ICONS: Record<NamesSection, Component> = {
  author: Users,
  genre: Bookmark,
  tag: Tag,
  narrator: Mic,
  series: Library,
  publisher: Building2,
  language: Languages,
  merges: GitMerge,
  'kept-apart': EqualNot,
  'blocked-genres': Ban,
}

export function isRemembered(section: NamesSection): section is RememberedSection {
  return (REMEMBERED_SECTIONS as readonly string[]).includes(section)
}

/** Null when the summary has not arrived, or when the section is not open to this account. */
export function sectionCount(section: NamesSection, summary: NamesSummary | null): number | null {
  if (!summary) return null
  if (section === 'merges') return summary.merges
  if (section === 'kept-apart') return summary.keptApart
  if (section === 'blocked-genres') return summary.blockedGenres
  return summary.kinds[section]
}
