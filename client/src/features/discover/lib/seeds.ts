import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import { DISCOVERY_MAX_PICKED, type DiscoverySource } from '@bookorbit/types'
import { isDiscoverySource } from './sources'

/** What a Discover page starts from. It lives in the address, so a list can be linked and reopened. */
export type DiscoverySeedChoice =
  | { kind: 'library' }
  | { kind: 'collection'; id: number }
  | { kind: 'scope'; id: number }
  | { kind: 'books'; ids: number[] }
  | { kind: 'like'; source: DiscoverySource; id: string; title: string; author?: string }

function first(value: LocationQuery[string] | undefined) {
  return (Array.isArray(value) ? value[0] : value) ?? ''
}

function positive(value: string) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

export function parseSeedChoice(query: LocationQuery): DiscoverySeedChoice {
  const [kind, ...rest] = first(query.from).split(':')
  const value = rest.join(':')
  if (kind === 'collection' || kind === 'scope') {
    const id = positive(value)
    if (id) return { kind, id }
  }
  if (kind === 'books') {
    const ids = [...new Set(value.split(',').map(positive))].filter((id): id is number => id !== null).slice(0, DISCOVERY_MAX_PICKED)
    if (ids.length) return { kind, ids }
  }
  if (kind === 'like') {
    const [source, id] = rest
    const title = first(query.title).trim()
    const author = first(query.author).trim()
    if (source && isDiscoverySource(source) && id && title) return { kind, source, id, title, ...(author ? { author } : {}) }
  }
  return { kind: 'library' }
}

export function seedQuery(choice: DiscoverySeedChoice): LocationQueryRaw {
  switch (choice.kind) {
    case 'library':
      return {}
    case 'collection':
    case 'scope':
      return { from: `${choice.kind}:${choice.id}` }
    case 'books':
      return { from: `books:${choice.ids.join(',')}` }
    case 'like':
      return { from: `like:${choice.source}:${choice.id}`, title: choice.title, ...(choice.author ? { author: choice.author } : {}) }
  }
}

/** The Discover API path for a choice, which also keys the session's memory of the list. */
export function seedPath(choice: DiscoverySeedChoice): string {
  switch (choice.kind) {
    case 'library':
      return 'library'
    case 'collection':
      return `collections/${choice.id}`
    case 'scope':
      return `scopes/${choice.id}`
    case 'books':
      return `picked/${choice.ids.join(',')}`
    case 'like': {
      const query = new URLSearchParams({ title: choice.title, ...(choice.author ? { author: choice.author } : {}) })
      return `like/${choice.source}/${encodeURIComponent(choice.id)}?${query}`
    }
  }
}
