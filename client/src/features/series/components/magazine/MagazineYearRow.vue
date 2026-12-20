<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { CalendarDays, ChevronDown, Newspaper } from '@lucide/vue'
import type { SeriesIssueGroup, SeriesUndatedGroup } from '@bookorbit/types'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { formatNumber, formatPercent } from '@/i18n/formatters'
import { useSeenOnce } from '../../composables/useSeenOnce'
import { yearSpanText } from '../../lib/issue-caption'
import { issueNameText, issueNumberText } from '../../lib/issue-label'
import { issueYearsText } from '../../lib/magazine-summary'
import { partialPercent } from '../../lib/series-summary'
import StatusTrack from '../StatusTrack.vue'

/** One year of a magazine as a row that opens: its covers, what has been read and what comes next. */
const props = defineProps<{
  group: SeriesIssueGroup | SeriesUndatedGroup
  open: boolean
  /** The element the row opens. */
  panelId: string
  canEditDates?: boolean
}>()

const emit = defineEmits<{
  toggle: []
  'edit-dates': []
}>()

const { t } = useI18n()
const { coverUrl } = useCoverVersions()

const root = useTemplateRef<HTMLElement>('root')
// A magazine of 300 years has 18,000 bars. They are drawn when their row first comes near.
const seen = useSeenOnce(root)

type YearCover = SeriesIssueGroup['covers'][number]

const coverKey = ({ bookId, coverVersion }: YearCover) => `${bookId}-${coverVersion}`
const missingCovers = ref<ReadonlySet<string>>(new Set())
const shownCovers = computed(() => props.group.covers.filter((cover) => !missingCovers.value.has(coverKey(cover))))

const isUndated = computed(() => props.group.year === null)
const name = computed(() => issueYearsText(props.group.year, props.group.year) ?? t('magazines.issue.noDate'))
const span = computed(() => yearSpanText(t, props.group))
const specials = computed(() => (props.group.specialCount > 0 ? t('magazines.detail.specials', { count: props.group.specialCount }) : null))
const allRead = computed(() => props.group.readCount >= props.group.bookCount)
const readShare = computed(() => formatPercent(partialPercent(props.group.readCount, props.group.bookCount) / 100))
const readLabel = computed(() =>
  t('magazines.detail.readOf', { read: formatNumber(props.group.readCount), total: formatNumber(props.group.bookCount) }),
)

const needAnswer = computed(() => ('needAnswerCount' in props.group ? props.group.needAnswerCount : null))
const giveNoDate = computed(() => (needAnswer.value === null ? 0 : Math.max(0, props.group.bookCount - needAnswer.value)))

const nextKicker = computed(() => {
  if (!props.group.next) return t('magazines.detail.allRead')
  if (props.group.next.status === 'reading') return t('series.index.reading')
  return props.group.readCount > 0 ? t('series.index.next') : t('series.index.start')
})
const nextName = computed(() => {
  const issue = props.group.next?.issue
  return issue ? (issueNameText(issue, { inYear: true }) ?? issueNumberText(t, issue) ?? props.group.next!.title) : null
})

/** What the row may have to cut short. It hangs on the button, which lies over the whole row. */
const fullText = computed(() => [span.value, specials.value, nextName.value && `${nextKicker.value}: ${nextName.value}`].filter(Boolean).join('\n'))

const describedBy = computed(() => `${props.panelId}-count ${props.panelId}-about ${props.panelId}-read ${props.panelId}-next`)

function handleCoverError(cover: YearCover) {
  missingCovers.value = new Set([...missingCovers.value, coverKey(cover)])
}

function handleToggle() {
  emit('toggle')
}

function handleEditDates() {
  emit('edit-dates')
}
</script>

