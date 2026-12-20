<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from '@lucide/vue'
import PersonalReviewText from '@/features/book/components/PersonalReviewText.vue'
import { useHistoryPersonalReview } from '../composables/useHistoryPersonalReview'

const props = defineProps<{ bookId: number }>()
const { t } = useI18n()
const headingId = useId()
const { review, retry } = useHistoryPersonalReview(() => props.bookId)
</script>

<template>
  <section v-if="review.status !== 'ready' || review.text" class="min-w-0 rounded-lg border border-border bg-card p-2.5" :aria-labelledby="headingId">
    <h3 :id="headingId" class="mb-1.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
      {{ t('book.detail.details.personalReview.title') }}
    </h3>
    <p v-if="review.status === 'loading'" class="flex items-center gap-2 text-xs text-muted-foreground" role="status">
      <Loader2 class="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      {{ t('readingHistory.personalReview.loading') }}
    </p>
    <div v-else-if="review.status === 'error'" class="flex flex-wrap items-center gap-x-2 text-xs">
      <p class="text-muted-foreground" role="alert">{{ t('readingHistory.personalReview.failed') }}</p>
      <button
        type="button"
        class="min-h-7 rounded-sm font-semibold text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11"
        @click="retry"
      >
        {{ t('readingHistory.retry') }}
      </button>
    </div>
    <PersonalReviewText v-else :text="review.text" compact />
  </section>
</template>
