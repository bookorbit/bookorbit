/**
 * Where a book list remembers its sort, display settings and saved views: under one entity's id, or,
 * for a page that lists no single entity (the books behind a Library Stats number), under
 * `SHARED_VIEW_SCOPE`, once for every visit to that kind of page.
 */
export const SHARED_VIEW_SCOPE = 'shared'

export type ViewScopeId = number | typeof SHARED_VIEW_SCOPE
