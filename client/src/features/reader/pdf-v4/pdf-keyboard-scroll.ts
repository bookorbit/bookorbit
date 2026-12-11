export interface PdfScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  scrollableY: boolean
}

export type PdfScreenScroll = { action: 'scroll'; top: number } | { action: 'turn' }

export type PdfSpaceKeyAction = 'ignore' | 'scroll' | 'release-and-scroll'

const EDGE_TOLERANCE_PX = 0.5
const OVERLAP_RATIO = 0.06
const MIN_OVERLAP_PX = 36
const MAX_OVERLAP_PX = 80

const TEXT_ENTRY = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
const SPACE_ACTIVATED = 'button, summary, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]'

/**
 * One screen of scrolling that keeps about two lines of the previous screen in view, or a page
 * turn once the view already rests on that edge, so the same key reads through a whole document.
 */
export function planScreenScroll(metrics: PdfScrollMetrics, back: boolean): PdfScreenScroll {
  if (!metrics.scrollableY || metrics.clientHeight <= 0) return { action: 'turn' }
  const atEdge = back ? metrics.scrollTop <= EDGE_TOLERANCE_PX : metrics.scrollTop + metrics.clientHeight >= metrics.scrollHeight - EDGE_TOLERANCE_PX
  if (atEdge) return { action: 'turn' }
  const overlap = Math.min(MAX_OVERLAP_PX, Math.max(MIN_OVERLAP_PX, Math.round(metrics.clientHeight * OVERLAP_RATIO)))
  const step = Math.max(1, metrics.clientHeight - overlap)
  return { action: 'scroll', top: back ? -step : step }
}

/**
 * Whether Space scrolls the document from `target`. Text entry and open overlays keep the key, and
 * so does a control that Space activates, unless a pointer put focus there: a clicked toolbar
 * button stays focused, and Space would press it again instead of reading on.
 */
export function pdfSpaceKeyAction(target: EventTarget | null, focusedByPointer: boolean): PdfSpaceKeyAction {
  if (!(target instanceof Element)) return 'scroll'
  if (target.closest(`${TEXT_ENTRY}, ${OVERLAY}`)) return 'ignore'
  if (!target.closest(SPACE_ACTIVATED)) return 'scroll'
  return focusedByPointer ? 'release-and-scroll' : 'ignore'
}
