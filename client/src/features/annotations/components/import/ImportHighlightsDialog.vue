<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import { useAnnotationImportReview } from '../../composables/useAnnotationImportReview'
import { useAnnotationImportRun } from '../../composables/useAnnotationImportRun'
import ImportFileStep from './ImportFileStep.vue'
import ImportReviewStep from './ImportReviewStep.vue'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const review = useAnnotationImportReview()
const importRun = useAnnotationImportRun()
const { checked, error, file, fileName, rows, step, toCheck, totals } = review

/** Fits the rows up to the window, and keeps its size while a filter shows fewer of them. */
const reviewHeight = computed(() => ({ '--rows': String(rows.value.length) }))
const checking = computed(() => file.value !== null)
const progress = computed(() => ({ width: `${toCheck.value > 0 ? Math.round((checked.value / toCheck.value) * 100) : 0}%` }))

function close() {
  emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) close()
}

/** A click beside the dialog does not throw away the answers given in it. */
function handleInteractOutside(event: Event) {
  if (step.value !== 'file') event.preventDefault()
}

function handleSubmit() {
  void importRun.run(review.requests())
  close()
}

onBeforeUnmount(review.reset)
</script>

<template>
  <DialogRoot :open="true" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed inset-x-0 bottom-0 z-[70] flex max-h-[92svh] flex-col overflow-hidden rounded-t-[18px] border border-border bg-card text-foreground shadow-xl focus-visible:outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[calc(100svh-4rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
        :class="
          step === 'review'
            ? 'h-[max(26rem,calc(var(--rows)*62px+15rem))] sm:max-w-[1180px] lg:h-[max(26rem,calc(var(--rows)*46px+12.5rem))]'
            : 'sm:max-w-[600px]'
        "
        :style="reviewHeight"
        @interact-outside="handleInteractOutside"
      >
        <header class="flex flex-none items-start gap-3 px-4 pt-3.5 pb-3 sm:px-[18px]">
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-base leading-[22px] font-bold">
              {{ t(step === 'review' ? 'annotations.import.reviewTitle' : 'annotations.import.title') }}
            </DialogTitle>
            <DialogDescription
              v-if="step === 'review'"
              as="div"
              class="mt-0.5 flex flex-wrap gap-x-[18px] gap-y-0.5 overflow-hidden text-[12.5px] text-muted-foreground"
            >
              <span class="max-w-full truncate font-semibold text-foreground" :title="fileName">{{ fileName }}</span>
              <span class="import-fact">{{ t('annotations.import.fileTotals', { highlights: totals.highlights, books: totals.books }) }}</span>
              <span v-if="file && file.skippedRows > 0" class="import-fact">{{
                t('annotations.import.skippedRows', { count: file.skippedRows })
              }}</span>
              <span v-if="totals.present > 0" class="import-fact">{{
                t('annotations.import.alreadyHere', { count: formatNumber(totals.present) })
              }}</span>
            </DialogDescription>
            <DialogDescription v-else class="mt-0.5 text-[12.5px] text-muted-foreground">{{ t('annotations.import.description') }}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" class="-me-1 shrink-0" :aria-label="t('common.close')" @click="close">
            <X class="size-[17px]" aria-hidden="true" />
          </Button>
        </header>

        <ImportFileStep v-if="step === 'file'" class="overflow-y-auto" :error="error" @choose="review.open" />

        <div v-else-if="step === 'working'" class="flex flex-col gap-4 px-4 pt-2 pb-5 sm:px-[18px]" data-testid="import-working">
          <div class="flex flex-col gap-2 rounded-[10px] border border-border bg-surface-2 px-4 py-4">
            <div class="flex items-baseline justify-between gap-3 text-[13px]">
              <span role="status" class="min-w-0 font-semibold">{{
                checking ? t('annotations.import.checking', { total: toCheck }) : t('annotations.import.reading')
              }}</span>
              <span v-if="checking" class="shrink-0 text-muted-foreground tabular-nums">{{
                t('annotations.import.checkedOf', { done: formatNumber(checked), total: formatNumber(toCheck) })
              }}</span>
            </div>
            <span class="block h-1.5 overflow-hidden rounded-full bg-surface-4" aria-hidden="true">
              <span class="block h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" :style="progress" />
            </span>
            <span class="truncate text-[12.5px] text-muted-foreground" :title="fileName">{{ fileName }}</span>
          </div>
          <Button type="button" variant="outline" class="h-[42px] self-end sm:h-[34px]" @click="review.reset">{{ t('common.cancel') }}</Button>
        </div>

        <ImportReviewStep v-else :review="review" :blocked="importRun.running.value" @cancel="close" @submit="handleSubmit" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
/* The dot sits in the gap, so the first fact of a wrapped line has its dot clipped. */
.import-fact {
  position: relative;
}

.import-fact::before {
  content: '\00b7';
  position: absolute;
  inset-inline-start: -11px;
}
</style>
