<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { IMPORT_STATUS_COLORS, type ImportReviewRow } from '../../lib/import-review'

const props = defineProps<{ row: ImportReviewRow }>()
const { t } = useI18n()

const label = computed(() => {
  if (props.row.status !== 'check') return t(`annotations.import.status.${props.row.status}`)
  return t(props.row.check?.searchable ? 'annotations.import.status.fewFound' : 'annotations.import.status.noPlaces')
})
const color = computed(() => ({ '--status': IMPORT_STATUS_COLORS[props.row.status] }))
</script>

<template>
  <span
    class="inline-flex h-[22px] items-center gap-1.5 rounded-full bg-(--status)/15 px-[9px] text-[11.5px] font-bold whitespace-nowrap text-(--status)"
    :style="color"
  >
    <span class="size-1.5 rounded-full bg-(--status)" aria-hidden="true" />
    {{ label }}
  </span>
</template>
