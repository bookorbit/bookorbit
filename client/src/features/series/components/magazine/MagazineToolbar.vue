<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronsUpDown } from '@lucide/vue'
import type { SeriesBookSort } from '@bookorbit/types'
import LibraryMenuButton from '@/components/browse-header/LibraryMenuButton.vue'
import { barButton } from '@/components/browse-header/browse-header'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import SingleSortControl from '@/features/book/components/sort-filter/SingleSortControl.vue'
import type { MagazineSort } from '../../composables/useMagazineViewPreference'
import type { SortDirection } from '../../types/series'

const props = defineProps<{
  sort: MagazineSort
  order: SortDirection
  byYear: boolean
  /** No issue has a date: the issues go by their numbers and there are no years to group by. */
  allUndated: boolean
  /** The rows are on screen, so they can all be opened or closed. */
  showsRows: boolean
  allOpen: boolean
  libraryId: number | null
  libraries: { id: number; name: string }[]
}>()

const emit = defineEmits<{
  sort: [sort: MagazineSort, order: SortDirection]
  'update:byYear': [value: boolean]
  'update:libraryId': [value: number | null]
  'toggle-all': []
}>()

const { t } = useI18n()

// Issues run by date, so the control says what a date sort says: "Newest first", not "9 to 1".
const issueOrderField = computed<SeriesBookSort>(() => (props.allUndated ? 'seriesIndex' : 'publishedDate'))
const field = computed<SeriesBookSort>(() => (props.sort === 'seriesIndex' ? issueOrderField.value : props.sort))
const fields = computed<SeriesBookSort[]>(() => [issueOrderField.value, 'title', 'addedAt'])
const labels = computed(() => ({
  publishedDate: t('magazines.detail.sortIssueDate'),
  seriesIndex: t('magazines.detail.sortIssueNumber'),
  title: t('series.detail.sort.title'),
  addedAt: t('series.detail.sort.recentlyAdded'),
}))
const toggleAllLabel = computed(() => (props.allOpen ? t('magazines.detail.closeAll') : t('magazines.detail.openAll')))

function handleSort(next: SeriesBookSort, dir: SortDirection) {
  emit('sort', next === 'title' || next === 'addedAt' ? next : 'seriesIndex', dir)
}

function handleByYear(value: boolean) {
  emit('update:byYear', value)
}

function handleLibrary(value: number | null) {
  emit('update:libraryId', value)
}

function handleToggleAll() {
  emit('toggle-all')
}
</script>

<template>
  <div class="@container">
    <div class="flex flex-col gap-2 @min-[700px]:flex-row @min-[700px]:flex-wrap @min-[700px]:items-center">
      <button v-if="showsRows" type="button" :class="[barButton, '@max-[700px]:hidden']" data-testid="magazine-toggle-all" @click="handleToggleAll">
        <ChevronsUpDown :size="14" class="text-muted-foreground" aria-hidden="true" />
        {{ toggleAllLabel }}
      </button>

      <div class="flex flex-col gap-2 @min-[480px]:flex-row @min-[480px]:flex-wrap @min-[480px]:items-center @min-[700px]:ms-auto">
        <div class="flex flex-wrap items-center gap-1">
          <SingleSortControl
            :field="field"
            :dir="order"
            :fields="fields"
            :labels="labels"
            :default-field="issueOrderField"
            default-dir="desc"
            @change="handleSort"
          />
          <LibraryMenuButton
            :library-id="libraryId"
            :libraries="libraries"
            :all-label="t('series.detail.allLibraries')"
            @update:library-id="handleLibrary"
          />
        </div>

        <div v-if="!allUndated" class="flex w-full items-center gap-2 @min-[480px]:w-auto">
          <div class="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input px-2.5 text-sm @min-[480px]:w-auto">
            <span class="whitespace-nowrap text-muted-foreground">{{ t('magazines.detail.groupByYear') }}</span>
            <ToggleSwitch
              :model-value="byYear"
              :aria-label="t('magazines.detail.groupByYear')"
              data-testid="magazine-group-by-year"
              @update:model-value="handleByYear"
            />
          </div>
          <button
            v-if="showsRows"
            type="button"
            class="inline-grid size-8 shrink-0 place-items-center rounded-lg border border-input text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none @min-[700px]:hidden"
            :aria-label="toggleAllLabel"
            @click="handleToggleAll"
          >
            <ChevronsUpDown :size="15" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
