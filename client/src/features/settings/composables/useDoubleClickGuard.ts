import { watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { PointerDownOutsideEvent } from 'reka-ui'

/**
 * The second half of a double click on what opens a sheet, or changes its step, meets whatever is
 * there by then: another button, or the page behind, which closes the sheet again. Here it does
 * nothing. Only the browser knows which clicks belong together, and `detail` counts them.
 *
 * `step` is null while the sheet is closed, and undefined for one without steps, which is left alone.
 */
export function useDoubleClickGuard(sheet: Readonly<Ref<HTMLElement | null>>, step: () => string | null | undefined, pressedOutside: () => void) {
  let pressedIn: string | null | undefined
  let isPressOutside = false

  watch(step, (current) => {
    if (current === null) pressedIn = undefined
  })

  function handlePress(event: MouseEvent): void {
    const current = step()
    if (current === undefined) return
    if (event.detail < 2) {
      pressedIn = current
    } else if (pressedIn !== current) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  /** What reka reports is the press, which does not count. The click that it becomes does. */
  function handlePressOutside(event: PointerDownOutsideEvent): void {
    if (step() === undefined || event.detail.originalEvent.pointerType !== 'mouse') return
    event.preventDefault()
    isPressOutside = true
  }

  function forgetPressOutside(): void {
    isPressOutside = false
  }

  function handleClickAnywhere(event: MouseEvent): void {
    if (!isPressOutside) return
    forgetPressOutside()
    if (event.detail < 2) pressedOutside()
  }

  // Not in the template: Vue lets a button miss a click that came to a listener above it first, when it is new itself.
  useEventListener(sheet, ['mousedown', 'click'], handlePress, { capture: true })
  useEventListener(document, 'pointerdown', forgetPressOutside, { capture: true })
  useEventListener(document, 'click', handleClickAnywhere, { capture: true })

  return { handlePressOutside }
}
