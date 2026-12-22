<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen, Headphones, Search, SlidersHorizontal, X } from '@lucide/vue'
import { READING_SESSION_SOURCES, type ActivityMediaBucket, type ReadingStatsDevice, type ReadingTimelineOrder } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { DEVICE_LABEL_KEYS } from '@/features/statistics/my-reading/lib/devices'
import { TIMELINE_SEARCH_MAX, type TimelineFilters } from '../composables/useTimelineFilters'

const props = defineProps<{ filters: TimelineFilters; bookTitle: string | null }>()
const search = defineModel<string>('search', { required: true })

const emit = defineEmits<{ change: [patch: Partial<TimelineFilters>] }>()

const { t } = useI18n()
const { libraries, fetchLibraries } = useLibraries()

const SELECT =
  'h-9 min-w-0 rounded-md border border-border bg-muted/40 px-2 text-[13px] font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring @3xl:h-7 @3xl:max-w-[118px] @3xl:shrink-0 @3xl:px-1.5 @3xl:text-[11.5px]'

const MEDIUMS: { value: ActivityMediaBucket | null; key: string; icon: typeof BookOpen | null }[] = [
  { value: null, key: 'all', icon: null },
  { value: 'reading', key: 'reading', icon: BookOpen },
  { value: 'listening', key: 'listening', icon: Headphones },
]
const DEVICES: ReadingStatsDevice[] = [...READING_SESSION_SOURCES, 'unknown']

const open = ref(false)
const active = computed(() => [props.filters.libraryId, props.filters.medium, props.filters.device].filter((value) => value !== null).length)

onMounted(() => void fetchLibraries())

function mediumClass(selected: boolean) {
  return selected ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
}

function handleMedium(medium: ActivityMediaBucket | null) {
  emit('change', { medium })
}

function handleLibrary(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('change', { libraryId: value ? Number(value) : null })
}

function handleDevice(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('change', { device: value ? (value as ReadingStatsDevice) : null })
}

function handleOrder(event: Event) {
  emit('change', { order: (event.target as HTMLSelectElement).value as ReadingTimelineOrder })
}

function handleClearBook() {
  emit('change', { bookId: null })
}

function handleClearSearch() {
  search.value = ''
}

function handleToggleFilters() {
  open.value = !open.value
}
</script>

<template>
  <div class="@container border-b border-border">
    <div class="flex flex-wrap items-center gap-2 px-2.5 py-[9px] @3xl:min-h-[42px] @3xl:flex-nowrap @3xl:px-3 @3xl:py-1.5">
      <button
        v-if="bookTitle !== null"
        type="button"
        class="inline-flex h-9 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2.5 text-[13px] font-semibold text-primary hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-ring @3xl:h-7 @3xl:px-2 @3xl:text-[11.5px]"
        :aria-label="t('readingTimeline.toolbar.clearBook', { title: bookTitle })"
        @click="handleClearBook"
      >
        <span class="truncate">{{ bookTitle }}</span>
        <X class="size-3 shrink-0" aria-hidden="true" />
      </button>
      <label
        v-else
        class="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 focus-within:border-ring @3xl:h-7"
      >
        <Search class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          v-model="search"
          type="search"
          :maxlength="TIMELINE_SEARCH_MAX"
          :placeholder="t('readingTimeline.toolbar.search')"
          :aria-label="t('readingTimeline.toolbar.searchLabel')"
          class="h-full w-full min-w-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground @3xl:text-xs [&::-webkit-search-cancel-button]:hidden"
        />
        <button
          v-if="search"
          type="button"
          class="grid size-5 shrink-0 place-items-center rounded-xs text-muted-foreground hover:text-foreground"
          :aria-label="t('readingTimeline.toolbar.clearSearch')"
          @click="handleClearSearch"
        >
          <X class="size-3" aria-hidden="true" />
        </button>
      </label>

      <button
        type="button"
        class="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-border px-3 text-[13px] font-semibold text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring @3xl:hidden"
        :aria-expanded="open"
        aria-controls="timeline-filters"
        @click="handleToggleFilters"
      >
        <SlidersHorizontal class="size-3.5" aria-hidden="true" />{{ t('readingTimeline.toolbar.filters') }}
        <b
          v-if="active"
          class="grid h-[17px] min-w-[17px] place-items-center rounded-full bg-primary px-1 text-[11px] text-primary-foreground tabular-nums"
          >{{ formatNumber(active) }}</b
        >
      </button>

      <div id="timeline-filters" class="@3xl:contents" :class="open ? 'grid basis-full grid-cols-2 gap-2' : 'hidden'">
        <div
          class="col-span-2 flex h-[38px] shrink-0 items-center gap-0.5 rounded-md border border-border bg-muted/40 p-0.5 @3xl:h-[30px]"
          role="group"
          :aria-label="t('readingTimeline.toolbar.medium')"
        >
          <button
            v-for="medium in MEDIUMS"
            :key="medium.key"
            type="button"
            class="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-sm px-2 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none @3xl:h-6 @3xl:flex-none @3xl:px-[9px] @3xl:text-[11.5px]"
            :class="mediumClass(filters.medium === medium.value)"
            :aria-pressed="filters.medium === medium.value"
            @click="handleMedium(medium.value)"
          >
            <component :is="medium.icon" v-if="medium.icon" class="size-3" aria-hidden="true" />{{
              medium.value ? t(`readingTimeline.medium.${medium.key}`) : t('readingTimeline.toolbar.allMediums')
            }}
          </button>
        </div>
        <select :value="filters.libraryId ?? ''" :class="SELECT" :aria-label="t('readingTimeline.toolbar.library')" @change="handleLibrary">
          <option value="">{{ t('readingTimeline.toolbar.allLibraries') }}</option>
          <option v-for="library in libraries" :key="library.id" :value="library.id">{{ library.name }}</option>
        </select>
        <select :value="filters.device ?? ''" :class="SELECT" :aria-label="t('readingTimeline.toolbar.device')" @change="handleDevice">
          <option value="">{{ t('readingTimeline.toolbar.allDevices') }}</option>
          <option v-for="device in DEVICES" :key="device" :value="device">{{ t(DEVICE_LABEL_KEYS[device]) }}</option>
        </select>
        <select
          :value="filters.order"
          :class="[SELECT, '@max-3xl:col-span-2']"
          :aria-label="t('readingTimeline.toolbar.order')"
          @change="handleOrder"
        >
          <option value="newest">{{ t('readingTimeline.toolbar.newest') }}</option>
          <option value="oldest">{{ t('readingTimeline.toolbar.oldest') }}</option>
        </select>
      </div>
    </div>
  </div>
</template>
