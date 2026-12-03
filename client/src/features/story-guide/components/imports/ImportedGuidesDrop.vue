<script setup lang="ts">
import { ref } from 'vue'
import { Download, Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { STORY_GUIDE_FILE_EXTENSION } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { droppedFiles } from '../../lib/story-guide-picked-files'

/** Takes story guides, ZIPs of them and folders with them, as many as there are. */
defineProps<{ reading: boolean }>()
const emit = defineEmits<{ choose: [files: File[]] }>()

const { t } = useI18n()
const input = ref<HTMLInputElement | null>(null)
const dragging = ref(false)

function handleOpen() {
  input.value?.click()
}

function handleInput(event: Event) {
  const target = event.currentTarget as HTMLInputElement
  const files = [...(target.files ?? [])]
  target.value = ''
  if (files.length > 0) emit('choose', files)
}

function handleDragOver() {
  dragging.value = true
}

function handleDragLeave(event: DragEvent) {
  const zone = event.currentTarget as HTMLElement
  if (!(event.relatedTarget instanceof Node) || !zone.contains(event.relatedTarget)) dragging.value = false
}

async function handleDrop(event: DragEvent) {
  dragging.value = false
  if (!event.dataTransfer || ![...event.dataTransfer.types].includes('Files')) return
  emit('choose', await droppedFiles(event.dataTransfer))
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-xl border-[1.5px] border-dashed px-4 py-3.5 transition-colors motion-reduce:transition-none"
    :class="dragging ? 'border-primary bg-primary/10' : 'border-input bg-primary/4'"
    data-testid="imported-guides-drop"
    @dragover.prevent="handleDragOver"
    @dragleave="handleDragLeave"
    @drop.prevent="handleDrop"
  >
    <Download class="size-5 shrink-0 text-primary" aria-hidden="true" />
    <div class="min-w-0 flex-1">
      <p class="text-sm font-semibold max-sm:hidden">{{ t('storyGuideImports.drop.title') }}</p>
      <p class="text-sm font-semibold sm:hidden">{{ t('storyGuideImports.drop.chooseTitle') }}</p>
      <p class="text-[12.5px] leading-[17px] text-muted-foreground">
        {{ t('storyGuideImports.drop.hint', { extension: STORY_GUIDE_FILE_EXTENSION }) }}
      </p>
    </div>
    <!-- No accept: phones do not know the ending and would offer nothing to choose. -->
    <input
      ref="input"
      type="file"
      multiple
      class="hidden"
      tabindex="-1"
      aria-hidden="true"
      data-testid="imported-guides-input"
      @change="handleInput"
    />
    <Button type="button" variant="outline" class="h-[42px] max-sm:w-full sm:h-[34px]" :disabled="reading" @click="handleOpen">
      <Loader2 v-if="reading" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t(reading ? 'storyGuideImports.drop.reading' : 'storyGuideImports.drop.action') }}
    </Button>
  </div>
</template>
