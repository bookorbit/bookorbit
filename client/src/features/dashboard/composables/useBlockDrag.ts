import { nextTick, onScopeDispose, ref, type Ref } from 'vue'

import { orderAt, type BlockRect, type Point } from '../lib/drop-target'

const MOUSE_SLOP = 5
/** A finger that stays put this long picks a block up; one that moves sooner scrolls the page. */
const LONG_PRESS_MS = 220
const TOUCH_SLOP = 8
/** After blocks trade places the pointer has to travel before they may again, or two would swap back and forth. */
const TRAVEL_AFTER_MOVE = 14
const SCROLL_EDGE = 90
const SCROLL_SPEED = 16
const SETTLE_MS = 190

interface Options {
  root: Ref<HTMLElement | null>
  gap: number
  /** Blocks of one kind stand side by side; the others are passed a row at a time. */
  kindOf: (key: string) => string
  reorder: (keys: string[]) => void
  cancel: () => void
}

function prefersStillness(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function scrollParent(element: HTMLElement): HTMLElement {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent)
    if ((overflowY === 'auto' || overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) return parent
  }
  return document.documentElement
}

/**
 * Picks blocks of the page up and puts them down elsewhere. The page takes its new order while the
 * block is still in the air, so what is seen on letting go is what was there already. Blocks are
 * found by their `data-block-key`.
 */
