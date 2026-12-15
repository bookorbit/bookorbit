import { nextTick, onMounted, ref, watch, type Ref } from 'vue'
import { useResizeObserver } from '@vueuse/core'

/** Gives `element` the largest font size at which its text still fits `frame`, and says whether even the smallest one does. */
export function useFitText(
  element: Ref<HTMLElement | null>,
  frame: Ref<HTMLElement | null>,
  text: () => string,
  sizes: { min: number; max: number },
) {
  const fits = ref(true)

  function fit() {
    const target = element.value
    const room = frame.value
    if (!target || !room || room.clientHeight === 0) return
    const overflows = () => target.scrollHeight > room.clientHeight || target.scrollWidth > room.clientWidth

    let low = sizes.min
    let high = sizes.max
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      target.style.fontSize = `${middle}px`
      if (overflows()) high = middle - 1
      else low = middle
    }
    target.style.fontSize = `${low}px`
    fits.value = low > sizes.min || !overflows()
  }

  async function refit() {
    // Measured without the clamp that a passage too long for the card is given.
    fits.value = true
    await nextTick()
    fit()
  }

  onMounted(refit)
  watch(text, refit)
  useResizeObserver(frame, refit)

  return { fits }
}
