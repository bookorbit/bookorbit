const VOICE_COLOR = '#4FC3F7'

type Draw = (rects: DOMRectList, options?: { color?: string }) => Element

/** One chapter document the page engine is showing, and the layer its highlights are drawn on. */
export interface PageContent {
  index: number
  doc?: Document
  overlayer?: {
    add(key: string, range: Range, draw: (rects: DOMRectList, opts: unknown) => Element, options: unknown): void
    remove(key: string): void
  }
}

function createSvgElement(tag: string): SVGElement {
  return document.createElementNS('http://www.w3.org/2000/svg', tag)
}

function drawHighlight(rects: DOMRectList, options?: { color?: string }): Element {
  const g = createSvgElement('g')
  g.setAttribute('fill', options?.color ?? 'red')
  ;(g as SVGGElement).style.opacity = 'var(--overlayer-highlight-opacity, .3)'
  ;(g as SVGGElement).style.mixBlendMode = 'var(--overlayer-highlight-blend-mode, normal)'
  for (const { left, top, height, width } of rects) {
    const rect = createSvgElement('rect')
    rect.setAttribute('x', String(left))
    rect.setAttribute('y', String(top))
    rect.setAttribute('height', String(height))
    rect.setAttribute('width', String(width))
    g.append(rect)
  }
  return g
}

/** Marks the passage being read aloud. There is one mark per `key`, it is never saved, and clicks go through it. */
export function createPageMarker(key: string, getContents: () => PageContent[]) {
  function mark(range: Range) {
    try {
      const contents = getContents()
      const doc = range.commonAncestorContainer.ownerDocument
      const overlayer = (contents.find((content) => content.doc === doc) ?? contents[0])?.overlayer
      if (!overlayer) return
      const draw = (overlayer.constructor as { highlight?: Draw } | undefined)?.highlight ?? drawHighlight
      overlayer.remove(key)
      overlayer.add(key, range, draw as (rects: DOMRectList, opts: unknown) => Element, { color: VOICE_COLOR, passive: true })
    } catch {
      // Overlayer may not be attached yet on the very first paint; safe to ignore.
    }
  }

  function clear() {
    try {
      for (const content of getContents()) content.overlayer?.remove(key)
    } catch {
      // Ignore - overlayer may have been torn down already.
    }
  }

  return { mark, clear }
}