export function useBlockDrag({ root, gap, kindOf, reorder, cancel }: Options) {
  const dragging = ref<string | null>(null)

  let ghost: HTMLElement | null = null
  let grip: Point = { x: 0, y: 0 }
  let pointer: Point = { x: 0, y: 0 }
  let movedAt: Point | null = null
  let frame = 0
  let scroller: HTMLElement | null = null
  let stopPress: (() => void) | null = null

  function elements(): HTMLElement[] {
    return [...(root.value?.querySelectorAll<HTMLElement>('[data-block-key]') ?? [])]
  }

  /** Where a block belongs, whatever movement it is still making on the way there. The root has to be what it is positioned in. */
  function settledRect(element: HTMLElement): { left: number; top: number; right: number; bottom: number } {
    const origin = root.value!.getBoundingClientRect()
    const left = origin.left + element.offsetLeft
    const top = origin.top + element.offsetTop
    return { left, top, right: left + element.offsetWidth, bottom: top + element.offsetHeight }
  }

  function rectOf(element: HTMLElement): BlockRect {
    const key = element.dataset.blockKey!
    return { key, kind: kindOf(key), ...settledRect(element) }
  }

  /** Lets `change` move blocks around and slides each from where it was to where it is. */
  async function slide(change: () => void) {
    const before = new Map(elements().map((element) => [element.dataset.blockKey!, element.getBoundingClientRect()]))
    change()
    await nextTick()
    if (prefersStillness()) return
    for (const element of elements()) {
      const from = before.get(element.dataset.blockKey!)
      if (!from) {
        element.animate?.([{ opacity: 0, transform: 'scale(0.96)' }, {}], { duration: SETTLE_MS, easing: 'ease-out' })
        continue
      }
      const to = settledRect(element)
      const [x, y] = [from.left - to.left, from.top - to.top]
      if (x || y) element.animate?.([{ transform: `translate(${x}px, ${y}px)` }, {}], { duration: SETTLE_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
    }
  }

  function lift(key: string, at: Point, held: { copy: HTMLElement; rect: DOMRect }) {
    const place = elements().find((element) => element.dataset.blockKey === key)
    if (!place) return
    const { rect } = held
    grip = { x: at.x - rect.left, y: at.y - rect.top }
    ghost = held.copy
    ghost.removeAttribute('data-block-key')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.inert = true
    Object.assign(ghost.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: '0',
      zIndex: '60',
      pointerEvents: 'none',
      animation: 'none',
      willChange: 'transform',
    })
    ghost.classList.add('rounded-2xl', 'bg-popover', 'shadow-2xl')
    document.body.append(ghost)
    dragging.value = key
    movedAt = null
    scroller = scrollParent(place)
    follow(at)
    frame = requestAnimationFrame(scrollNearEdge)
  }

  function follow(at: Point) {
    pointer = at
    if (ghost) ghost.style.transform = `translate(${at.x - grip.x}px, ${at.y - grip.y}px) scale(1.015)`
    const key = dragging.value
    if (!key || (movedAt && Math.hypot(at.x - movedAt.x, at.y - movedAt.y) < TRAVEL_AFTER_MOVE)) return

    const rects = elements().map(rectOf)
    const rtl = root.value !== null && getComputedStyle(root.value).direction === 'rtl'
    const next = orderAt(rects, key, at, { gap, rtl })
    if (next.every((entry, index) => entry === rects[index]!.key)) return
    movedAt = at
    void slide(() => reorder(next))
  }

  function scrollNearEdge() {
    if (!dragging.value || !scroller) return
    const { top, bottom } = scroller === document.documentElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect()
    const above = top + SCROLL_EDGE - pointer.y
    const below = pointer.y - (bottom - SCROLL_EDGE)
    const pull = above > 0 ? -above : below > 0 ? below : 0
    if (pull !== 0) {
      const before = scroller.scrollTop
      const by = Math.sign(pull) * Math.min(SCROLL_SPEED, Math.ceil(Math.abs(pull) / 5))
      scroller.scrollTo({ top: before + by, behavior: 'instant' })
      if (scroller.scrollTop !== before) {
        movedAt = null
        follow(pointer)
      }
    }
    frame = requestAnimationFrame(scrollNearEdge)
  }

  function putDown() {
    const key = dragging.value
    const flying = ghost
    const place = elements().find((element) => element.dataset.blockKey === key)
    ghost = null
    dragging.value = null
    cancelAnimationFrame(frame)
    if (!flying) return
    if (!place || prefersStillness() || !flying.animate) {
      flying.remove()
      return
    }
    const { left, top, right } = settledRect(place)
    // What came from the tray is smaller than what it became, and gives way to it.
    const opacity = Math.abs(flying.offsetWidth - (right - left)) > 1 ? 0 : 1
    const landing = flying.animate([{}, { transform: `translate(${left}px, ${top}px)`, opacity }], {
      duration: SETTLE_MS,
      easing: 'ease-out',
      fill: 'forwards',
    })
    landing.onfinish = () => flying.remove()
    landing.oncancel = () => flying.remove()
  }

  /** Follows a press on an element until it lets go, and carries a copy of that element. `pick` names the block to lift, and may put it on the page first. */
  function press(event: PointerEvent, pick: () => string | null | Promise<string | null>) {
    if (event.button !== 0 || stopPress) return
    // The grip is there to be dragged, so a finger on it need not wait.
    const isTouch = event.pointerType === 'touch' && !(event.target as Element).closest('[data-grip]')
    const from = { x: event.clientX, y: event.clientY }
    const source = event.currentTarget as HTMLElement
    let timer: ReturnType<typeof setTimeout> | undefined
    let isLifted = false

    const begin = async (at: Point) => {
      isLifted = true
      clearTimeout(timer)
      // Copied before `pick` can change the page under it.
      const held = { copy: source.cloneNode(true) as HTMLElement, rect: source.getBoundingClientRect() }
      const key = await pick()
      await nextTick()
      if (key !== null && stopPress === stop) lift(key, at, held)
    }
    const onMove = (move: PointerEvent) => {
      const at = { x: move.clientX, y: move.clientY }
      pointer = at
      if (dragging.value) return follow(at)
      if (isLifted) return
      const travelled = Math.hypot(at.x - from.x, at.y - from.y)
      if (isTouch && travelled > TOUCH_SLOP) return stop()
      if (!isTouch && travelled > MOUSE_SLOP) void begin(at)
    }
    const onTouchMove = (touch: TouchEvent) => {
      if (isLifted) touch.preventDefault()
    }
    const onContextMenu = (menu: Event) => {
      if (event.pointerType === 'touch') menu.preventDefault()
    }
    const onKey = (key: KeyboardEvent) => {
      if (key.key !== 'Escape' || !dragging.value) return
      key.stopPropagation()
      void slide(cancel)
      stop()
    }
    // A press that became a drag must not also click what it started on.
    const onClick = (click: MouseEvent) => {
      if (!isLifted) return
      click.preventDefault()
      click.stopPropagation()
    }
    const stop = () => {
      clearTimeout(timer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKey, true)
      setTimeout(() => window.removeEventListener('click', onClick, true))
      stopPress = null
      putDown()
    }

    if (isTouch) timer = setTimeout(() => void begin(pointer), LONG_PRESS_MS)
    pointer = from
    stopPress = stop
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('contextmenu', onContextMenu)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('click', onClick, true)
  }

  onScopeDispose(() => stopPress?.())

  return { dragging, press, slide }
}
