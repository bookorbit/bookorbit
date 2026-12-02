<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMediaQuery } from '@vueuse/core'
import { useVirtualizer } from '@tanstack/vue-virtual'
import { Ban, ChevronDown, Loader2 } from '@lucide/vue'
import { formatNumber } from '@/i18n/formatters'
import type { AnnotationImportReview } from '../../composables/useAnnotationImportReview'
import { IMPORT_STATUS_COLORS, type ImportReviewRow } from '../../lib/import-review'
import AnnotationBookThumb from '../AnnotationBookThumb.vue'
import ImportBookField from './ImportBookField.vue'
import ImportStatusPill from './ImportStatusPill.vue'

const props = defineProps<{ review: AnnotationImportReview }>()
const { t } = useI18n()

const ROW_HEIGHT = 46
const STACKED_ROW_HEIGHT = 62
const COLUMNS = 'grid grid-cols-[minmax(0,1.16fr)_minmax(0,1fr)_104px_140px_122px] items-center gap-x-4 px-[18px]'

const stacked = useMediaQuery('(max-width: 1023px)')
const sheet = useMediaQuery('(max-width: 639px)')
const scroller = ref<HTMLElement | null>(null)
const rows = props.review.shownRows

const virtualizer = useVirtualizer(
  computed(() => {
    const size = stacked.value ? STACKED_ROW_HEIGHT : ROW_HEIGHT
    const list = rows.value
    return {
      count: list.length,
      getScrollElement: () => scroller.value,
      getItemKey: (index: number) => list[index]!.key,
      estimateSize: () => size,
      overscan: 10,
    }
  }),
)
const lines = computed(() => virtualizer.value.getVirtualItems().flatMap((item) => ({ item, row: rows.value[item.index] })))
const height = computed(() => `${virtualizer.value.getTotalSize()}px`)

watch(props.review.activeFilter, () => scroller.value?.scrollTo?.({ top: 0 }))
watch(stacked, () => virtualizer.value.measure())

function isOff(row: ImportReviewRow): boolean {
  return row.status === 'skip' || row.status === 'none'
}

function bookLabel(row: ImportReviewRow): string {
  if (row.book) return row.book.title ?? t('annotations.unknownBook')
  if (row.status === 'skip') return t('annotations.import.notImporting')
  return row.file.match === 'several'
    ? t('annotations.import.possibleBooks', { count: row.file.candidates.length })
    : t('annotations.import.pickBook')
}

function fieldLabel(row: ImportReviewRow): string {
  if (row.status === 'need' && row.file.match !== 'several') return t('annotations.import.pickFor', { title: row.file.title })
  return t('annotations.import.changeBook', { book: bookLabel(row), title: row.file.title })
}

function foundShare(row: ImportReviewRow): Record<string, string> {
  return {
    width: `${Math.round((row.found / row.fresh) * 100)}%`,
    backgroundColor: IMPORT_STATUS_COLORS[row.status],
  }
}

/** Why a book's text cannot be looked through. */
function noPlaceReason(row: ImportReviewRow): string {
  const format = row.check?.format
  if (!format) return t('annotations.import.noFile')
  return /^k?epub$/i.test(format) ? t('annotations.import.unreadable') : t('annotations.import.notInFormat', { format: format.toUpperCase() })
}

function detail(row: ImportReviewRow): string {
  const total = row.file.rows.length
  if (row.status === 'skip') return t('annotations.import.notImporting')
  if (row.status === 'pending') return t('annotations.import.status.pending')
  if (row.status === 'none') return t('annotations.import.detail.allHere', { count: total })
  if (row.status === 'need') {
    return row.file.match === 'several'
      ? t('annotations.import.detail.possible', { count: total, books: row.file.candidates.length })
      : t('annotations.import.detail.noMatch', { count: total })
  }
  if (!row.check?.searchable) return t('annotations.import.detail.noPlaces', { count: row.fresh })
  return row.found === row.fresh
    ? t('annotations.import.detail.allFound', { count: row.fresh })
    : t('annotations.import.detail.someFound', { count: row.fresh, found: formatNumber(row.found) })
}

function detailColor(row: ImportReviewRow): Record<string, string> {
  return row.status === 'need' || row.status === 'check' ? { color: IMPORT_STATUS_COLORS[row.status] } : {}
}

function lineStyle(start: number, size: number): Record<string, string> {
  return { height: `${size}px`, transform: `translateY(${start}px)` }
}
</script>

