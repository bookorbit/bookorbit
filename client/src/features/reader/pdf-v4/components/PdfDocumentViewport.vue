<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowReactive, watch } from 'vue'
import { LinkLayer, type Link } from '@embedpdf/vue/link'
import { SearchLayer } from '@embedpdf/vue/search'
import { SelectionClipboard, SelectionHandles, SelectionLayer } from '@embedpdf/vue/selection'
import { Scrollbar, Stage } from '@embedpdf/vue/stage'
import type { AnnotationItem } from '@bookorbit/types'
import PdfPageSurface from './PdfPageSurface.vue'
import { capturePdfPages } from '../lib/pdf-page-snapshot'
import PdfExternalLink from './PdfExternalLink.vue'
import PdfHighlightLayer from './PdfHighlightLayer.vue'
import { safeExternalPdfUrl } from '../pdf-viewer-utils'

const props = defineProps<{ annotations: AnnotationItem[]; paged: boolean }>()

const emit = defineEmits<{ externalLink: [url: URL]; presented: []; retry: [] }>()

defineSlots<{ overlay?(): unknown }>()

const container = ref<HTMLElement | null>(null)
const snapshot = ref<HTMLCanvasElement | null>(null)
const holding = ref(false)
const surfaces = shallowReactive(new Map<number, boolean>())
const presented = computed(() => surfaces.size > 0 && [...surfaces.values()].every(Boolean))
let closing = false

onBeforeUnmount(() => {
  closing = true
})

function handlePicture(index: number, settled: boolean) {
  surfaces.set(index, settled)
}

function handleLeaving(index: number) {
  // Keep one complete spread through rapid turns. The Stage removes the old surfaces
  // before their replacements mount, and releases the image URLs during teardown.
  if (!closing && props.paged && !holding.value && surfaces.get(index) && container.value && snapshot.value) {
    holding.value = capturePdfPages(container.value, snapshot.value)
  }
  surfaces.delete(index)
}

watch(presented, () => emit('presented'), { once: true, flush: 'post' })

function releaseSnapshot() {
  holding.value = false
  if (snapshot.value) snapshot.value.width = 0
}

watch(
  [presented, holding, () => props.paged],
  ([ready, held, paged], _, onCleanup) => {
    if (!held) return
    if (!paged) return releaseSnapshot()
    if (!ready) return
    // Give the newly visible page a paint before withdrawing the previous picture.
    // A further turn cancels the release and keeps the same snapshot.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(releaseSnapshot)
    })
    onCleanup(() => cancelAnimationFrame(frame))
  },
  { flush: 'post' },
)

function handleRetry() {
  emit('retry')
}

function externalUrl(link: Link): URL | null {
  return link.target.kind === 'uri' ? safeExternalPdfUrl(link.target.uri) : null
}

function handleExternalLink(url: URL) {
  emit('externalLink', url)
}
</script>

<template>
  <SelectionClipboard />
  <div ref="container" class="relative size-full overflow-hidden bg-muted/40">
    <Stage
      class="size-full [--epdf-page-background:transparent] [--epdf-accent:var(--primary)] [--epdf-scrollbar-thumb:var(--muted-foreground)] [--epdf-search-blend-mode:normal] [--epdf-search-highlight-active:color-mix(in_oklch,var(--primary)_55%,transparent)] [--epdf-search-highlight:color-mix(in_oklch,var(--primary)_30%,transparent)] [--epdf-text-selection:color-mix(in_oklch,var(--primary)_35%,transparent)]"
      data-testid="pdf-stage"
    >
      <template #page>
        <PdfPageSurface @picture="handlePicture" @leaving="handleLeaving" @retry="handleRetry">
          <PdfHighlightLayer :annotations="annotations" />
          <SearchLayer />
          <SelectionLayer />
          <LinkLayer>
            <template #link="{ link, native }">
              <PdfExternalLink v-if="externalUrl(link)" :link="link" :url="externalUrl(link)!" @open="handleExternalLink" />
              <component :is="native" v-else />
            </template>
          </LinkLayer>
        </PdfPageSurface>
      </template>
      <template #overlay>
        <Scrollbar axis="y" class="my-1.5 rounded-full" />
        <Scrollbar axis="x" class="mx-1.5 rounded-full" />
        <SelectionHandles />
        <slot name="overlay" />
      </template>
    </Stage>
    <canvas ref="snapshot" v-show="holding" width="0" class="pointer-events-none absolute inset-0 z-10 size-full" aria-hidden="true" />
  </div>
</template>
