<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { ReadingTimelineOrder } from '@bookorbit/types'
import SessionDialogFrame from '@/features/book/components/session/SessionDialogFrame.vue'
import { EXPORT_MIME, saveBlob } from '@/features/reading-history/lib/history-export'
import { formatNumber } from '@/i18n/formatters'
import type { TimelineFilterParams } from '../api/reading-timeline.api'
import { useTimelineContext } from '../lib/timeline-context'
import { collectTimelineRows, TIMELINE_EXPORT_MAX, toCsv, toJson, type TimelineExportFormat } from '../lib/timeline-export'

const props = defineProps<{ filters: TimelineFilterParams; order: ReadingTimelineOrder; days: number }>()
const open = defineModel<boolean>('open', { required: true })

const { t } = useI18n()
const { timezone, today, filtered } = useTimelineContext()

const FORMATS: TimelineExportFormat[] = ['csv', 'json']
const format = ref<TimelineExportFormat>('csv')
const done = ref<number | null>(null)
const failed = ref(false)
let controller: AbortController | null = null

const facts = computed(() =>
  t(filtered.value ? 'readingTimeline.export.factsFiltered' : 'readingTimeline.export.facts', {
    count: props.days,
    max: formatNumber(TIMELINE_EXPORT_MAX),
  }),
)
const submitLabel = computed(() =>
  done.value === null
    ? t('readingTimeline.export.submit')
    : t('readingTimeline.export.preparing', { done: formatNumber(done.value), total: formatNumber(props.days) }),
)

watch(open, (isOpen) => {
  if (isOpen) failed.value = false
  else controller?.abort()
})
onScopeDispose(() => controller?.abort())

function handleFormat(value: TimelineExportFormat) {
  format.value = value
}

function handleProgress(count: number) {
  done.value = count
}

async function handleSubmit() {
  if (done.value !== null) return
  const { signal } = (controller = new AbortController())
  done.value = 0
  failed.value = false
  try {
    const { rows, complete } = await collectTimelineRows(props.filters, {
      order: props.order,
      timeZone: timezone.value,
      onDays: handleProgress,
      signal,
    })
    if (signal.aborted) return
    const text = format.value === 'csv' ? toCsv(rows) : toJson(rows)
    saveBlob(new Blob([text], { type: `${EXPORT_MIME[format.value]};charset=utf-8` }), `reading-timeline-${today.value}.${format.value}`)
    if (complete) toast.success(t('readingTimeline.export.saved', { count: rows.length }))
    else toast.warning(t('readingTimeline.export.cut', { max: formatNumber(TIMELINE_EXPORT_MAX) }))
    open.value = false
  } catch {
    failed.value = !signal.aborted
  } finally {
    done.value = null
  }
}
</script>

<template>
  <SessionDialogFrame
    v-model:open="open"
    :title="t('readingTimeline.export.title')"
    :submit-label="submitLabel"
    :submit-disabled="days === 0"
    :busy="done !== null"
    stoppable
    :error="failed ? t('readingTimeline.export.failed') : null"
    @submit="handleSubmit"
  >
    <p class="text-[13px] leading-[19px] text-muted-foreground">{{ facts }}</p>
    <div class="flex items-center justify-between gap-3 text-xs font-semibold" role="group" :aria-label="t('readingTimeline.export.format')">
      <span aria-hidden="true">{{ t('readingTimeline.export.format') }}</span>
      <span class="inline-flex h-10 items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5 md:h-[30px]">
        <button
          v-for="value in FORMATS"
          :key="value"
          type="button"
          class="h-full rounded-[5px] px-3 text-[11.5px] font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :class="format === value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
          :aria-pressed="format === value"
          @click="handleFormat(value)"
        >
          {{ value.toUpperCase() }}
        </button>
      </span>
    </div>
  </SessionDialogFrame>
</template>
