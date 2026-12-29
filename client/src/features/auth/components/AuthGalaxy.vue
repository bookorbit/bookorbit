<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useDebounceFn, useResizeObserver } from '@vueuse/core'
import { readCssColor, rgbOf, toLegacyColor } from '@/lib/css-color'
import { useLocaleStore } from '@/stores/locale'
import { useThemeStore } from '@/stores/theme'
import { clearSkyMask, type GalaxyScene, type Rgb, type Twinkle } from '../lib/galaxy'
import { drawnGalaxy, requestGalaxy, subscribeToGalaxy } from '../lib/galaxy-renderer'
import type { GalaxyPicture } from '../lib/galaxy.worker'

const props = defineProps<{
  split: boolean
  /** Text the sky must stay clear of. */
  clear: (HTMLElement | null)[]
}>()

const MAX_PIXEL_RATIO = 2

const themeStore = useThemeStore()
const localeStore = useLocaleStore()
const sky = useTemplateRef('sky')
const canvas = useTemplateRef('canvas')
const twinkles = ref<Twinkle[]>([])
const mask = ref<string>()
const visible = ref(false)
const instant = ref(false)
let unsubscribe: (() => void) | undefined

function token(name: string): Rgb | null {
  return rgbOf(toLegacyColor(readCssColor(name)))
}

function readScene(): GalaxyScene | null {
  const { clientWidth: width = 0, clientHeight: height = 0 } = sky.value ?? {}
  const accent = token('--primary')
  const foreground = token('--foreground')
  if (!width || !height || !accent || !foreground) return null
  const pixelRatio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO)
  return { width, height, pixelRatio, dark: themeStore.resolvedTheme === 'dark', accent, foreground, split: props.split }
}

/** The words move and grow with alerts and translations, so the clearing follows them. */
function measure() {
  const element = sky.value
  if (!element) return
  if (!props.split) {
    mask.value = undefined
    return
  }
  const bounds = element.getBoundingClientRect()
  const boxes = props.clear
    .filter((text) => text !== null)
    .map((text) => {
      const { left, top, width, height } = text.getBoundingClientRect()
      return { left: left - bounds.left, top: top - bounds.top, width, height }
    })
  mask.value = clearSkyMask(bounds, boxes)
}

function show({ image, twinkles: stars }: GalaxyPicture) {
  const element = canvas.value
  if (!element) return
  element.width = image.width
  element.height = image.height
  element.getContext('2d')?.drawImage(image, 0, 0)
  twinkles.value = stars
  visible.value = true
}

function twinkleStyle({ x, y, size, color, duration, offset }: Twinkle) {
  return {
    left: `${x * 100}%`,
    top: `${y * 100}%`,
    width: `${size}px`,
    height: `${size}px`,
    color,
    animationDuration: `${duration}s`,
    animationDelay: `${-offset}s`,
  }
}

function redraw() {
  const scene = readScene()
  if (!scene) return
  const ready = drawnGalaxy(scene)
  instant.value = ready !== null
  if (ready) show(ready)
  else requestGalaxy(scene)
}

const redrawSoon = useDebounceFn(redraw, 120)

onMounted(() => {
  unsubscribe = subscribeToGalaxy(show)
  measure()
  redraw()
})
onBeforeUnmount(() => unsubscribe?.())
useResizeObserver(sky, () => {
  measure()
  void redrawSoon()
})
useResizeObserver(() => props.clear, measure)
// A language read the other way swaps the sides, which moves the words without resizing them.
watch(() => localeStore.locale, measure, { flush: 'post' })

// The picture has the old colours baked in, so it goes at once and the new one fades in.
watch([() => themeStore.resolvedTheme, () => themeStore.accent, () => themeStore.appliedStyle, () => props.split], async () => {
  visible.value = false
  await nextTick()
  measure()
  redraw()
})
</script>

<template>
  <div
    ref="sky"
    class="pointer-events-none absolute overflow-clip"
    :class="split ? 'inset-0' : 'auth-galaxy-band inset-x-0 top-0 h-(--auth-sky-height)'"
    :style="{ maskImage: mask }"
    aria-hidden="true"
  >
    <div
      class="absolute inset-0 rtl:-scale-x-100"
      :class="[visible ? 'opacity-100' : 'opacity-0', { 'transition-opacity duration-1000 motion-reduce:transition-none': visible && !instant }]"
    >
      <canvas ref="canvas" class="absolute inset-0 size-full" />
      <span v-for="(twinkle, index) in twinkles" :key="index" class="auth-twinkle absolute rounded-full bg-current" :style="twinkleStyle(twinkle)" />
    </div>
  </div>
</template>

<style scoped>
/* Above the form, the galaxy dissolves before it reaches the logo. */
.auth-galaxy-band {
  mask-image: linear-gradient(#000 calc(100% - 7rem), transparent calc(100% - 0.5rem));
}

/* Only the light of single stars changes; nothing travels, so there is nothing for the eye to follow. */
.auth-twinkle {
  opacity: 0;
}

.dark .auth-twinkle {
  box-shadow: 0 0 5px 1px color-mix(in srgb, currentColor 45%, transparent);
}

@media (prefers-reduced-motion: no-preference) {
  .auth-twinkle {
    animation: auth-twinkle ease-in-out infinite alternate;
  }
}

@keyframes auth-twinkle {
  0%,
  30% {
    opacity: 0;
    transform: scale(0.35);
  }

  100% {
    opacity: 1;
    transform: none;
  }
}
</style>
