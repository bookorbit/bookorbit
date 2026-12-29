import { ref } from 'vue'
import { createPageMarker, type PageContent } from '@/features/reader/epub/lib/page-marker'
import * as ttsApi from '../api/tts.api'

interface FoliateRenderer extends EventTarget {
  getContents?: () => PageContent[]
  scrollToAnchor?: (anchor: Range, select?: boolean) => Promise<void>
}

interface FoliateViewElement extends HTMLElement {
  renderer?: FoliateRenderer
  resolveCFI?: (cfi: string) => { index?: number; anchor?: (doc: Document) => Range } | undefined
}

const TTS_HIGHLIGHT_KEY = '__tts_highlight__'

// Block-level tags, kept identical to Foliate's TTS block segmentation
// (public/assets/foliate/tts.js) and the server extractor
// (tts-text-extractor.service.ts htmlToBlocks). This is what guarantees that
// audio block index N (server) lines up with highlighted paragraph N (client).
const BLOCK_TAGS = new Set([
  'article',
  'aside',
  'audio',
  'blockquote',
  'caption',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'dd',
  'figure',
  'footer',
  'form',
  'figcaption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'math',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'tr',
])

const foliateReady = ref(false)
let rendererRef: FoliateRenderer | null = null
let foliateViewRef: FoliateViewElement | null = null
let chapterDoc: Document | null = null
let chapterBlockRanges: Range[] = []
let cachedVisibleRange: Range | null = null
let relocateCleanup: (() => void) | null = null

const marker = createPageMarker(TTS_HIGHLIGHT_KEY, () => rendererRef?.getContents?.() ?? [])

function rangeText(range: Range): string {
  return range.toString().trim()
}

// Mirror of Foliate's getBlocks() (public/assets/foliate/tts.js): one range per
// block-level element's content, in document order, skipping empty blocks.
function collectBlockRanges(doc: Document): Range[] {
  const body = doc.body
  if (!body) return []
  const ranges: Range[] = []
  let last: Range | null = null
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const name = (node as Element).tagName.toLowerCase()
    if (!BLOCK_TAGS.has(name)) continue
    if (last) {
      last.setEndBefore(node)
      if (rangeText(last)) ranges.push(last)
    }
    last = doc.createRange()
    last.setStart(node, 0)
  }
  if (!last) {
    last = doc.createRange()
    last.setStart(body.firstChild ?? body, 0)
  }
  last.setEndAfter(body.lastChild ?? body)
  if (rangeText(last)) ranges.push(last)
  return ranges
}

function scrollRangeIntoView(range: Range) {
  if (!rendererRef) return
  try {
    void rendererRef.scrollToAnchor?.(range.cloneRange(), false)
  } catch {
    // Range can become stale while a chapter is being redrawn; ignore.
  }
}

export function useFoliateTts() {
  function setFoliateSource(doc: Document, viewEl: HTMLElement) {
    foliateReady.value = false
    chapterBlockRanges = []
    cachedVisibleRange = null

    relocateCleanup?.()
    const onRelocate = (evt: Event) => {
      const range = (evt as CustomEvent).detail?.range as Range | undefined
      if (range) cachedVisibleRange = range
    }
    viewEl.addEventListener('relocate', onRelocate)
    relocateCleanup = () => viewEl.removeEventListener('relocate', onRelocate)

    const foliateView = viewEl as FoliateViewElement
    foliateViewRef = foliateView
    rendererRef = foliateView.renderer ?? null
    chapterDoc = doc
    chapterBlockRanges = collectBlockRanges(doc)

    // Toggle ready on a later tick so per-chapter watchers observe a real
    // false -> true transition and re-run the highlight sync after each load.
    void Promise.resolve().then(() => {
      foliateReady.value = true
    })
  }

  function clearFoliateSource() {
    marker.clear()
    relocateCleanup?.()
    relocateCleanup = null
    rendererRef = null
    foliateViewRef = null
    chapterDoc = null
    chapterBlockRanges = []
    cachedVisibleRange = null
    foliateReady.value = false
  }

  function getVisibleRange(): Range | null {
    return cachedVisibleRange
  }

  // Find the paragraph/block index that contains (or starts at) a range. Uses
  // the same boundary comparison Foliate's TTS.from() uses to locate a block.
  function getBlockIndexForRange(range: Range | null): number {
    if (!range || chapterBlockRanges.length === 0) return -1
    const rangeDoc = range.startContainer?.ownerDocument ?? range.commonAncestorContainer?.ownerDocument
    if (chapterDoc && rangeDoc && rangeDoc !== chapterDoc) return -1
    try {
      for (let i = 0; i < chapterBlockRanges.length; i++) {
        if (range.compareBoundaryPoints(Range.END_TO_START, chapterBlockRanges[i]!) <= 0) return i
      }
    } catch {
      return -1
    }
    return -1
  }

  function highlightBlock(blockIndex: number, scrollIntoView = true): boolean {
    const range = chapterBlockRanges[blockIndex]
    if (!range) return false
    marker.mark(range)
    if (scrollIntoView) scrollRangeIntoView(range)
    return true
  }

  function showResumeHighlightFromBlock(chapterIndex: number, blockIndex: number, currentChapterIndex: number): boolean {
    if (chapterIndex !== currentChapterIndex) return false
    return highlightBlock(Math.max(0, blockIndex), false)
  }

  function showResumeHighlightFromCfi(cfi: string): boolean {
    if (!foliateViewRef || !cfi || /^tts:\d+:\d+$/.test(cfi)) return false
    const resolved = foliateViewRef.resolveCFI?.(cfi)
    const index = resolved?.index
    const anchor = resolved?.anchor
    if (typeof index !== 'number' || typeof anchor !== 'function') return false
    const content = rendererRef?.getContents?.()?.find((x) => x.index === index)
    if (!content?.doc || content.doc !== chapterDoc) return false
    try {
      const range = anchor(content.doc)
      const blockIndex = getBlockIndexForRange(range)
      if (blockIndex >= 0) return highlightBlock(blockIndex, false)
      marker.mark(range)
      return true
    } catch {
      return false
    }
  }

  async function getServerTextBlocks(bookFileId: number, chapterIndex: number): Promise<string[]> {
    const chapterText = await ttsApi.getChapterText(bookFileId, chapterIndex)
    // Each server "sentence" entry is already one paragraph-level block, produced
    // by the same block segmentation Foliate uses. Keep them 1:1 so the audio
    // block index matches the highlighted paragraph index exactly.
    return chapterText.sentences.map((s) => s.text)
  }

  return {
    foliateReady,
    setFoliateSource,
    clearFoliateSource,
    getVisibleRange,
    getBlockIndexForRange,
    highlightBlock,
    showResumeHighlightFromCfi,
    showResumeHighlightFromBlock,
    clearHighlight: marker.clear,
    getServerTextBlocks,
  }
}
