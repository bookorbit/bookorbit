<script setup lang="ts">
import { AudioLines } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

const emit = defineEmits<{ return: [] }>()
const { t } = useI18n()

function handleReturn() {
  emit('return')
}
</script>

<template>
  <button
    type="button"
    class="fixed inset-x-0 bottom-[calc(var(--now-playing-clearance,0px)+0.25rem)] z-50 mx-auto inline-flex h-9 w-fit items-center gap-2 rounded-full border border-border bg-card px-4 text-[13px] font-semibold text-foreground shadow-xl transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    @click="handleReturn"
  >
    <AudioLines class="size-4 text-primary" aria-hidden="true" />
    {{ t('reader.followAlong.backToVoice') }}
  </button>
</template>
