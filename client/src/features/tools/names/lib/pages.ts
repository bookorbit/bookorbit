export type PageItem = number | 'gap'

/** The first and last page, and three around the current one. A gap never stands in for a single page. */
export function pageItems(page: number, pages: number): PageItem[] {
  const start = Math.max(1, Math.min(page - 1, pages - 2))
  const near = Array.from({ length: Math.min(3, pages) }, (_, index) => start + index)
  const items: PageItem[] = [...near]
  if (start === 2) items.unshift(1)
  else if (start > 2) items.unshift(1, ...(start === 3 ? [2] : (['gap'] as const)))
  const last = near.at(-1) ?? 1
  if (last === pages - 1) items.push(pages)
  else if (last < pages - 1) items.push(...(last === pages - 2 ? [pages - 1] : (['gap'] as const)), pages)
  return items
}
