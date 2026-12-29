<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { formatNumber } from '@/i18n/formatters'
import type { AnnotationImportReview } from '../../composables/useAnnotationImportReview'
import { IMPORT_FILTERS, IMPORT_STATUS_COLORS, type ImportFilter } from '../../lib/import-review'
import ImportReviewTable from './ImportReviewTable.vue'

const props = defineProps<{ review: AnnotationImportReview; blocked: boolean }>()
const emit = defineEmits<{ cancel: []; submit: [] }>()
const { t } = useI18n()

const { activeFilter, busy, counts, filter, restore, rows, summary, totals } = props.review

const tabs = computed(() =>
  IMPORT_FILTERS.flatMap((key) => {
    if (key === 'all') return { key, color: null, count: rows.value.length }
    return counts.value[key] > 0 ? { key, color: IMPORT_STATUS_COLORS[key], count: counts.value[key] } : []
  }),
)
const submitLabel = computed(() =>
  summary.value.highlights > 0 ? t('annotations.import.submit', { count: summary.value.highlights }) : t('annotations.import.nothing'),
)

function handleFilter(key: ImportFilter) {
  filter.value = key
}

function handleCancel() {
  emit('cancel')
}

function handleSubmit() {
  emit('submit')
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-none flex-wrap items-center gap-3 px-4 pb-3 sm:px-[18px]">
      <div
        role="group"
        :aria-label="t('annotations.import.show')"
        class="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-[9px] border border-border bg-surface-2 p-0.5"
      >
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          :aria-pressed="activeFilter === tab.key"
          class="inline-flex h-[34px] flex-none items-center gap-[7px] rounded-[7px] px-[9px] text-[12.5px] font-semibold whitespace-nowrap text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:h-7 sm:px-[11px]"
          :class="activeFilter === tab.key ? 'bg-surface-4' : 'hover:bg-surface-3'"
          @click="handleFilter(tab.key)"
        >
          <span v-if="tab.color" class="size-2 rounded-full" :style="{ backgroundColor: tab.color }" aria-hidden="true" />
          <template v-if="tab.key === 'need'">
            <span class="hidden sm:inline">{{ t('annotations.import.filters.need') }}</span>
            <span class="sm:hidden">{{ t('annotations.import.filters.needShort') }}</span>
          </template>
          <template v-else>{{ t(`annotations.import.filters.${tab.key}`) }}</template>
          <span class="text-muted-foreground tabular-nums">{{ formatNumber(tab.count) }}</span>
        </button>
      </div>
      <label v-if="totals.deleted > 0" class="inline-flex cursor-pointer items-center gap-[9px] text-[13px] font-medium text-foreground sm:ms-auto">
        <ToggleSwitch v-model="restore" />
        {{ t('annotations.import.restore', { count: totals.deleted }) }}
      </label>
    </div>

    <ImportReviewTable :review="review" />

    <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 pt-3 pb-4 sm:px-[18px] sm:pb-3">
      <p role="status" class="min-w-0 flex-[1_1_240px] text-[12.5px] text-muted-foreground">
        <span v-if="summary.highlights > 0" class="text-foreground">{{
          t('annotations.import.summary', { highlights: summary.highlights, books: summary.books })
        }}</span>
        {{ summary.withoutPlace > 0 ? t('annotations.import.withoutPlace', { count: summary.withoutPlace }) : '' }}
        <span v-if="summary.withoutMatch > 0" class="font-semibold text-[var(--pill-source-red)]">{{
          t('annotations.import.leftOut', { count: summary.withoutMatch })
        }}</span>
      </p>
      <div class="flex w-full gap-2 sm:w-auto">
        <Button type="button" variant="outline" class="h-[42px] sm:h-[34px]" @click="handleCancel">{{ t('common.cancel') }}</Button>
        <Button
          type="button"
          class="h-[42px] flex-1 sm:h-[34px] sm:flex-none"
          :disabled="busy || blocked || summary.highlights === 0"
          data-testid="import-submit"
          @click="handleSubmit"
          >{{ submitLabel }}</Button
        >
      </div>
    </footer>
  </div>
</template>