<template>
  <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto" :class="{ 'border-t border-border': stacked }" data-testid="import-rows">
    <p v-if="rows.length === 0" class="px-[18px] py-10 text-center text-[13px] text-muted-foreground">{{ t('annotations.import.noRows') }}</p>

    <ul v-else-if="stacked" class="relative" :style="{ height }">
      <template v-for="{ item, row } in lines" :key="row?.key">
        <li v-if="row" class="absolute inset-x-0 top-0 border-b border-border" :style="lineStyle(item.start, item.size)">
          <ImportBookField :row="row" :review="review" :sheet="sheet">
            <button
              type="button"
              class="grid h-full w-full grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-[11px] px-4 text-start hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <AnnotationBookThumb v-if="row.book" :book-id="row.book.bookId" class="h-[38px] w-[26px]" />
              <span
                v-else
                aria-hidden="true"
                class="grid h-[38px] w-[26px] place-items-center rounded-[3px] border-[1.5px] border-dashed font-bold"
                :class="
                  row.status === 'skip' ? 'border-border text-muted-foreground' : 'border-[var(--pill-source-red)] text-[var(--pill-source-red)]'
                "
              >
                <Ban v-if="row.status === 'skip'" :size="13" />
                <template v-else>?</template>
              </span>
              <span class="min-w-0">
                <span
                  class="block truncate text-[13px] font-semibold"
                  :class="isOff(row) ? 'text-muted-foreground' : 'text-foreground'"
                  :title="row.file.title"
                  >{{ row.file.title }}</span
                >
                <span class="block truncate text-xs text-muted-foreground" :style="detailColor(row)">{{ detail(row) }}</span>
              </span>
              <span class="size-[9px] rounded-full" :style="{ backgroundColor: IMPORT_STATUS_COLORS[row.status] }" aria-hidden="true" />
            </button>
          </ImportBookField>
        </li>
      </template>
    </ul>

    <div v-else role="table" :aria-label="t('annotations.import.reviewTitle')" :aria-rowcount="rows.length + 1">
      <div role="rowgroup" class="sticky top-0 z-10">
        <div
          role="row"
          aria-rowindex="1"
          class="h-[34px] border-y border-border bg-surface-2 text-xs font-semibold text-muted-foreground"
          :class="COLUMNS"
        >
          <span role="columnheader" class="truncate">{{ t('annotations.import.headers.file') }}</span>
          <span role="columnheader" class="truncate ps-[5px]">{{ t('annotations.import.headers.book') }}</span>
          <span role="columnheader" class="truncate">{{ t('annotations.import.headers.highlights') }}</span>
          <span role="columnheader" class="truncate">{{ t('annotations.import.headers.found') }}</span>
          <span role="columnheader" class="truncate">{{ t('annotations.import.headers.status') }}</span>
        </div>
      </div>
      <div role="rowgroup" class="relative" :style="{ height }">
        <template v-for="{ item, row } in lines" :key="row?.key">
          <div
            v-if="row"
            role="row"
            :aria-rowindex="item.index + 2"
            class="absolute inset-x-0 top-0 border-b border-border text-[13px]"
            :class="[COLUMNS, { 'bg-[var(--pill-source-red)]/7': row.status === 'need' }, isOff(row) ? 'text-muted-foreground' : 'text-foreground']"
            :style="lineStyle(item.start, item.size)"
          >
            <!-- The author drops to a hidden second line when the title leaves no room for it. -->
            <div role="cell" class="flex h-[18px] min-w-0 flex-wrap items-baseline gap-x-2 overflow-hidden leading-[18px]">
              <span class="max-w-full truncate font-semibold" :title="row.file.title">{{ row.file.title }}</span>
              <span v-if="row.file.author" class="max-w-full truncate text-[12.5px] text-muted-foreground">{{ row.file.author }}</span>
            </div>
            <div role="cell" class="min-w-0">
              <ImportBookField :row="row" :review="review" :sheet="sheet">
                <button
                  type="button"
                  :aria-label="fieldLabel(row)"
                  class="flex h-9 w-full min-w-0 items-center gap-[9px] rounded-lg border pe-[9px] text-start focus-visible:outline-2 focus-visible:outline-ring"
                  :class="
                    row.status === 'need'
                      ? 'border-[var(--pill-source-red)]/55 bg-card ps-[11px] font-semibold hover:bg-surface-2'
                      : [
                          'border-transparent font-medium hover:border-input hover:bg-surface-2 data-[state=open]:border-input',
                          row.book ? 'ps-[5px]' : 'ps-[11px]',
                        ]
                  "
                >
                  <AnnotationBookThumb v-if="row.book" :book-id="row.book.bookId" class="h-8 w-[22px]" />
                  <span class="min-w-0 flex-1 truncate" :title="row.book ? bookLabel(row) : undefined">{{ bookLabel(row) }}</span>
                  <ChevronDown :size="14" class="shrink-0" aria-hidden="true" />
                </button>
              </ImportBookField>
            </div>
            <div role="cell" class="truncate tabular-nums">
              <i18n-t
                v-if="row.check && row.fresh < row.file.rows.length"
                keypath="annotations.import.newOf"
                scope="global"
                tag="span"
                class="text-xs text-muted-foreground"
              >
                <template #fresh
                  ><span class="text-[13px] font-semibold" :class="{ 'text-foreground': row.fresh > 0 }">{{
                    formatNumber(row.fresh)
                  }}</span></template
                >
                <template #total>{{ formatNumber(row.file.rows.length) }}</template>
              </i18n-t>
              <template v-else>{{ formatNumber(row.file.rows.length) }}</template>
            </div>
            <div role="cell" class="min-w-0 text-[12.5px]">
              <Loader2
                v-if="row.status === 'pending'"
                :size="14"
                class="animate-spin text-muted-foreground motion-reduce:animate-none"
                aria-hidden="true"
              />
              <template v-else-if="row.fresh > 0">
                <span v-if="!row.check?.searchable" class="block truncate text-muted-foreground" :title="noPlaceReason(row)">{{
                  noPlaceReason(row)
                }}</span>
                <span v-else class="flex items-center gap-[9px] whitespace-nowrap tabular-nums">
                  <span class="h-[5px] w-[46px] shrink-0 overflow-hidden rounded-full bg-surface-4" aria-hidden="true">
                    <span class="block h-full rounded-full" :style="foundShare(row)" />
                  </span>
                  {{ t('annotations.import.foundOf', { found: formatNumber(row.found), total: formatNumber(row.fresh) }) }}
                </span>
              </template>
            </div>
            <div role="cell" class="min-w-0"><ImportStatusPill :row="row" /></div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
