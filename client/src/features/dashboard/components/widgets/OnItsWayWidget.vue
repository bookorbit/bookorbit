<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { Download, Hourglass, Search } from '@lucide/vue'
import type { BookRequestStatus, IncomingBook, OnItsWayWidgetData } from '@bookorbit/types'

import RequestCover from '@/features/book-requests/components/RequestCover.vue'
import { useBookRequestProgress } from '@/features/book-requests/composables/useBookRequestProgress'
import { formatPercent } from '@/i18n/formatters'
import { readLocation } from '../../lib/book-links'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'
import WidgetRow from '../WidgetRow.vue'

type Stage = 'ready' | 'downloading' | 'looking' | 'filing' | 'waiting' | 'review'

const STAGES: Partial<Record<BookRequestStatus, Stage>> = {
  available: 'ready',
  grabbed: 'downloading',
  downloading: 'downloading',
  importing: 'filing',
  pending: 'waiting',
  needs_review: 'review',
}
const STAGE_ICONS = { looking: Search, downloading: Download, filing: Download, waiting: Hourglass, review: Hourglass, ready: Download }

/** Loaded by the page, which leaves the card out while nothing is coming. */
const props = defineProps<{ data: OnItsWayWidgetData }>()

const { t } = useI18n()
const { progressByRequest } = useBookRequestProgress()

const rows = computed(() =>
  props.data.books.map((request) => {
    const stage: Stage = request.book ? 'ready' : (STAGES[request.status] ?? 'looking')
    const progress = stage === 'downloading' ? (progressByRequest.value[request.requestId]?.progressPercent ?? request.downloadProgress) : null
    return {
      request,
      stage,
      icon: STAGE_ICONS[stage],
      progress: stage === 'ready' || stage === 'filing' ? 100 : (progress ?? 0),
      percent: progress === null ? null : formatPercent(Math.round(progress) / 100),
    }
  }),
)

function locationOf({ book, requestId }: IncomingBook): RouteLocationRaw {
  return book ? readLocation(book) : { name: 'book-request-detail', params: { id: requestId } }
}
</script>

<template>
  <WidgetCard type="on-its-way" :title="t('dashboard.widgets.onItsWay.title')">
    <template #side>
      <RouterLink :to="{ name: 'book-requests' }" class="rounded-sm hover:text-foreground focus-visible:text-foreground focus-visible:outline-none">{{
        t('dashboard.widgets.onItsWay.count', { count: data.total }, data.total)
      }}</RouterLink>
    </template>

    <ul class="grid flex-1 grid-rows-[repeat(3,46px)] content-between">
      <WidgetRow
        v-for="{ request, stage, icon, progress, percent } in rows"
        :key="request.requestId"
        :to="locationOf(request)"
        :title="request.title"
        :note="t(`dashboard.widgets.onItsWay.status.${stage}`)"
        :progress="progress"
        :main="stage === 'ready'"
      >
        <template #cover>
          <WidgetCover v-if="request.book" :book="request.book" mini class="h-11.5 w-7.75 rounded-[3px]" />
          <RequestCover v-else :src="request.coverUrl" :media-kind="request.mediaKind" class="h-11.5 w-7.75 shrink-0" :icon-size="14" />
        </template>
        <template #result>
          <template v-if="stage === 'ready'">{{ t('dashboard.widgets.onItsWay.read') }}</template>
          <template v-else-if="percent">{{ percent }}</template>
          <component :is="icon" v-else :size="15" aria-hidden="true" />
        </template>
      </WidgetRow>
    </ul>
  </WidgetCard>
</template>
