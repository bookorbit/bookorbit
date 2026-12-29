<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'

const props = defineProps<{ name: string }>()
const emit = defineEmits<{ remove: [] }>()

const { t } = useI18n()

function handleRemove() {
  emit('remove')
}
</script>

<template>
  <button
    type="button"
    data-no-drag
    :aria-label="t('dashboard.arrange.remove', { name: props.name })"
    :title="t('dashboard.arrange.remove', { name: props.name })"
    class="grid size-8 shrink-0 place-items-center rounded-lg text-foreground hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    @click="handleRemove"
  >
    <X :size="16" aria-hidden="true" />
  </button>
</template>
