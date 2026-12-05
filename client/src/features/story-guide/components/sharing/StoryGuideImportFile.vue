<script setup lang="ts">
import { ref } from 'vue'
import { FileUp, TriangleAlert } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { STORY_GUIDE_FILE_EXTENSION } from '@bookorbit/types'

defineProps<{ error: string | null }>()
const emit = defineEmits<{ choose: [file: File] }>()

const { t } = useI18n()
const input = ref<HTMLInputElement | null>(null)
const dragging = ref(false)

function handleOpen() {
  input.value?.click()
}

function handleInput(event: Event) {
  const target = event.currentTarget as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (file) emit('choose', file)
}

function handleDragOver() {
  dragging.value = true
}

function handleDragLeave() {
  dragging.value = false
}

function handleDrop(event: DragEvent) {
  dragging.value = false
  const file = event.dataTransfer?.files[0]
  if (file) emit('choose', file)
}
</script>

<template>
  <div class="flex flex-col gap-3.5 overflow-y-auto px-4 pt-0.5 pb-[18px] sm:px-[18px]">
    <!-- No accept: phones do not know the ending and would offer nothing to choose. -->
    <input ref="input" type="file" class="hidden" tabindex="-1" aria-hidden="true" data-testid="story-guide-import-input" @change="handleInput" />
    <button
      type="button"
      data-testid="story-guide-import-dropzone"
      data-autofocus
      class="flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors focus-visible:outline-2 focus-visible:outline-ring"
      :class="dragging ? 'border-primary bg-primary/5' : 'border-border bg-surface-2 hover:bg-muted/40'"
      @click="handleOpen"
      @dragover.prevent="handleDragOver"
      @dragleave="handleDragLeave"
      @drop.prevent="handleDrop"
    >
      <span class="mb-1.5 grid size-[42px] place-items-center rounded-xl bg-primary/14 text-primary"><FileUp :size="21" aria-hidden="true" /></span>
      <span class="hidden text-sm font-semibold sm:block">{{ t('book.detail.storyGuide.import.drop') }}</span>
      <span class="text-sm font-semibold sm:hidden">{{ t('book.detail.storyGuide.import.chooseFile') }}</span>
      <span class="text-[12.5px] text-muted-foreground">{{
        t('book.detail.storyGuide.import.fileType', { extension: STORY_GUIDE_FILE_EXTENSION })
      }}</span>
    </button>

    <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2">{{ error }}</p>

    <p class="flex gap-2.5 text-[12.5px] text-muted-foreground">
      <TriangleAlert class="mt-px size-4 shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
      <span class="min-w-0">{{ t('book.detail.storyGuide.import.trust') }}</span>
    </p>
  </div>
</template>
