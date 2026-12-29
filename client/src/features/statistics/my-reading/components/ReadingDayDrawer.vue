<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { breakpointsTailwind, useBreakpoints } from '@vueuse/core'
import { ArrowRight, BookOpen, Headphones, Info, X } from '@lucide/vue'
import type { ReadingDayResponse } from '@bookorbit/types'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import StatisticsCover from '../../shared/components/StatisticsCover.vue'
import { useStatisticsColors } from '../../shared/composables/useStatisticsColors'
import { fetchMyReading, myReadingUrl } from '../composables/useMyReadingQuery'
import { useReadingDayDrawer } from '../composables/useReadingDayDrawer'
import { useStatisticsConfig } from '../../composables/useStatisticsConfig'
import { DEVICE_SHORT_LABEL_KEYS } from '../lib/devices'
import { formatClock, formatLongDay, formatSpan } from '../../shared/lib/format'
import { groupDaySessions, type Sitting } from '../lib/sittings'

const { t } = useI18n()
const { selectedDay, close } = useReadingDayDrawer()
const { filters } = useStatisticsConfig()
const colors = useStatisticsColors()
const isPhone = useBreakpoints(breakpointsTailwind).smaller('md')

const data = shallowRef<ReadingDayResponse | null>(null)
const loading = ref(false)
const error = ref(false)

const open = computed(() => selectedDay.value !== null)

watch(selectedDay, async (day) => {
  data.value = null
  error.value = false
  if (!day) return
  loading.value = true
  try {
    const result = await fetchMyReading<ReadingDayResponse>(myReadingUrl(`reading-day/${day}`, { libraryIds: filters.value.libraryIds }))
    if (selectedDay.value === day) data.value = result
  } catch {
    if (selectedDay.value === day) error.value = true
  } finally {
    if (selectedDay.value === day) loading.value = false
  }
})

const total = computed(() => (data.value ? data.value.readingSeconds + data.value.listeningSeconds : 0))
const books = computed(() => (data.value ? groupDaySessions(data.value.sessions) : []))

const summary = computed(() => {
  const d = data.value
  if (!d || !total.value) return t('statistics.myReading.drawer.nothing')
  const parts = [formatSpan(total.value), t('statistics.myReading.sessionCount', { count: d.sessionsCount })]
  if (books.value.length) parts.push(t('statistics.myReading.drawer.bookCount', { count: books.value.length }))
  return parts.join(' · ')
})

function bookSummary(book: (typeof books.value)[number]): string {
  const parts = [formatSpan(book.seconds)]
  if (book.progress >= 0.5) parts.push(t('statistics.myReading.drawer.gain', { value: Math.round(book.progress) }))
  const sessions = t('statistics.myReading.sessionCount', { count: book.sessions })
  parts.push(
    book.sittings.length < book.sessions
      ? t('statistics.myReading.drawer.inSittings', {
          sessions,
          sittings: t('statistics.myReading.drawer.sittingCount', { count: book.sittings.length }),
        })
      : sessions,
  )
  return parts.join(' · ')
}

function sittingSource(sitting: Sitting): string {
  const devices = sitting.devices.map((d) => t(DEVICE_SHORT_LABEL_KEYS[d])).join(', ')
  return sitting.formats.length ? `${devices} · ${sitting.formats.join(', ')}` : devices
}

/** The Timeline narrows to one library at most, so only a single picked one goes along. */
const timelineRoute = computed(() => {
  const { libraryIds } = filters.value
  return {
    name: 'reading-timeline',
    query: { day: selectedDay.value ?? undefined, ...(libraryIds.length === 1 ? { library: String(libraryIds[0]) } : {}) },
  }
})

function handleOpenChange(value: boolean) {
  if (!value) close()
}
</script>

