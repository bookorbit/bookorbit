<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useElementSize } from '@vueuse/core'
import type { BookCard, CoverAspectRatio, IssueYear, UserBookStatus } from '@bookorbit/types'
import { useDisplaySettings } from '@/composables/useDisplaySettings'
import type { IssuePages } from '../../composables/useIssuePages'
import type { MagazineRow } from '../../composables/useMagazineDetail'
import { issueYearsText } from '../../lib/magazine-summary'
import MagazineIssueGrid from './MagazineIssueGrid.vue'
import MagazineYearRow from './MagazineYearRow.vue'

type BookActionType = 'quick-view' | 'add-to-collection' | 'move-to-library' | 'delete'

/** The issues of a magazine: a row per year, or one flat grid when `flatPages` is set. */
const props = defineProps<{
  rows: MagazineRow[]
  flatPages: IssuePages | null
  allUndated: boolean
  coverAspectRatio: CoverAspectRatio
  canEditDates: boolean
}>()

const emit = defineEmits<{
  toggle: [key: IssueYear]
  'edit-dates': []
  action: [book: BookCard, action: BookActionType]
  'update:book': [updated: BookCard]
  'status-change': [book: BookCard, status: UserBookStatus]
}>()

const SQUARE_COVER_SCALE = 1.25
/** Below this the rows take their two-line form; the stylesheet of the rows says the same. */
const COMPACT_WIDTH = 719
const LIST_BORDER = 2
const PANEL_PADDING = { wide: 14, compact: 10 }
/** From here on, rows off screen are not laid out or painted. */
const MANY_ROWS = 60
/** Room below a cover: a name alone, a name with a number, or a file name on two lines. */
const CAPTION_HEIGHT = { name: 21, numbered: 35, file: 33 }

const { t } = useI18n()
const { portraitCoverSize, gridGap } = useDisplaySettings()
const idPrefix = useId()

const root = useTemplateRef<HTMLElement>('root')
const { width: currentWidth } = useElementSize(root)
const width = ref(0)

// A page that is kept but not shown measures nothing. The list keeps its size then, and with it the
// height the reader's place on the page depends on.
watch(
  currentWidth,
  (next) => {
    if (next > 0) width.value = next
  },
  { immediate: true },
)

const listWidth = computed(() => width.value - LIST_BORDER)
const panelWidth = computed(() => listWidth.value - 2 * (listWidth.value <= COMPACT_WIDTH ? PANEL_PADDING.compact : PANEL_PADDING.wide))
const availableWidth = computed(() => Math.max(1, props.flatPages ? width.value : panelWidth.value))

const tile = computed(() => {
  const isSquare = props.coverAspectRatio === '1/1'
  const coverSize = Math.max(125, portraitCoverSize.value - 20)
  const tileWidth = Math.min(isSquare ? Math.round(coverSize * SQUARE_COVER_SCALE) : coverSize, availableWidth.value)
  const gap = Math.max(0, gridGap.value)
  return {
    gap,
    tileWidth,
    coverHeight: isSquare ? tileWidth : tileWidth * 1.5,
    columns: Math.max(1, Math.floor((availableWidth.value + gap) / (tileWidth + gap))),
  }
})

function hasNumbers(pages: IssuePages | null): boolean {
  let found = false
  pages?.forEachLoaded((book) => {
    if (book.issue?.number != null) found = true
  })
  return found
}

/** The server names the ends of each year and what to read next, which is enough to know whether this magazine counts its issues. */
const isNumbered = computed(() =>
  props.rows.some(({ key, group }) => key !== 'none' && [group.first, group.last, group.next?.issue].some((issue) => issue?.number != null)),
)

function captionHeight({ key, group, list }: MagazineRow): number {
  if (key === 'none') return CAPTION_HEIGHT.file
  return isNumbered.value || group.specialCount > 0 || hasNumbers(list) ? CAPTION_HEIGHT.numbered : CAPTION_HEIGHT.name
}

const flatCaptionHeight = computed(() =>
  isNumbered.value || props.rows.some(({ key, group }) => key === 'none' || group.specialCount > 0) || hasNumbers(props.flatPages)
    ? CAPTION_HEIGHT.numbered
    : CAPTION_HEIGHT.name,
)

function panelId(key: IssueYear): string {
  return `${idPrefix}-${key}`
}

function panelLabel(key: IssueYear): string {
  return key === 'none' ? t('magazines.detail.issuesWithoutDate') : t('magazines.detail.issuesOf', { year: issueYearsText(key, key)! })
}

function handleAction(book: BookCard, action: BookActionType) {
  emit('action', book, action)
}

function handleBookUpdate(updated: BookCard) {
  emit('update:book', updated)
}

function handleStatusChange(book: BookCard, status: UserBookStatus) {
  emit('status-change', book, status)
}

function handleEditDates() {
  emit('edit-dates')
}
</script>

<template>
  <div ref="root">
    <template v-if="width > 0">
      <MagazineIssueGrid
        v-if="flatPages"
        v-bind="tile"
        :pages="flatPages"
        :label="t('magazines.detail.issues')"
        :caption-height="flatCaptionHeight"
        :cover-aspect-ratio="coverAspectRatio"
        :by-number="allUndated"
        @action="handleAction"
        @update:book="handleBookUpdate"
        @status-change="handleStatusChange"
      />

      <div v-else class="year-list" :class="{ 'has-many': rows.length > MANY_ROWS }" data-testid="magazine-years">
        <div v-for="row in rows" :key="row.key" class="year-group">
          <MagazineYearRow
            :group="row.group"
            :open="row.open"
            :panel-id="panelId(row.key)"
            :can-edit-dates="canEditDates"
            @toggle="emit('toggle', row.key)"
            @edit-dates="handleEditDates"
          />
          <div :id="panelId(row.key)" class="year-panel" :hidden="!row.open">
            <MagazineIssueGrid
              v-if="row.open && row.list"
              v-bind="tile"
              :pages="row.list"
              :label="panelLabel(row.key)"
              :caption-height="captionHeight(row)"
              :cover-aspect-ratio="coverAspectRatio"
              in-year
              @action="handleAction"
              @update:book="handleBookUpdate"
              @status-change="handleStatusChange"
            />
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.year-list {
  container: magazine-years / inline-size;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
}

.year-panel {
  padding: 14px 14px 18px;
  border-bottom: 1px solid var(--border);
}

.year-group:last-child > .year-row:not(.is-open),
.year-group:last-child > .year-panel {
  border-bottom: 0;
}

@container magazine-years (max-width: 719px) {
  .year-panel {
    padding: 12px 10px 16px;
  }
}
</style>