<template>
  <div ref="root" class="year-row" :class="{ 'is-open': open }" :data-year="group.year ?? 'none'">
    <span class="year-covers" aria-hidden="true">
      <img
        v-for="cover in shownCovers"
        :key="cover.bookId"
        :src="coverUrl(cover.bookId, 'thumbnail', cover.coverVersion)"
        alt=""
        loading="lazy"
        decoding="async"
        @error="handleCoverError(cover)"
      />
      <span v-if="shownCovers.length === 0" class="year-covers__none"><Newspaper :size="16" /></span>
    </span>

    <div class="year-name min-w-0">
      <h3 class="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
        <button
          type="button"
          class="year-toggle"
          :aria-expanded="open"
          :aria-controls="panelId"
          :aria-describedby="describedBy"
          :title="fullText || undefined"
          @click="handleToggle"
        >
          {{ name }}
        </button>
      </h3>
      <span :id="`${panelId}-count`" class="mt-0.5 block text-[12px] text-muted-foreground">
        {{ t('magazines.issueCount', { count: group.bookCount }) }}
      </span>
    </div>

    <div v-if="isUndated" :id="`${panelId}-about`" class="year-track year-reasons">
      <span v-if="needAnswer"><i class="reason-dot is-question" />{{ t('magazines.detail.needAnswer', { count: needAnswer }) }}</span>
      <span v-if="giveNoDate"><i class="reason-dot is-missing" />{{ t('magazines.detail.giveNoDate', { count: giveNoDate }) }}</span>
      <span v-if="needAnswer === null"><i class="reason-dot is-missing" />{{ t('magazines.detail.noClearDate') }}</span>
    </div>
    <div v-else class="year-track flex min-w-0 flex-col gap-1.5">
      <span class="block h-[9px] shrink-0" aria-hidden="true">
        <StatusTrack v-if="seen" :segments="group.runs" :label="readLabel" :max-segment-width="34" />
      </span>
      <span :id="`${panelId}-about`" class="h-[16.5px] truncate text-[11px] text-muted-foreground">
        {{ span
        }}<template v-if="specials"
          ><template v-if="span"> · </template><span class="text-(--pill-source-purple)">{{ specials }}</span></template
        >
      </span>
    </div>

    <div :id="`${panelId}-read`" class="year-progress min-w-0 text-end tabular-nums">
      <span class="sr-only">{{ readLabel }}</span>
      <span aria-hidden="true">
        <span class="block text-[14px] font-semibold whitespace-nowrap" :class="allRead ? 'text-success' : 'text-foreground'"
          >{{ formatNumber(group.readCount) }}<span class="font-normal text-muted-foreground">/{{ formatNumber(group.bookCount) }}</span></span
        >
        <span class="mt-px block text-[11px] text-muted-foreground">{{ readShare }}</span>
      </span>
    </div>

    <div :id="`${panelId}-next`" class="year-next min-w-0">
      <button v-if="isUndated && canEditDates" type="button" class="year-dates" @click="handleEditDates">
        <CalendarDays :size="14" aria-hidden="true" />{{ t('magazines.detail.issueDates') }}
      </button>
      <template v-else>
        <span class="block text-[10px] tracking-[0.06em] text-muted-foreground uppercase">{{ nextKicker }}</span>
        <span v-if="nextName" class="mt-px block truncate text-[12.5px] text-foreground">{{ nextName }}</span>
      </template>
    </div>

    <span class="year-chevron" aria-hidden="true"><ChevronDown :size="14" /></span>
  </div>
</template>

<style scoped>
.year-row {
  position: relative;
  display: grid;
  align-items: center;
  gap: 0 16px;
  height: 72px;
  padding: 0 14px;
  border-bottom: 1px solid var(--border);
  text-align: start;
  transition: background-color 150ms;
  grid-template-columns:
    [cv] 84px [nm] minmax(130px, 0.8fr) [tk] minmax(150px, 2.2fr)
    [pg] 62px [nx] minmax(130px, 1fr) [ch] 26px;
}

.has-many .year-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 72px;
}

.year-row:hover,
.year-row.is-open {
  background: var(--surface-2);
}

/* The whole row answers the pointer; its button alone answers the keyboard. */
.year-toggle {
  cursor: pointer;
  text-align: start;
  outline: none;
}

.year-toggle::after {
  position: absolute;
  inset: 0;
  content: '';
}

.year-toggle:focus-visible::after {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}

.year-covers {
  display: flex;
}

.year-covers img,
.year-covers__none {
  position: relative;
  width: 38px;
  height: 54px;
  border-radius: 2px;
  background: var(--surface-3);
  box-shadow: 0 1px 3px oklch(0 0 0 / 0.4);
  object-fit: cover;
}

.year-covers__none {
  display: grid;
  place-items: center;
  color: var(--muted-foreground);
}

.year-covers img + img {
  margin-inline-start: -15px;
}

.year-covers img:nth-child(1) {
  z-index: 3;
}

.year-covers img:nth-child(2) {
  z-index: 2;
}

.year-covers img:nth-child(3) {
  z-index: 1;
}

.year-reasons {
  display: grid;
  gap: 4px;
  font-size: 12.5px;
  color: var(--foreground);
}

.year-reasons > span {
  display: flex;
  align-items: center;
  gap: 8px;
}

.reason-dot {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 99px;
}

.reason-dot.is-question {
  background: var(--volume-reading);
}

.reason-dot.is-missing {
  background: var(--pill-source-red);
}

.year-dates {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--input);
  border-radius: 8px;
  background: var(--background);
  color: var(--foreground);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}

.year-dates:hover {
  background: var(--muted);
}

.year-dates:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}

.year-chevron {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: var(--surface-3);
  color: var(--foreground);
}

.year-row.is-open .year-chevron svg {
  transform: rotate(180deg);
}

/* By the room the list has, not the screen's width: beside the sidebar a tablet has less than it seems. */
@container magazine-years (max-width: 719px) {
  .year-row {
    height: 94px;
    padding: 0 10px;
    gap: 8px 11px;
    align-content: center;
    grid-template-columns: auto minmax(0, 1fr) auto 26px;
    grid-template-areas:
      'cv nm pg ch'
      'cv tk tk tk';
  }

  .has-many .year-row {
    contain-intrinsic-size: auto 94px;
  }

  .year-covers {
    grid-area: cv;
  }

  .year-covers img,
  .year-covers__none {
    width: 42px;
    height: 60px;
  }

  .year-covers img + img {
    margin-inline-start: -25px;
  }

  .year-covers img:nth-child(3),
  .year-next {
    display: none;
  }

  .year-name {
    grid-area: nm;
  }

  .year-track {
    grid-area: tk;
  }

  .year-progress {
    grid-area: pg;
  }

  .year-chevron {
    grid-area: ch;
  }

  .year-reasons {
    display: flex;
    flex-wrap: wrap;
    gap: 0 14px;
    font-size: 12px;
  }

  .year-reasons > span {
    gap: 6px;
  }
}
</style>
