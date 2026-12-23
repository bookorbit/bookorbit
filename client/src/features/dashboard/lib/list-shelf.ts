import { SCROLLER_TYPE, type DashboardShelfType, type ScrollerConfig } from '@bookorbit/types'

/** Shelves that show one list the reader picked. The page holds several of a type, each list once. */
export const LIST_SHELF_TYPES = [SCROLLER_TYPE.SMART_SCOPE, SCROLLER_TYPE.COLLECTION] as const
export type ListShelfType = (typeof LIST_SHELF_TYPES)[number]

/** A Smart Scope or a collection, as far as its shelf needs to know it. */
export interface ShelfList {
  id: number
  name: string
}

type ListIds = Pick<ScrollerConfig, 'smartScopeId' | 'collectionId'>

const ID_FIELDS: Record<ListShelfType, keyof ListIds> = {
  'smart-scope': 'smartScopeId',
  collection: 'collectionId',
}

export function isListShelfType(type: DashboardShelfType): type is ListShelfType {
  return (LIST_SHELF_TYPES as readonly DashboardShelfType[]).includes(type)
}

/** The list a shelf shows. Undefined for a shelf that shows none. */
export function shelfListId(shelf: { type: DashboardShelfType } & ListIds): number | undefined {
  return isListShelfType(shelf.type) ? shelf[ID_FIELDS[shelf.type]] : undefined
}

/** `listId` under the name a shelf of this type is stored and requested with. */
export function listIdField(type: DashboardShelfType, listId: number | undefined): ListIds {
  return isListShelfType(type) && listId ? { [ID_FIELDS[type]]: listId } : {}
}
