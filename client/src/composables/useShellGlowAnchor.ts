import { onScopeDispose, type Ref } from 'vue'
import { useResizeObserver } from '@vueuse/core'

const ANCHOR_PROPERTIES = ['--glow-cx', '--glow-cy', '--glow-cw'] as const

/**
 * Publishes where the top glow sits as --glow-cx, --glow-cy and --glow-cw on <html>, so the light that
 * panels draw with fixed backgrounds (main.css) lines up with the glow. The glow spans the main column,
 * so its box changes whenever the window or the sidebar does.
 */
export function useShellGlowAnchor(glow: Ref<HTMLElement | null>) {
  const root = document.documentElement

  useResizeObserver(glow, () => {
    const box = glow.value?.getBoundingClientRect()
    if (!box) return
    root.style.setProperty('--glow-cx', `${Math.round(box.left + box.width / 2)}px`)
    root.style.setProperty('--glow-cy', `${Math.round(box.top)}px`)
    root.style.setProperty('--glow-cw', `${Math.round(box.width)}px`)
  })

  onScopeDispose(() => {
    for (const property of ANCHOR_PROPERTIES) root.style.removeProperty(property)
  })
}
