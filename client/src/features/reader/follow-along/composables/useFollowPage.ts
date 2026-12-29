import { shallowRef } from 'vue'
import { createPageMarker, type PageContent } from '../../epub/lib/page-marker'
import type { RelocateDetail } from '../../epub/composables/useFoliate'
import { beginsWithin, overlaps } from '../lib/unit-at-range'

/** A passage of the open EPUB. */
export interface Passage {
  sectionIndex: number
  cfi: string
}

type ResolvedCfi = { index: number; anchor: (doc: Document) => Range | null }

interface PageView {
  resolveCFI?: (cfi: string) => ResolvedCfi | undefined
  renderer?: {
    getContents?: () => PageContent[]
    goTo?: (target: ResolvedCfi) => Promise<unknown>
    scrollToAnchor?: (anchor: Range, select?: boolean) => Promise<unknown>
  }
}

/** The page on screen, as something that follows a voice needs it: marks a passage, and turns to one. */
export function useFollowPage(getView: () => unknown) {
  const view = () => getView() as PageView | null
  const contents = () => view()?.renderer?.getContents?.() ?? []
  const marker = createPageMarker('__follow_along__', contents)
  const visible = shallowRef<Range | null>(null)
  let turning = false
  let next: Passage | null = null

  function rangeOf({ sectionIndex, cfi }: Passage): Range | null {
    const doc = contents().find(({ index }) => index === sectionIndex)?.doc
    if (!doc) return null
    try {
      return view()?.resolveCFI?.(cfi)?.anchor(doc) ?? null
    } catch {
      return null
    }
  }

  /** A fixed layout shows its pages whole, so there a passage is on the page when its chapter is. */
  function isOnPage(passage: Passage, how: typeof overlaps): boolean {
    const range = rangeOf(passage)
    if (!range) return false
    const page = visible.value
    if (!page) return true
    return page.startContainer.ownerDocument === range.startContainer.ownerDocument && how(range, page)
  }

  function mark(passage: Passage) {
    const range = rangeOf(passage)
    if (range) marker.mark(range)
    else marker.clear()
  }

  async function bring(passage: Passage) {
    const { renderer, resolveCFI } = view() ?? {}
    const range = rangeOf(passage)
    if (range && renderer?.scrollToAnchor) {
      await renderer.scrollToAnchor(range, false)
      return
    }
    const resolved = resolveCFI?.call(view(), passage.cfi)
    if (resolved) await renderer?.goTo?.(resolved)
  }

  /** Turns to a passage. One turn runs at a time, and only the newest passage asked for meanwhile is turned to after it. */
  async function turnTo(passage: Passage) {
    next = passage
    if (turning) return
    turning = true
    try {
      while (next) {
        const passageNow: Passage = next
        next = null
        await bring(passageNow)
      }
    } catch {
      // The view was closed, or the chapter would not load; the next sentence tries again.
    } finally {
      turning = false
    }
  }

  const shownDocument = () => visible.value?.startContainer.ownerDocument ?? null

  /** Takes in what the page shows now. False for a chapter that is laid out but not shown yet, which is no place to be. */
  function moved({ range, reason }: RelocateDetail): boolean {
    const shown = shownDocument()
    if (reason === 'anchor' && shown && range && range.startContainer.ownerDocument !== shown) return false
    visible.value = range ?? null
    return true
  }

  /** Whether the reader is on the way to another chapter, which is loaded but not shown yet. */
  function isLeaving(): boolean {
    const shown = shownDocument()
    const loaded = contents()
    return !turning && !!shown && loaded.length > 0 && loaded.every(({ doc }) => doc !== shown)
  }

  /** Turning the page would drop the text a reader is selecting. */
  function hasSelection(): boolean {
    return contents().some(({ doc }) => doc?.getSelection()?.isCollapsed === false)
  }

  return {
    visible,
    isTurning: () => turning,
    rangeOf,
    beginsOnPage: (passage: Passage) => isOnPage(passage, beginsWithin),
    touchesPage: (passage: Passage) => isOnPage(passage, overlaps),
    mark,
    clearMark: marker.clear,
    turnTo,
    moved,
    isLeaving,
    hasSelection,
  }
}
