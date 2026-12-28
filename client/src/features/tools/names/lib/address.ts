import type { LocationQuery, LocationQueryRaw } from 'vue-router'
import { NAME_FILTERS, NAME_SORTS, VALUE_NAME_KINDS, type EntityType, type NameFilter, type NameId, type NameSort } from '@bookorbit/types'
import { NAME_KINDS, REMEMBERED_SECTIONS, isRemembered, type NamesSection } from './kinds'

export const PAGE_SIZES = [25, 50, 100, 200] as const
export const DEFAULT_PAGE_SIZE = 50
const MAX_SEARCH = 200

export type SortOrder = 'asc' | 'desc'

/** Everything the page shows, as its address spells it. */
export interface NamesAddress {
  section: NamesSection
  filter: NameFilter
  search: string
  page: number
  pageSize: number
  sort: NameSort
  order: SortOrder
  openId: NameId | null
}

/** Authors are looked up by name. Of the others, the ones on many books matter first. */
export function defaultSort(section: NamesSection, filter: NameFilter): { sort: NameSort; order: SortOrder } {
  const byName = filter === 'empty' || (section === 'author' && filter !== 'several')
  return byName ? { sort: 'name', order: 'asc' } : { sort: 'bookCount', order: 'desc' }
}

function text(query: LocationQuery, key: string): string {
  const value = query[key]
  return typeof value === 'string' ? value : ''
}

function oneOf<T extends string>(value: string, allowed: readonly T[]): T | null {
  return (allowed as readonly string[]).includes(value) ? (value as T) : null
}

function readOpenId(section: NamesSection, value: string): NameId | null {
  if (!value || isRemembered(section)) return null
  if (VALUE_NAME_KINDS.includes(section)) return value
  return /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null
}

export function parseNamesAddress(query: LocationQuery): NamesAddress {
  const type = text(query, 'type')
  const section: NamesSection = oneOf(type, NAME_KINDS) ?? oneOf(type, REMEMBERED_SECTIONS) ?? 'author'
  const filter = isRemembered(section) ? 'all' : (oneOf(text(query, 'filter'), NAME_FILTERS) ?? 'all')
  const fallback = defaultSort(section, filter)
  const sort = oneOf(text(query, 'sort'), NAME_SORTS)
  const usable = sort && (sort !== 'sortName' || section === 'author') ? sort : null
  const page = Number(text(query, 'page'))
  const pageSize = Number(text(query, 'size'))
  return {
    section,
    filter,
    search: text(query, 'q').slice(0, MAX_SEARCH),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    pageSize: (PAGE_SIZES as readonly number[]).includes(pageSize) ? pageSize : DEFAULT_PAGE_SIZE,
    sort: usable ?? fallback.sort,
    order: usable ? (oneOf(text(query, 'order'), ['asc', 'desc'] as const) ?? 'asc') : fallback.order,
    openId: readOpenId(section, text(query, 'open')),
  }
}

/** Leaves out whatever is as it would be anyway, so an address stays short enough to read. */
export function formatNamesAddress(address: NamesAddress): LocationQueryRaw {
  const fallback = defaultSort(address.section, address.filter)
  const sorted = address.sort !== fallback.sort || address.order !== fallback.order
  return {
    type: address.section,
    ...(address.filter !== 'all' ? { filter: address.filter } : {}),
    ...(address.search ? { q: address.search } : {}),
    ...(sorted ? { sort: address.sort, order: address.order } : {}),
    ...(address.page > 1 ? { page: String(address.page) } : {}),
    ...(address.pageSize !== DEFAULT_PAGE_SIZE ? { size: String(address.pageSize) } : {}),
    ...(address.openId !== null ? { open: String(address.openId) } : {}),
  }
}

/** Another kind or filter starts over: its first page, its own order, no open name. */
export function sectionAddress(current: NamesAddress, section: NamesSection, filter: NameFilter = 'all'): NamesAddress {
  const sameSection = section === current.section
  return {
    section,
    filter,
    search: sameSection ? current.search : '',
    page: 1,
    pageSize: current.pageSize,
    ...defaultSort(section, filter),
    openId: null,
  }
}

export const kindOf = (section: NamesSection): EntityType | null => (isRemembered(section) ? null : section)
