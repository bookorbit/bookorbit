<script setup lang="ts">
import type { BookCoverDisplayMode, CoverAspectRatio } from '@bookorbit/types'
import { computed, inject, ref, watch, type ComponentPublicInstance } from 'vue'
import { COVER_ASPECT_RATIO_KEY, DEFAULT_COVER_ASPECT_RATIO, coverAspectRatioValue, fittedCoverFrameStyle } from '../lib/cover-aspect-ratio'
import { getCachedCoverRatio, rememberLoadedCover } from '../lib/cover-load-cache'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import BookCoverPlaceholder from './BookCoverPlaceholder.vue'

const props = withDefaults(
  defineProps<{
    src: string | null
    hasCover: boolean
    title: string | null
    authorLine?: string | null
    isAudio?: boolean
    seed: string
    alt?: string
    mode?: BookCoverDisplayMode
    frameAspectRatio?: CoverAspectRatio | string
    loading?: 'lazy' | 'eager'
    decoding?: 'async' | 'auto' | 'sync'
    backdropClass?: string
    imageClass?: string
    hoverBlur?: boolean
    resetKey?: string | number | null
    spine?: boolean
    isComic?: boolean
    authors?: readonly string[] | null
    subtitle?: string | null
    seriesName?: string | null
    seriesIndex?: string | number | null
    genres?: readonly string[] | null
  }>(),
  {
    authorLine: null,
    isAudio: false,
    alt: '',
    mode: undefined,
    frameAspectRatio: undefined,
    loading: 'lazy',
    decoding: 'async',
    backdropClass: 'blur-md brightness-90',
    imageClass: '',
    hoverBlur: false,
    resetKey: null,
    spine: true,
    isComic: false,
    authors: null,
    subtitle: null,
    seriesName: null,
    seriesIndex: null,
    genres: null,
  },
)

const emit = defineEmits<{
  load: [ratio: number | null]
  error: []
}>()

const { bookCoverDisplayMode, bookSpineOverlay, showSpineOnComics } = useDisplaySettings()
const injectedAspectRatio = inject(COVER_ASPECT_RATIO_KEY, ref(DEFAULT_COVER_ASPECT_RATIO))

const loaded = ref(false)
const failed = ref(false)
const imageRatio = ref<number | null>(null)
// When a pooled view is reassigned to another book (virtual scroll, resize),
// the browser already has the cover cached; restoring from this cache skips
// the skeleton flash and fade-in replay that otherwise make the grid flicker.
const instant = ref(false)

restoreFromCoverCache()

const effectiveMode = computed(() => props.mode ?? bookCoverDisplayMode.value)
const frameAspectRatio = computed(() => props.frameAspectRatio ?? injectedAspectRatio.value)
const slotRatio = computed(() => coverAspectRatioValue(String(frameAspectRatio.value)))
const canRenderImage = computed(() => props.hasCover && props.src !== null && props.src !== '' && !failed.value)
const showBlurredBackdrop = computed(() => effectiveMode.value === 'blurred-fit' && canRenderImage.value && loaded.value)
const useNaturalFrame = computed(() => effectiveMode.value === 'natural-bottom' && canRenderImage.value && loaded.value)
const spineMode = computed(() => {
  if (!props.spine) return 'off'
  if (props.isComic && !showSpineOnComics.value) return 'off'
  return bookSpineOverlay?.value ?? 'off'
})
// In blurred-fit the image is letterboxed inside the full slot, so the spine
// layer must be fitted to the image rectangle. Until the ratio is known that
// fit can't be computed, so hold the layer back rather than let it span the
// whole slot and overflow the artwork.
const spineRatioReady = computed(() => effectiveMode.value !== 'blurred-fit' || (imageRatio.value !== null && imageRatio.value > 0))
const showSpineLayer = computed(() => spineMode.value !== 'off' && canRenderImage.value && loaded.value && spineRatioReady.value)

const frameStyle = computed(() => {
  if (useNaturalFrame.value) return fittedCoverFrameStyle(imageRatio.value, slotRatio.value, 'bottom')
  return { inset: '0' }
})

const imageFitClass = computed(() => {
  if (effectiveMode.value === 'blurred-fit') return 'object-contain'
  return 'object-cover'
})

const spineStyle = computed(() => {
  if (effectiveMode.value === 'blurred-fit') return fittedCoverFrameStyle(imageRatio.value, slotRatio.value)
  return { inset: '0' }
})

