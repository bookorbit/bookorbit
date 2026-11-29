<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ attemptId: number }>()
const emit = defineEmits<{ remove: [attemptId: number, trigger: HTMLButtonElement] }>()
const { t } = useI18n()

function handleRemove(event: MouseEvent) {
  if (event.currentTarget instanceof HTMLButtonElement) emit('remove', props.attemptId, event.currentTarget)
}
</script>

<template>
  <button
    type="button"
    class="inline-flex min-h-6 max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-start text-[11px] font-semibold text-foreground transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    @click="handleRemove"
  >
    <Trash2 class="size-3 shrink-0" aria-hidden="true" />
    {{ t('readingHistory.remove.action') }}
  </button>
</template>