<template>
  <Sheet :open="open" @update:open="handleOpenChange">
    <SheetContent
      :side="isPhone ? 'bottom' : 'right'"
      hide-close
      :class="[
        'bg-background gap-0 p-0',
        isPhone ? 'h-[86%] w-full rounded-t-2xl' : 'w-[440px] max-w-full shadow-[var(--elevation-lg,0_10px_40px_rgb(0_0_0/.35))] sm:max-w-[440px]',
      ]"
    >
      <div class="grid gap-3 border-b px-5 pt-[18px] pb-3.5">
        <div class="flex items-start justify-between gap-3">
          <div>
            <SheetTitle class="text-foreground m-0 text-base font-semibold">{{ selectedDay ? formatLongDay(selectedDay) : '' }}</SheetTitle>
            <SheetDescription class="text-muted-foreground mt-0.5 text-[13px]">{{
              loading ? t('statistics.myReading.loading') : summary
            }}</SheetDescription>
          </div>
          <button
            type="button"
            class="text-foreground hover:bg-muted focus-visible:outline-ring grid size-8 cursor-pointer place-items-center rounded-lg border-0 bg-transparent focus-visible:outline-2"
            :aria-label="t('common.close')"
            @click="close"
          >
            <X class="size-4" aria-hidden="true" />
          </button>
        </div>
        <RouterLink
          v-if="data && total"
          :to="timelineRoute"
          class="text-primary focus-visible:outline-ring -mt-1.5 inline-flex items-center gap-1 justify-self-start rounded-sm text-[12.5px] font-semibold hover:underline focus-visible:outline-2"
          @click="close"
        >
          {{ t('statistics.myReading.drawer.timeline') }}<ArrowRight class="size-3.5" aria-hidden="true" />
        </RouterLink>
        <div v-if="data && total">
          <div class="flex h-2 gap-0.5 overflow-hidden rounded-[5px]" aria-hidden="true">
            <i class="block h-full" :style="{ width: `${(data.readingSeconds / total) * 100}%`, background: colors.accent }" />
            <i class="block h-full" :style="{ width: `${(data.listeningSeconds / total) * 100}%`, background: colors.second }" />
          </div>
          <div class="text-foreground mt-2 flex justify-between text-xs">
            <span class="inline-flex items-center gap-1.5">
              <i class="size-2.5 rounded-[3px]" :style="{ background: colors.accent }" aria-hidden="true" />{{
                t('statistics.myReading.medium.reading')
              }}
              <em class="text-muted-foreground not-italic">{{ formatSpan(data.readingSeconds) }}</em>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <i class="size-2.5 rounded-[3px]" :style="{ background: colors.second }" aria-hidden="true" />{{
                t('statistics.myReading.medium.listening')
              }}
              <em class="text-muted-foreground not-italic">{{ formatSpan(data.listeningSeconds) }}</em>
            </span>
          </div>
        </div>
      </div>

      <div class="flex-1 overflow-auto px-5 pt-1.5 pb-5">
        <div
          v-if="error"
          class="text-muted-foreground grid min-h-[150px] place-content-center justify-items-center gap-2 text-center text-[13px]"
          role="status"
        >
          <Info class="size-[22px]" aria-hidden="true" />{{ t('statistics.card.loadError') }}
        </div>
        <div
          v-else-if="data && !books.length"
          class="text-muted-foreground grid min-h-[150px] place-content-center justify-items-center gap-2 text-center text-[13px]"
        >
          <Info class="size-[22px]" aria-hidden="true" />{{ t('statistics.myReading.drawer.empty') }}
        </div>
        <ul v-else class="m-0 list-none p-0">
          <li v-for="book in books" :key="book.bookId" class="grid grid-cols-[44px_minmax(0,1fr)] gap-3 border-t py-3.5 first:border-t-0">
            <RouterLink
              :to="{ name: 'book-detail', params: { bookId: book.bookId } }"
              class="focus-visible:outline-ring block self-start rounded-[4px] focus-visible:outline-2"
              :aria-label="book.title || t('statistics.myReading.untitled')"
            >
              <StatisticsCover
                :book-id="book.bookId"
                :title="book.title"
                :has-cover="book.hasCover"
                :cover-version="book.coverVersion"
                class="bg-muted h-[66px] w-11 rounded-[4px] text-[15px] shadow-[0_0_0_1px_color-mix(in_oklab,var(--foreground)_8%,transparent)]"
              />
            </RouterLink>
            <div class="min-w-0">
              <h4 class="text-foreground m-0 text-[13.5px] leading-[18px] font-semibold">
                {{ book.title || t('statistics.myReading.removedBook') }}
              </h4>
              <div class="text-muted-foreground mt-0.5 text-xs">{{ bookSummary(book) }}</div>
              <div class="mt-2 grid gap-1">
                <div
                  v-for="sitting in book.sittings"
                  :key="sitting.startedAt"
                  class="text-foreground grid grid-cols-[64px_50px_42px_minmax(0,1fr)] items-center gap-2 text-xs tabular-nums max-md:grid-cols-[60px_46px_40px_minmax(0,1fr)]"
                >
                  <span>{{ formatClock(sitting.startedAt, data!.timezone) }}</span>
                  <span>{{ formatSpan(sitting.seconds) }}</span>
                  <span class="text-primary">{{
                    sitting.progress >= 0.5 ? t('statistics.myReading.drawer.gain', { value: Math.round(sitting.progress) }) : ''
                  }}</span>
                  <span class="text-muted-foreground inline-flex items-center gap-[5px] overflow-hidden whitespace-nowrap">
                    <component :is="sitting.listened ? Headphones : BookOpen" class="size-3 flex-none" aria-hidden="true" />{{
                      sittingSource(sitting)
                    }}
                  </span>
                </div>
              </div>
            </div>
          </li>
        </ul>
      </div>
    </SheetContent>
  </Sheet>
</template>