// A recycled tile keeps fading: when the next cover is already cached it arrives within a frame or
// two and the fade reverses into a clean swap, which hiding at once would turn into a grey flash.
const revealTransitionClass = computed(() => (instant.value ? '' : 'transition-opacity duration-300 ease-out motion-reduce:transition-none'))

function restoreFromCoverCache() {
  const cached = getCachedCoverRatio(props.src)
  instant.value = cached !== null
  loaded.value = instant.value
  imageRatio.value = cached?.ratio ?? null
}

function resetImageState() {
  failed.value = false
  restoreFromCoverCache()
}

watch(() => [props.src, props.hasCover, props.resetKey] as const, resetImageState)

function updateImageRatio(img: HTMLImageElement | null): number | null {
  if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null
  const ratio = img.naturalWidth / img.naturalHeight
  imageRatio.value = ratio
  return ratio
}

function handleImageRef(el: Element | ComponentPublicInstance | null) {
  const img = el as HTMLImageElement | null
  if (img?.complete && img.naturalWidth > 0) {
    const ratio = updateImageRatio(img)
    loaded.value = true
    failed.value = false
    rememberLoadedCover(props.src, ratio)
    emit('load', ratio)
  }
}

function handleImageLoad(event: Event) {
  const ratio = updateImageRatio(event.target as HTMLImageElement | null)
  loaded.value = true
  failed.value = false
  rememberLoadedCover(props.src, ratio)
  emit('load', ratio)
}

function handleImageError() {
  loaded.value = false
  failed.value = true
  imageRatio.value = null
  emit('error')
}
</script>

<template>
  <template v-if="canRenderImage">
    <!-- The pulse waits, so a cover that arrives quickly never starts it. -->
    <span
      :class="[
        'absolute inset-0 z-0 bg-foreground/5',
        revealTransitionClass,
        loaded ? 'pointer-events-none opacity-0' : 'animate-pulse opacity-100 [animation-delay:700ms] motion-reduce:animate-none',
      ]"
      data-testid="cover-skeleton"
      aria-hidden="true"
    />
    <!-- Backdrop, cover and spine reveal as one layer, so the blurred backdrop never shows ahead of the cover. -->
    <span
      :class="['absolute inset-0 z-[1] rounded-[inherit]', revealTransitionClass, loaded ? 'opacity-100' : 'opacity-0']"
      data-testid="cover-artwork-layer"
    >
      <img
        v-if="showBlurredBackdrop"
        :src="src ?? ''"
        :class="['absolute inset-0 z-0 h-full w-full scale-110 object-cover', backdropClass]"
        aria-hidden="true"
        loading="lazy"
      />
      <span
        :class="['book-cover-artwork-frame z-[1]', useNaturalFrame ? 'book-cover-artwork-frame--natural' : 'book-cover-artwork-frame--full']"
        :style="frameStyle"
      >
        <img
          :ref="handleImageRef"
          :src="src ?? ''"
          :alt="alt"
          :loading="loading"
          :decoding="decoding"
          :class="['absolute inset-0 h-full w-full', imageFitClass, imageClass]"
          @load="handleImageLoad"
          @error="handleImageError"
        />
        <Transition
          enter-active-class="transition-opacity duration-150 ease-out motion-reduce:transition-none"
          leave-active-class="transition-opacity duration-150 ease-out motion-reduce:transition-none"
          enter-from-class="opacity-0"
          leave-to-class="opacity-0"
        >
          <span
            v-if="hoverBlur && loaded"
            class="pointer-events-none absolute inset-0 z-[2] [mask-image:linear-gradient(to_top,black_18%,transparent_52%)]"
            data-testid="cover-hover-blur"
            aria-hidden="true"
          >
            <img :key="src ?? ''" :src="src ?? ''" :class="['absolute inset-0 h-full w-full blur-[3px]', imageFitClass, imageClass]" alt="" />
          </span>
        </Transition>
        <span v-if="showSpineLayer" class="book-cover-spine-layer absolute inset-0 z-[3]" :data-cover-spine="spineMode" :style="spineStyle" />
      </span>
    </span>
  </template>
  <span
    v-else
    :class="[
      'absolute inset-0',
      effectiveMode === 'natural-bottom' ? 'book-cover-artwork-placeholder-natural overflow-hidden rounded-[inherit]' : '',
    ]"
  >
    <BookCoverPlaceholder
      :title="title"
      :author-line="authorLine"
      :is-audio="isAudio"
      :seed="seed"
      :authors="authors"
      :subtitle="subtitle"
      :series-name="seriesName"
      :series-index="seriesIndex"
      :genres="genres"
    />
  </span>
</template>
