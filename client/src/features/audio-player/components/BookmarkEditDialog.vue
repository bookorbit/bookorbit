<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { Button } from '@/components/ui/button'
import type { AudioBookmark } from '../composables/useAudioBookmarks'
import { formatClock } from '../lib/timeline'

const props = defineProps<{ bookmark: AudioBookmark | null; focusNote?: boolean }>()
const emit = defineEmits<{ save: [patch: { title: string; note: string | null }]; cancel: [] }>()
const { t } = useI18n()
const title = ref('')
const note = ref('')
const noteField = ref<HTMLTextAreaElement | null>(null)

watch(
  () => props.bookmark,
  (bookmark) => {
    title.value = bookmark?.title ?? ''
    note.value = bookmark?.note ?? ''
  },
  { immediate: true },
)

function handleOpenChange(open: boolean) {
  if (!open) emit('cancel')
}
function handleCancel() {
  emit('cancel')
}
function handleSubmit() {
  const trimmed = title.value.trim()
  if (!trimmed) return
  emit('save', { title: trimmed, note: note.value.trim() || null })
}
function handleOpenAutoFocus(event: Event) {
  if (!props.focusNote) return
  event.preventDefault()
  noteField.value?.focus()
}
</script>

<template>
  <DialogRoot :open="bookmark !== null" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-[70] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none"
        @open-auto-focus="handleOpenAutoFocus"
      >
        <DialogTitle class="text-lg font-semibold text-foreground">{{ t('audioPlayer.bookmarks.editTitle') }}</DialogTitle>
        <DialogDescription class="mt-1 text-sm text-muted-foreground tabular-nums">
          {{ bookmark ? t('audioPlayer.bookmarks.at', { time: formatClock(bookmark.positionMs / 1000) }) : '' }}
        </DialogDescription>
        <form class="mt-4 flex flex-col gap-3" @submit.prevent="handleSubmit">
          <label class="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            {{ t('audioPlayer.bookmarks.name') }}
            <input
              v-model="title"
              type="text"
              maxlength="500"
              required
              class="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <label class="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            {{ t('audioPlayer.bookmarks.note') }}
            <textarea
              ref="noteField"
              v-model="note"
              rows="4"
              maxlength="4000"
              class="rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <div class="mt-2 flex justify-end gap-2">
            <Button type="button" variant="outline" @click="handleCancel">{{ t('common.cancel') }}</Button>
            <Button type="submit" :disabled="!title.trim()">{{ t('common.save') }}</Button>
          </div>
        </form>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
