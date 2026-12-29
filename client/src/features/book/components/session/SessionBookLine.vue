<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import StatisticsCover from '@/features/statistics/shared/components/StatisticsCover.vue'
import { formatList } from '@/i18n/formatters'
import type { SessionBook } from '../../lib/session-book'

defineProps<{ book: SessionBook }>()

const { t } = useI18n()
</script>

<template>
  <span class="flex min-w-0 items-center gap-2.5 text-start">
    <StatisticsCover
      :key="book.id"
      :book-id="book.id"
      :title="book.title"
      :has-cover="book.hasCover"
      :cover-version="book.coverVersion"
      class="h-[45px] w-[30px] shrink-0 rounded-[3px] text-xs ring-1 ring-foreground/10"
    />
    <span class="grid min-w-0 gap-0.5">
      <b class="line-clamp-2 text-[13.5px] leading-[17px] font-semibold text-foreground" dir="auto">{{ book.title || t('book.untitled') }}</b>
      <span v-if="book.authors.length" class="truncate text-[11.5px] leading-4 text-muted-foreground">{{ formatList(book.authors) }}</span>
    </span>
  </span>
</template>
