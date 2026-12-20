<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { BookOpen, ChevronDown, ChevronRight, Headphones, Pause } from '@lucide/vue'
import type { NightstandBook, NightstandResponse } from '@bookorbit/types'
import { creditText } from '@/features/series/lib/series-place-label'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsCover from '../../shared/components/StatisticsCover.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { SECOND_HUE, hueColor } from '../../shared/composables/useStatisticsColors'
import { useMyReadingQuery } from '../composables/useMyReadingQuery'
import { diffDays, formatSpan, localDay } from '../../shared/lib/format'

const SHOWN = 5

const { t } = useI18n()
const { data, loading, error } = useMyReadingQuery<NightstandResponse>('nightstand', { usesPeriod: false })
const expanded = ref(false)

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const today = localDay(new Date().toISOString(), zone)
const listeningColor = hueColor(SECOND_HUE)

const books = computed(() => data.value?.books ?? [])
const shown = computed(() => (expanded.value ? books.value : books.value.slice(0, SHOWN)))
const stalledCount = computed(() => books.value.filter((b) => b.stalled).length)
const nearest = computed(() => {
  const withTime = books.value.slice(0, SHOWN).filter((b) => b.timeLeftSeconds !== null)
  if (!withTime.length) return books.value[0] ?? null
  return withTime.reduce((a, b) => (b.timeLeftSeconds! < a.timeLeftSeconds! ? b : a))
})

function since(book: NightstandBook): number {
  return Math.max(0, diffDays(localDay(book.lastReadAt, zone), today))
}

function creditOf(book: NightstandBook): string {
  return creditText(t, book) || t('statistics.myReading.unknownAuthor')
}

function toggleExpanded() {
  expanded.value = !expanded.value
}
</script>

<template>
  <StatisticsCard
    :title="t('statistics.myReading.nightstand.title')"
    :icon="BookOpen"
    :hue="135"
    :loading="loading && !data"
    :error="error && !data"
    :skeleton-height="350"
  >
    <StatisticsEmpty
      v-if="!books.length"
      :icon="BookOpen"
      :title="t('statistics.myReading.nightstand.empty.title')"
      :text="t('statistics.myReading.nightstand.empty.text')"
    />
    <template v-else>
      <ul class="m-0 grid list-none p-0">
        <li v-for="book in shown" :key="book.bookId" class="border-t first:border-t-0">
          <RouterLink
            :to="{ name: 'book-detail', params: { bookId: book.bookId } }"
            class="group focus-visible:outline-ring grid h-[70px] grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-3 rounded-sm focus-visible:outline-2"
          >
            <StatisticsCover
              :book-id="book.bookId"
              :title="book.title"
              :has-cover="book.hasCover"
              :cover-version="book.coverVersion"
              class="bg-muted h-[54px] w-9 rounded-[4px] text-[15px] shadow-[0_0_0_1px_color-mix(in_oklab,var(--foreground)_8%,transparent)]"
            />
            <div class="min-w-0">
              <div class="text-foreground group-hover:text-primary truncate text-[13px] leading-[17px] font-medium">
                {{ book.title || t('statistics.myReading.untitled') }}
              </div>
              <div class="text-muted-foreground mt-0.5 flex items-center gap-1.5 overflow-hidden text-xs leading-4 whitespace-nowrap">
                <Headphones
                  v-if="book.medium === 'listening'"
                  class="size-[13px] flex-none"
                  :aria-label="t('statistics.myReading.medium.listening')"
                />
                <span class="truncate">{{ creditOf(book) }}</span>
                <span
                  v-if="book.stalled"
                  class="text-foreground inline-flex items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--warning)_22%,transparent)] px-1.5 text-[11px] font-medium"
                >
                  <Pause class="size-[13px] flex-none" aria-hidden="true" />{{ t('statistics.myReading.nightstand.stalled') }}
                </span>
              </div>
              <div class="bg-muted mt-[7px] h-1.5 overflow-hidden rounded-[3px]">
                <i
                  class="block h-full rounded-[3px]"
                  :style="{ width: `${Math.max(2, book.percentage)}%`, background: book.medium === 'listening' ? listeningColor : 'var(--primary)' }"
                />
              </div>
            </div>
            <div class="text-end">
              <div class="text-foreground text-[15px] leading-5 font-semibold tabular-nums">{{ Math.round(book.percentage) }}%</div>
              <div v-if="book.timeLeftSeconds" class="text-muted-foreground text-xs whitespace-nowrap">
                {{ t('statistics.myReading.nightstand.timeLeft', { time: formatSpan(book.timeLeftSeconds) }) }}
              </div>
              <div class="text-muted-foreground text-xs whitespace-nowrap">
                {{ t('statistics.myReading.nightstand.ago', { count: since(book) }) }}
              </div>
            </div>
          </RouterLink>
        </li>
      </ul>
      <div class="text-muted-foreground mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs">
        <span>{{ t('statistics.myReading.nightstand.paceNote') }}</span>
        <button
          v-if="books.length > SHOWN"
          type="button"
          class="text-foreground hover:text-primary focus-visible:outline-ring inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
          :aria-expanded="expanded"
          @click="toggleExpanded"
        >
          {{
            expanded
              ? t('statistics.myReading.nightstand.showFewer')
              : t('statistics.myReading.nightstand.showAll', { count: data?.total ?? books.length })
          }}
          <component :is="expanded ? ChevronDown : ChevronRight" class="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </template>

    <template #insight>
      <template v-if="!books.length">{{ t('statistics.myReading.nightstand.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="stalledCount ? 'statistics.myReading.nightstand.insight.withStalled' : 'statistics.myReading.nightstand.insight.summary'"
        tag="span"
        scope="global"
      >
        <template #count
          ><b>{{ t('statistics.myReading.nightstand.inProgress', { count: data?.total ?? books.length }) }}</b></template
        >
        <template #stalled>{{ t('statistics.myReading.nightstand.stalledCount', { count: stalledCount }) }}</template>
        <template #title>{{ nearest?.title || t('statistics.myReading.untitled') }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
