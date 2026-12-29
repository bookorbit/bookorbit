import type { SortOrder } from './address'

export interface NamesColumn {
  key: string
  /** Percent of the table. */
  width: number
  /** What it needs in a table too small for its percentage. Columns without it share the rest. */
  px?: number
  label?: string
  end?: boolean
  sorted?: SortOrder | null
}

export function rowClass({ open = false, on = false }: { open?: boolean; on?: boolean } = {}): string {
  return `h-[41px] transition-colors hover:bg-accent [&>td]:border-b [&>td]:border-border [&>td]:pt-px ${open ? 'bg-primary/12' : on ? 'bg-primary/8' : ''}`
}

/** The bar at the start of the row whose panel is open. */
export const OPEN_BAR = 'shadow-[inset_3px_0_0_var(--primary)] rtl:shadow-[inset_-3px_0_0_var(--primary)]'

export type NameAction = 'rename' | 'sort-name' | 'merge' | 'split' | 'delete' | 'open' | 'keep-apart'

/** A click on a control inside a row is that control's own. */
export function isRowClick(event: MouseEvent): boolean {
  return event.target instanceof Element && !event.target.closest('button, a, input, label, [role="menu"]')
}
