<script setup lang="ts">
import { useI18n } from 'vue-i18n'

import { SHELF_ROW_OPTIONS } from '../../lib/shelf-rows'

defineProps<{ rows: number }>()
const emit = defineEmits<{ change: [rows: number] }>()

const { t } = useI18n()

function choose(rows: number) {
  emit('change', rows)
}
</script>

<template>
  <div
    role="group"
    :aria-label="t('dashboard.settings.shelfRows.label')"
    data-testid="shelf-rows"
    class="flex shrink-0 rounded-[9px] bg-muted-foreground/15 p-0.5"
  >
    <button
      v-for="option in SHELF_ROW_OPTIONS"
      :key="option"
      type="button"
      :aria-pressed="rows === option"
      :aria-label="t('dashboard.settings.shelfRows.option', { count: option })"
      :title="t('dashboard.settings.shelfRows.option', { count: option })"
      class="h-7 min-w-8 rounded-[7px] text-[12.5px] font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      :class="rows === option ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted'"
      @click="choose(option)"
    >
      {{ option }}
    </button>
  </div>
</template>
