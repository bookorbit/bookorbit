<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Moon } from '@lucide/vue'
import { dayDate } from '../lib/timeline-format'
import { useTimelineContext } from '../lib/timeline-context'

const props = defineProps<{ from: string; to: string; days: number }>()

const { t } = useI18n()
const { oneBook, filtered } = useTimelineContext()

const kind = computed(() => (oneBook.value ? 'book' : filtered.value ? 'match' : 'reading'))
const range = computed(() =>
  props.days === 1
    ? dayDate(props.from, 'short')
    : t('readingTimeline.gap.range', { from: dayDate(props.from, 'short'), to: dayDate(props.to, 'short') }),
)
</script>

<template>
  <div class="flex h-12 items-start pb-3.5">
    <div class="flex h-[34px] w-full items-center gap-3">
      <span class="flex-1 border-t border-dashed border-border" aria-hidden="true" />
      <p class="flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
        <Moon class="size-3" aria-hidden="true" />
        <i18n-t :keypath="`readingTimeline.gap.${kind}`" tag="span" scope="global">
          <template #days
            ><b class="font-semibold text-foreground">{{ t('readingTimeline.gap.days', { count: days }) }}</b></template
          >
        </i18n-t>
        <span class="ms-1.5">{{ range }}</span>
      </p>
      <span class="flex-1 border-t border-dashed border-border" aria-hidden="true" />
    </div>
  </div>
</template>
