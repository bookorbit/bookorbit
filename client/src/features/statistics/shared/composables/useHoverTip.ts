import { reactive } from 'vue'

export interface HoverTipLine {
  text: string
  /** Secondary text after the main text, in the muted colour. */
  detail?: string
  /** A colour swatch before the text. */
  swatch?: string
  /** The whole line in the muted colour. */
  muted?: boolean
  bold?: boolean
}

export interface HoverTipContent {
  title: string
  lines: HoverTipLine[]
}

const state = reactive<{ content: HoverTipContent | null; x: number; y: number }>({ content: null, x: 0, y: 0 })

/**
 * One pointer tooltip for the HTML-drawn parts of the tab (calendar days, shelf covers, ribbon
 * segments). Each of those also carries an accessible name, so the tooltip only repeats it for pointers.
 */
export function useHoverTip() {
  function show(event: MouseEvent, content: HoverTipContent) {
    state.content = content
    state.x = event.clientX
    state.y = event.clientY
  }

  function move(event: MouseEvent) {
    if (!state.content) return
    state.x = event.clientX
    state.y = event.clientY
  }

  function hide() {
    state.content = null
  }

  return { state, show, move, hide }
}
