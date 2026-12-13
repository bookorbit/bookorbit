<script setup lang="ts">
import { computed, ref } from 'vue'
import BookCoverArtwork from '@/features/book/components/BookCoverArtwork.vue'
import { bookCoverStyle } from '@/features/book/lib/book-cover'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { useCoverStack } from '../composables/useCoverStack'
import {
  PORTRAIT_STACK_FRAME_ASPECT_RATIO,
  centeredBottomScaleTransform,
  centeredScaleShiftPercent,
  resolveCoverStackAspectRatio,
  resolveCoverStackDisplayMode,
  resolveCoverStackFrameAspectRatio,
  resolveSquareCoverScale,
  shouldPersistCoverRatio,
} from '../lib/cover-scale'

/** The fanned covers at the top of a series or magazine page, the first one in front. */
const props = defineProps<{
  name: string
  covers: readonly { bookId: number; version: string | null }[]
}>()

const SQUARE_COVER_SCALE = 1.25

const { coverUrl } = useCoverVersions()

const failedCovers = ref(new Set<number>())
const coverRatios = ref(new Map<number, number>())

const versionByBookId = computed(() => new Map(props.covers.map((cover) => [cover.bookId, cover.version])))
const activeCoverIds = computed(() => props.covers.map((cover) => cover.bookId).filter((id) => !failedCovers.value.has(id)))
const { visibleCovers, baseStyles } = useCoverStack(activeCoverIds)
const fallbackStyle = computed(() => bookCoverStyle(props.name || 'Series'))
const initial = computed(() => props.name.trim().charAt(0).toUpperCase() || '?')

function handleCoverError(bookId: number) {
  failedCovers.value = new Set([...failedCovers.value, bookId])
  if (coverRatios.value.has(bookId)) {
    const nextRatios = new Map(coverRatios.value)
    nextRatios.delete(bookId)
    coverRatios.value = nextRatios
  }
}

function handleCoverLoad(bookId: number, ratio: number | null) {
  const prev = coverRatios.value.get(bookId)
  if (!shouldPersistCoverRatio(prev, ratio)) return
  coverRatios.value = new Map(coverRatios.value).set(bookId, ratio)
}

function coverSrc(bookId: number): string {
  return coverUrl(bookId, 'thumbnail', versionByBookId.value.get(bookId))
}

function ratioAt(index: number): number | null {
  const bookId = visibleCovers.value[index]
  return bookId == null ? null : (coverRatios.value.get(bookId) ?? null)
}

const frameAspectRatios = computed(() => visibleCovers.value.map((_, index) => resolveCoverStackFrameAspectRatio(ratioAt(index))))
const displayModes = computed(() => visibleCovers.value.map((_, index) => resolveCoverStackDisplayMode(ratioAt(index))))

const scaledStyles = computed(() =>
  baseStyles.value.map((base, index) => {
    const ratio = ratioAt(index)
    const squareScale = resolveSquareCoverScale(ratio, SQUARE_COVER_SCALE)
    const squareTransform = centeredBottomScaleTransform(squareScale)
    const centerShiftPercent = centeredScaleShiftPercent(squareScale)
    const baseForRatio = {
      ...base,
      aspectRatio: resolveCoverStackAspectRatio(ratio),
      '--lead-cover-hover-translate-y': `calc(-12px - ${centerShiftPercent}%)`,
      '--lead-cover-hover-scale': String(1.03 * squareScale),
    }
    return squareTransform ? { ...baseForRatio, ...squareTransform } : baseForRatio
  }),
)
</script>

<template>
  <div
    class="series-cover-stack-container relative isolate rounded-lg border border-border/60 bg-linear-to-b from-white/[0.035] via-background/5 to-black/[0.07]"
    style="aspect-ratio: 11 / 8; transform-style: preserve-3d; perspective: 1000px"
  >
    <!-- Contained background decorative effects -->
    <div class="absolute inset-0 overflow-hidden rounded-lg pointer-events-none z-0">
      <div class="absolute -right-8 -top-12 h-36 w-36 rounded-full bg-primary/10 blur-3xl" />
      <div class="absolute -bottom-12 -left-10 h-32 w-32 rounded-full bg-primary/8 blur-3xl" />
      <div class="absolute inset-x-[21%] bottom-[5%] h-4 rounded-full bg-black/10 blur-2xl opacity-38" />
    </div>

    <div
      v-for="(bookId, i) in visibleCovers"
      :key="bookId"
      class="series-cover-stack-item absolute overflow-hidden rounded-lg"
      :style="{
        ...(scaledStyles[i] ?? {}),
        '--offset': i - (visibleCovers.length - 1) / 2,
        '--abs-offset': Math.abs(i - (visibleCovers.length - 1) / 2),
      }"
    >
      <BookCoverArtwork
        :src="coverSrc(bookId)"
        :has-cover="true"
        :title="name"
        :seed="`${name}-${bookId}`"
        alt=""
        :mode="displayModes[i]"
        :frame-aspect-ratio="frameAspectRatios[i] ?? PORTRAIT_STACK_FRAME_ASPECT_RATIO"
        loading="lazy"
        decoding="async"
        :spine="true"
        @load="handleCoverLoad(bookId, $event)"
        @error="handleCoverError(bookId)"
      />
    </div>

    <div
      v-if="visibleCovers.length === 0"
      class="absolute inset-x-[28.5%] bottom-[5.5%] top-[5.5%] flex select-none items-center justify-center rounded-[14px] text-4xl font-bold shadow-[0_12px_28px_-18px_rgba(15,23,42,0.7)]"
      :style="{ background: fallbackStyle.background, color: fallbackStyle.color }"
    >
      {{ initial }}
    </div>
  </div>
</template>

<style scoped>
.series-cover-stack-container {
  transition: padding 0.4s cubic-bezier(0.16, 1, 0.3, 1);
}

.series-cover-stack-item {
  transition:
    transform 0.4s cubic-bezier(0.16, 1, 0.3, 1),
    box-shadow 0.4s ease;
  transform: perspective(1000px) rotateY(calc(var(--offset) * -8deg)) translateZ(calc(var(--abs-offset) * -18px))
    scale(calc(1 - var(--abs-offset) * 0.035));
  transform-style: preserve-3d;
  will-change: transform, box-shadow;
}

.series-cover-stack-container:hover .series-cover-stack-item {
  transform: perspective(1000px) rotateY(calc(var(--offset) * -3deg)) translateX(calc(var(--offset) * 14px))
    translateZ(calc(var(--abs-offset) * -10px)) scale(calc(1 - var(--abs-offset) * 0.015));
}

.series-cover-stack-item:hover {
  transform: perspective(1000px) rotateY(0deg) translateY(var(--lead-cover-hover-translate-y, -12px)) translateZ(40px)
    scale(var(--lead-cover-hover-scale, 1.03)) !important;
  z-index: 50 !important;
  box-shadow:
    0 20px 25px -5px rgba(0, 0, 0, 0.4),
    0 10px 10px -5px rgba(0, 0, 0, 0.3) !important;
}
</style>
