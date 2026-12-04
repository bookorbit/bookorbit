<script setup lang="ts">
import { StickyNote } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

defineProps<{ expanded: boolean; controls: string; hasReview: boolean }>()
const emit = defineEmits<{ toggle: [] }>()
const { t } = useI18n()

function handleToggle() {
  emit('toggle')
}
</script>

<template>
  <button
    type="button"
    class="flex min-w-0 items-center gap-1.5 rounded-sm text-start text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11"
    :class="expanded ? 'text-primary' : 'text-foreground hover:text-primary'"
    :aria-label="t('book.detail.details.personalReview.toggleAria')"
    :aria-expanded="expanded"
    :aria-controls="controls"
    @click="handleToggle"
  >
    <StickyNote class="size-3.5 shrink-0" aria-hidden="true" />
    <span>{{ t('book.detail.details.personalReview.title') }}</span>
    <span v-if="hasReview" class="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
  </button>
</template>
