<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronLeft, ChevronRight, X } from '@lucide/vue'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'

export interface ReleaseCoverItem {
  key: string
  title: string
  /** Where the release comes from and who reads it, so a cover is never shown without its release. */
  caption: string
  smallSrc: string
  largeSrc: string
}

/**
 * A release's cover at full size, stepping through the covers of the releases on show. The row's
 * thumbnail stands in while the full-size one loads, and stays if that one never arrives.
 */
const props = defineProps<{ open: boolean; items: ReleaseCoverItem[]; index: number }>()
const emit = defineEmits<{ 'update:open': [open: boolean]; 'update:index': [index: number] }>()

const { t } = useI18n()

const current = computed(() => props.items[props.index] ?? null)
const largeLoaded = ref(false)
const largeFailed = ref(false)

watch(
  () => current.value?.key,
  () => {
    largeLoaded.value = false
    largeFailed.value = false
  },
)

function step(by: number) {
  const total = props.items.length
  if (total < 2) return
  emit('update:index', (props.index + by + total) % total)
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowRight') step(1)
  else if (event.key === 'ArrowLeft') step(-1)
  else return
  event.preventDefault()
}
</script>

<template>
  <DialogRoot :open="props.open" @update:open="(open: boolean) => emit('update:open', open)">
    <DialogPortal>
      <DialogOverlay
        class="fixed inset-0 z-50 bg-scrim-media data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 motion-reduce:animate-none"
      />
      <DialogContent
        data-release-cover-lightbox
        class="fixed top-1/2 left-1/2 z-50 flex max-h-[94vh] w-[min(92vw,40rem)] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-3 outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none"
        @keydown="handleKeydown"
      >
        <DialogTitle class="sr-only">{{ t('bookRequests.releases.coverLightbox.title') }}</DialogTitle>
        <DialogDescription class="sr-only">{{ t('bookRequests.releases.coverLightbox.description') }}</DialogDescription>

        <div v-if="current" class="relative grid min-h-0 place-items-center">
          <img
            v-show="!largeLoaded"
            :src="current.smallSrc"
            :alt="current.title"
            data-cover-small
            class="max-h-[calc(94vh-6rem)] w-[min(92vw,40rem)] rounded-md object-contain shadow-2xl"
          />
          <img
            v-if="!largeFailed"
            v-show="largeLoaded"
            :key="current.key"
            :src="current.largeSrc"
            :alt="current.title"
            data-cover-large
            class="max-h-[calc(94vh-6rem)] w-[min(92vw,40rem)] rounded-md object-contain shadow-2xl"
            @load="largeLoaded = true"
            @error="largeFailed = true"
          />
          <DialogClose
            class="absolute -top-3 -right-3 rounded-full border border-border bg-background p-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
            :aria-label="t('common.close')"
          >
            <X class="size-4" aria-hidden="true" />
          </DialogClose>
        </div>

        <div v-if="current" class="flex w-full items-center gap-3 rounded-lg border border-border bg-background px-3 py-2">
          <button
            v-if="items.length > 1"
            type="button"
            class="grid size-8 flex-none place-items-center rounded-full border border-border text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :aria-label="t('bookRequests.releases.coverLightbox.previous')"
            @click="step(-1)"
          >
            <ChevronLeft :size="16" aria-hidden="true" />
          </button>
          <div class="min-w-0 flex-1 text-center">
            <p class="truncate text-sm font-medium text-foreground" :title="current.title">{{ current.title }}</p>
            <p v-if="current.caption" class="truncate text-xs text-muted-foreground" :title="current.caption">{{ current.caption }}</p>
          </div>
          <span v-if="items.length > 1" class="flex-none text-xs text-muted-foreground tabular-nums">
            {{ t('bookRequests.releases.coverLightbox.position', { current: index + 1, total: items.length }) }}
          </span>
          <button
            v-if="items.length > 1"
            type="button"
            class="grid size-8 flex-none place-items-center rounded-full border border-border text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :aria-label="t('bookRequests.releases.coverLightbox.next')"
            @click="step(1)"
          >
            <ChevronRight :size="16" aria-hidden="true" />
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
