<script setup lang="ts">
import { computed, nextTick, ref, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { refDebounced, useLocalStorage, useMediaQuery } from '@vueuse/core'
import { CalendarDays, Download, Plus, Search, TriangleAlert } from '@lucide/vue'
import { toast } from 'vue-sonner'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import { Button } from '@/components/ui/button'
import { usePublicDemo } from '@/composables/usePublicDemo'
import { sessionBookFromTimeline } from '@/features/book/lib/session-book'
import { localDay } from '@/features/statistics/shared/lib/format'
import TimelineEditDialogs from '../components/TimelineEditDialogs.vue'
import TimelineExportDialog from '../components/TimelineExportDialog.vue'
import TimelineList from '../components/TimelineList.vue'
import TimelineMessage from '../components/TimelineMessage.vue'
import TimelineMonthPanel from '../components/TimelineMonthPanel.vue'
import TimelineToolbar from '../components/TimelineToolbar.vue'
import TimelineYearPanel from '../components/TimelineYearPanel.vue'
import TimelineZoneBar from '../components/TimelineZoneBar.vue'
import { useSessionEditing, type SessionEdit } from '../composables/useSessionEditing'
import { useTimeline, type TimelineRequest } from '../composables/useTimeline'
import { dayFromQuery, useTimelineFilters, type TimelineFilters } from '../composables/useTimelineFilters'
import { provideTimeline } from '../lib/timeline-context'

const HEADER_BUTTON =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 max-sm:size-8 max-sm:justify-center max-sm:px-0'

const { t } = useI18n()
const route = useRoute()
const { publicDemo } = usePublicDemo()
const { filters, clear, dropDay } = useTimelineFilters()

/** What is searched for: the words once typing pauses, and nothing as soon as they are gone. */
const search = ref(filters.search.trim())
watch(refDebounced(toRef(filters, 'search'), 250), (words) => {
  search.value = words.trim()
})
watch(
  () => filters.search.trim(),
  (words) => {
    if (!words) search.value = ''
  },
  { flush: 'sync' },
)
const request = computed<TimelineRequest>(() => ({ ...filters, search: search.value }))
const timeline = useTimeline(request)
const { calendar, rows, loading, error, days, fullDays, busyDays, books } = timeline

const wide = useMediaQuery('(min-width: 1280px)')
const listView = ref<InstanceType<typeof TimelineList> | null>(null)
const section = ref<HTMLElement | null>(null)
const openKeys = ref(new Set<string>())
const currentDay = ref<string | null>(null)

const today = computed(() => calendar.value?.today ?? '')
const filtered = computed(
  () => filters.libraryId !== null || filters.bookId !== null || filters.medium !== null || filters.device !== null || search.value !== '',
)
const hasDays = computed(() => (calendar.value?.days.length ?? 0) > 0)
const bookTitle = computed(() => {
  if (filters.bookId === null) return null
  return books.value.get(filters.bookId)?.title ?? books.value.values().next().value?.title ?? t('readingTimeline.toolbar.oneBook')
})
const secondsByDay = computed(() => new Map(calendar.value?.days.map((day) => [day.day, day.seconds])))
const monthsByKey = computed(() => new Map(calendar.value?.months.map((month) => [month.month, month])))
const panel = computed(() => {
  const data = calendar.value
  if (!data?.days.length) return null
  const newest = data.days.at(-1)!.day
  return {
    seconds: secondsByDay.value,
    months: monthsByKey.value,
    today: data.today > newest ? data.today : newest,
    firstDay: data.days[0]!.day,
    current: currentDay.value ?? (filters.order === 'newest' ? newest : data.days[0]!.day),
  }
})
const hiddenNote = computed(() => {
  if (filters.medium && filters.device) return t('readingTimeline.hidden.both')
  if (filters.device) return t('readingTimeline.hidden.device')
  return filters.medium ? t('readingTimeline.hidden.medium') : ''
})

const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const zoneDismissed = useLocalStorage('reading-timeline-zone-dismissed', false)
const showZoneBar = computed(
  () => calendar.value?.timezoneSet === false && !zoneDismissed.value && !publicDemo.value && Boolean(browserZone) && browserZone !== 'UTC',
)

const RECENT_BOOKS = 6
const timezone = computed(() => calendar.value?.timezone ?? 'UTC')
const editor = useSessionEditing(handleSaved)
const exportOpen = ref(false)
const onlyBook = computed(() => {
  if (filters.bookId === null) return null
  const book = books.value.get(filters.bookId)
  return book ? sessionBookFromTimeline(book) : null
})
/** The books of the newest days, back to the first one not loaded, for a session added without choosing its book first. */
const recentBooks = computed(() => {
  if (!editor.open.value) return []
  const ids = new Set<number>()
  const newest = calendar.value?.days ?? []
  for (let index = newest.length - 1; index >= 0 && ids.size < RECENT_BOOKS; index--) {
    const day = days.value.get(newest[index]!.day)
    if (!day) break
    for (const sitting of day.sittings) if (ids.size < RECENT_BOOKS) ids.add(sitting.bookId)
  }
  return [...ids].flatMap((id) => {
    const book = books.value.get(id)
    return book ? [sessionBookFromTimeline(book)] : []
  })
})

watch(editor.open, (isOpen) => {
  if (isOpen && editor.editing.value?.kind === 'add') timeline.loadNewest()
})

provideTimeline({
  timezone,
  today,
  oneBook: computed(() => filters.bookId !== null),
  filtered,
  bookOf: (id) => (id === null ? null : (books.value.get(id) ?? null)),
  isOpen: (key) => openKeys.value.has(key),
  toggle: handleToggle,
  showOnlyBook: (bookId) => handleFilters({ bookId, search: '' }),
  edit: editor.begin,
})

/** Fetches the list again behind the old one, and says so when that one had to stay. */
async function reload() {
  if (!(await timeline.refresh())) toast.error(t('readingTimeline.error.title'))
}

/** The list is fetched again behind the old one. A session that is on another day now is scrolled to. */
async function handleSaved(change: SessionEdit, startedAt: string | null) {
  toast.success(t(`readingTimeline.saved.${change.kind}`))
  await reload()
  if (!startedAt || error.value) return
  const day = localDay(startedAt, timezone.value)
  if (change.kind === 'edit' && localDay(change.session.startedAt, timezone.value) === day) return
  await nextTick()
  listView.value?.scrollToDay(day)
}

function handleAdd() {
  editor.begin({ kind: 'add', day: null })
}

function handleExport() {
  exportOpen.value = true
}

function handleToggle(key: string) {
  if (openKeys.value.delete(key)) return
  openKeys.value.add(key)
  const [day, part] = key.split('/')
  if (part === 'more' && day && !fullDays.value.has(day)) void openFullDay(key, day)
}

async function openFullDay(key: string, day: string) {
  const outcome = await timeline.loadFullDay(day)
  if (outcome === 'shown') return
  openKeys.value.delete(key)
  if (outcome === 'failed') toast.error(t('readingTimeline.day.failed'))
}

function handleFilters(patch: Partial<TimelineFilters>) {
  Object.assign(filters, patch)
}

function handleClear() {
  clear()
}

function handleRange(start: number, end: number) {
  timeline.ensureRange(start, end)
}

function handleCurrent(day: string) {
  currentDay.value = day
}

function handleJump(target: string) {
  listView.value?.scrollToDay(target)
}

function handleRetry() {
  void reload()
}

function handleDismissZone() {
  zoneDismissed.value = true
}

function handleZoneSaved() {
  void reload()
}

/** A new filter starts its list at the top; the page's own heading stays where it is. */
function returnToTop() {
  const shell = document.querySelector<HTMLElement>('.app-shell-scroll')
  if (!shell || !section.value) return
  const top = section.value.getBoundingClientRect().top - shell.getBoundingClientRect().top + shell.scrollTop
  if (shell.scrollTop > top) shell.scrollTo({ top, behavior: 'instant' })
}

watch(loading, async (busy) => {
  if (busy || error.value) return
  openKeys.value = new Set()
  currentDay.value = null
  await nextTick()
  const target = dayFromQuery(route.query)
  if (target && listView.value) {
    listView.value.scrollToDay(target)
    dropDay()
  } else returnToTop()
})

// A link can name another day while the page is already open.
watch(
  () => route.query.day,
  () => {
    const target = dayFromQuery(route.query)
    if (!target || loading.value || !listView.value) return
    listView.value.scrollToDay(target)
    dropDay()
  },
)
</script>

<template>
  <div class="flex w-full flex-col gap-4 pt-2 pb-4">
    <PageTitleRow class="shrink-0" :eyebrow="t('components.sidebar.zones.reading')" :title="t('readingTimeline.title')" :icon="CalendarDays">
      <template v-if="calendar" #actions>
        <div class="flex shrink-0 items-center gap-2">
          <button type="button" :class="HEADER_BUTTON" :aria-label="t('readingTimeline.export.title')" :disabled="!hasDays" @click="handleExport">
            <Download class="size-3.5" aria-hidden="true" /><span class="max-sm:hidden">{{ t('readingTimeline.export.title') }}</span>
          </button>
          <button type="button" :class="HEADER_BUTTON" :aria-label="t('readingSession.form.addTitle')" @click="handleAdd">
            <Plus class="size-3.5" aria-hidden="true" /><span class="max-sm:hidden">{{ t('readingSession.form.addTitle') }}</span>
          </button>
        </div>
      </template>
    </PageTitleRow>

    <TimelineZoneBar v-if="showZoneBar" :browser-zone="browserZone" @saved="handleZoneSaved" @dismiss="handleDismissZone" />

    <div class="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_21rem] xl:items-start">
      <section
        ref="section"
        class="order-2 min-w-0 rounded-xl border border-border bg-card xl:order-1"
        :aria-label="t('readingTimeline.listLabel')"
        :aria-busy="loading"
      >
        <TimelineToolbar v-model:search="filters.search" :filters="filters" :book-title="bookTitle" @change="handleFilters" />
        <p v-if="hiddenNote" class="border-b border-border px-4 py-[7px] text-[11.5px] leading-4 text-muted-foreground">{{ hiddenNote }}</p>
        <div class="px-2.5 pb-3 md:px-4 md:pb-3.5" :class="loading && calendar && 'opacity-60'">
          <TimelineMessage
            v-if="error"
            role="alert"
            :icon="TriangleAlert"
            :title="t('readingTimeline.error.title')"
            :body="t('readingTimeline.error.body')"
          >
            <button
              type="button"
              class="inline-flex h-[30px] items-center rounded-md border border-border px-3 text-[12.5px] font-semibold text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              @click="handleRetry"
            >
              {{ t('readingTimeline.retry') }}
            </button>
          </TimelineMessage>
          <div v-else-if="!calendar" class="grid gap-3.5 pt-[38px]" aria-hidden="true">
            <div v-for="group in 3" :key="group">
              <div class="h-[34px] rounded-lg bg-muted/60" />
              <div v-for="row in 3" :key="row" class="flex h-[62px] items-center gap-3 px-2.5 md:h-[50px]">
                <span class="h-3 w-12 rounded-sm bg-muted" /><span class="h-[39px] w-[26px] rounded-[3px] bg-muted" />
                <span class="grid flex-1 gap-2"><span class="h-3 w-2/5 rounded-sm bg-muted" /><span class="h-2.5 w-1/4 rounded-sm bg-muted" /></span>
                <span class="h-3 w-9 rounded-sm bg-muted" />
              </div>
            </div>
          </div>
          <TimelineMessage
            v-else-if="!hasDays && (filtered || loading)"
            :icon="Search"
            :title="t('readingTimeline.noMatch.title')"
            :body="t('readingTimeline.noMatch.body')"
          >
            <button
              type="button"
              class="inline-flex h-[30px] items-center rounded-md border border-border px-3 text-[12.5px] font-semibold text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              @click="handleClear"
            >
              {{ t('readingTimeline.noMatch.clear') }}
            </button>
          </TimelineMessage>
          <TimelineMessage
            v-else-if="!hasDays"
            :icon="CalendarDays"
            :title="t('readingTimeline.empty.title')"
            :body="`${t('readingTimeline.empty.body')} ${t('readingTimeline.empty.byHand')}`"
          >
            <Button size="sm" @click="handleAdd">{{ t('readingSession.form.addTitle') }}</Button>
          </TimelineMessage>
          <template v-else>
            <TimelineList
              ref="listView"
              :rows="rows"
              :days="days"
              :full-days="fullDays"
              :busy-days="busyDays"
              :day-failed="timeline.dayFailed"
              @range="handleRange"
              @current="handleCurrent"
              @retry="handleRetry"
            />
            <p class="my-1.5 text-center text-xs text-muted-foreground">
              {{ filters.order === 'newest' ? t('readingTimeline.end.newest') : t('readingTimeline.end.oldest') }}
            </p>
          </template>
        </div>
      </section>

      <div
        v-if="panel"
        class="order-1 min-w-0 xl:sticky xl:top-3 xl:order-2 xl:max-h-[calc(100svh-1.5rem)] xl:overflow-y-auto xl:[scrollbar-width:none]"
      >
        <TimelineYearPanel v-if="wide" v-bind="panel" @jump="handleJump" />
        <TimelineMonthPanel v-else v-bind="panel" @jump="handleJump" />
      </div>
    </div>

    <TimelineEditDialogs :editor="editor" :book="onlyBook" :recent="recentBooks" />
    <TimelineExportDialog v-model:open="exportOpen" :filters="request" :order="filters.order" :days="calendar?.days.length ?? 0" />
  </div>
</template>
