<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RenderLayer, usePictureState } from '@embedpdf/vue/render'
import { usePage } from '@embedpdf/vue/runtime'
import { LoaderCircle } from '@lucide/vue'

const emit = defineEmits<{ picture: [index: number, settled: boolean]; leaving: [index: number]; retry: [] }>()
const { t } = useI18n()
const page = usePage()
const picture = usePictureState()
const ready = computed(() => picture.value.status === 'ready')
const failed = computed(() => picture.value.status === 'error' || picture.value.status === 'forbidden')

// Only the full-page picture guarantees coverage. Individual tiles can arrive before it.
watch(
  () => ready.value || failed.value,
  (settled) => {
    emit('picture', page.value.pageIndex, settled)
  },
  { immediate: true },
)
onBeforeUnmount(() => emit('leaving', page.value.pageIndex))

function handleRetry() {
  emit('retry')
}
</script>

<template>
  <div class="absolute inset-0" :class="{ 'opacity-0': !ready }" :inert="!ready || undefined">
    <div class="pointer-events-none absolute inset-0" :data-pdf-raster="ready ? page.transform.rotation : undefined">
      <RenderLayer />
    </div>
    <slot />
  </div>
  <div v-if="failed" role="alert" class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background p-3 text-center text-sm">
    {{ t('reader.pageImages.pageFailed') }}
    <button class="rounded-md border border-border px-3 py-2" @click="handleRetry">{{ t('reader.retry') }}</button>
  </div>
  <div v-else-if="picture.slow" role="status" class="absolute inset-0 grid place-content-center">
    <LoaderCircle class="text-primary motion-safe:animate-spin" aria-hidden="true" />
    <span class="sr-only">{{ t('reader.pdf.loading') }}</span>
  </div>
</template>
