<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowRight, Check, Merge, Pencil, Plus, RotateCcw, Trash2, X } from '@lucide/vue'
import type { ReadingAttempt, ReadingAttemptOutcome, SaveCawpileRequest } from '@bookorbit/types'
import { READING_ATTEMPT_OUTCOMES } from '@bookorbit/types'
import { formatDate } from '@/i18n/formatters'
import type { ReadingAttemptDraft } from '@/features/book/composables/useReadingAttempts'
import { useCawpileSetting } from '@/features/book/composables/useCawpileSetting'
import type { CawpilePersist } from '@/features/book/lib/cawpile'
import { compareReadingOrder } from '@/features/book/lib/reading-attempt-order'
import CawpileRatingControl from '@/features/book/components/cawpile/CawpileRatingControl.vue'
import HistoryStars from '@/features/reading-history/components/HistoryStars.vue'

const props = defineProps<{
  attempts: ReadingAttempt[]
  loading: boolean
  saving: boolean
  error: string | null
  canManage: boolean
  bookId: number
  persistCawpile?: (attemptId: number, request: SaveCawpileRequest | null) => Promise<boolean>
  /** Reads whose stars or CAWPILE scores are being saved; their stars and chip wait together. */
  ratingBusyIds?: ReadonlySet<number>
}>()

const emit = defineEmits<{
  save: [draft: ReadingAttemptDraft, attemptId: number | null]
  startReread: [resetProgress: boolean]
  remove: [attemptId: number]
  merge: [attemptId: number, previousAttemptId: number]
  rate: [attemptId: number, rating: number | null]
}>()

const { t } = useI18n()
const { enabled: cawpileEnabled } = useCawpileSetting()

const addOpen = ref(false)
const rereadOpen = ref(false)
const editingId = ref<number | null>(null)
const confirmDeleteId = ref<number | null>(null)
const mergingId = ref<number | null>(null)
const resetProgress = ref(true)
const draft = ref<{ startedOn: string; endedOn: string; outcome: ReadingAttemptOutcome }>({ startedOn: '', endedOn: '', outcome: 'completed' })
const localError = ref<string | null>(null)

/** Oldest first, so "attempt 2" means the second one the reader started. */
const ordinalById = computed(() => {
  const ordered = [...props.attempts].sort(compareReadingOrder)
  return new Map(ordered.map((attempt, index) => [attempt.id, index + 1]))
})

/** Newest first: the attempt in progress is the one worth seeing without scrolling. */
const ordered = computed(() => [...props.attempts].sort((left, right) => compareReadingOrder(right, left)))

const previousById = computed(() => new Map(ordered.value.slice(0, -1).map((attempt, index) => [attempt.id, ordered.value[index + 1]!])))

/** The pair waiting to be confirmed, gone as soon as the list no longer holds it. */
const merging = computed(() => {
  const previous = mergingId.value === null ? undefined : previousById.value.get(mergingId.value)
  if (!previous) return null
  return {
    attemptId: mergingId.value!,
    previousId: previous.id,
    ordinals: { later: ordinalById.value.get(mergingId.value!), earlier: ordinalById.value.get(previous.id) },
  }
})

const outcomeOptions = computed(() =>
  READING_ATTEMPT_OUTCOMES.map((outcome) => ({ value: outcome, label: t(`book.detail.readingLog.attempts.outcome.${outcome}`) })),
)

function outcomeLabel(attempt: ReadingAttempt): string {
  return attempt.outcome ? t(`book.detail.readingLog.attempts.outcome.${attempt.outcome}`) : t('book.detail.readingLog.attempts.outcome.inProgress')
}

function outcomeColor(attempt: ReadingAttempt): string {
  if (attempt.outcome === 'completed') return 'var(--pill-success)'
  if (attempt.outcome === 'abandoned') return 'var(--pill-warning)'
  if (attempt.outcome === 'skimmed') return 'var(--pill-kobo)'
  return 'var(--primary)'
}

function displayDate(value: string | null): string {
  if (!value) return ''
  const [year, month, day] = value.split('-').map(Number)
  return formatDate(new Date(year!, month! - 1, day!), { year: 'numeric', month: 'short', day: 'numeric' })
}

function spanLabel(attempt: ReadingAttempt): string {
  if (attempt.startedOn && attempt.endedOn)
    return t('book.detail.readingLog.attempts.spanRange', { from: displayDate(attempt.startedOn), to: displayDate(attempt.endedOn) })
  if (attempt.startedOn) return t('book.detail.readingLog.attempts.spanSince', { from: displayDate(attempt.startedOn) })
  if (attempt.endedOn) return t('book.detail.readingLog.attempts.spanEnded', { to: displayDate(attempt.endedOn) })
  return t('book.detail.readingLog.attempts.spanUnknown')
}

function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) return t('book.detail.readingLog.vitals.durationHm', { hours, minutes })
  if (minutes > 0) return t('book.detail.readingLog.vitals.durationM', { minutes })
  return t('book.detail.readingLog.vitals.durationS', { seconds: Math.floor(seconds) })
}

function resetDraft() {
  draft.value = { startedOn: '', endedOn: '', outcome: 'completed' }
  editingId.value = null
  mergingId.value = null
  localError.value = null
}

function handleToggleAdd() {
  resetDraft()
  rereadOpen.value = false
  addOpen.value = !addOpen.value
}

function handleToggleReread() {
  addOpen.value = false
  resetDraft()
  rereadOpen.value = !rereadOpen.value
}

function handleEdit(attempt: ReadingAttempt) {
  addOpen.value = false
  rereadOpen.value = false
  confirmDeleteId.value = null
  mergingId.value = null
  editingId.value = attempt.id
  draft.value = { startedOn: attempt.startedOn ?? '', endedOn: attempt.endedOn ?? '', outcome: attempt.outcome ?? 'completed' }
  localError.value = null
}

function handleCancelEdit() {
  resetDraft()
  addOpen.value = false
}

function handleSubmit() {
  if (props.saving) return
  if (draft.value.startedOn && draft.value.endedOn && draft.value.endedOn < draft.value.startedOn) {
    localError.value = t('book.detail.readingLog.attempts.endBeforeStart')
    return
  }
  localError.value = null
  emit('save', { startedOn: draft.value.startedOn || null, endedOn: draft.value.endedOn || null, outcome: draft.value.outcome }, editingId.value)
  addOpen.value = false
  editingId.value = null
}

function handleStartReread() {
  if (props.saving) return
  emit('startReread', resetProgress.value)
  rereadOpen.value = false
}

function handleDeleteClick(attempt: ReadingAttempt) {
  if (confirmDeleteId.value === attempt.id) {
    emit('remove', attempt.id)
    confirmDeleteId.value = null
    return
  }
  confirmDeleteId.value = attempt.id
}

function handleMergeClick(attempt: ReadingAttempt) {
  resetDraft()
  addOpen.value = false
  rereadOpen.value = false
  confirmDeleteId.value = null
  mergingId.value = attempt.id
}

function handleCancelMerge() {
  mergingId.value = null
}

function handleConfirmMerge() {
  if (props.saving || !merging.value) return
  emit('merge', merging.value.attemptId, merging.value.previousId)
  mergingId.value = null
}

function handleRate(attempt: ReadingAttempt, rating: number | null) {
  emit('rate', attempt.id, rating)
}

// One stable function per read, so a row's chip is not handed a new prop on every render.
const cawpilePersists = new Map<number, CawpilePersist>()
function cawpilePersistFor(attemptId: number): CawpilePersist {
  let persist = cawpilePersists.get(attemptId)
  if (!persist) {
    persist = (request) => props.persistCawpile?.(attemptId, request) ?? Promise.resolve(false)
    cawpilePersists.set(attemptId, persist)
  }
  return persist
}

function isRatingBusy(attemptId: number): boolean {
  return props.ratingBusyIds?.has(attemptId) ?? false
}

const historyRoute = computed(() => ({ name: 'reading-history', query: { book: String(props.bookId), year: 'all' } }))
const hasFinished = computed(() => props.attempts.some((attempt) => attempt.outcome !== null))

function handleCancelDelete() {
  confirmDeleteId.value = null
}

/** The empty stage offers "record a past reading" before this card is on screen. */
function openAddForm() {
  resetDraft()
  rereadOpen.value = false
  addOpen.value = true
}

defineExpose({ openAddForm })
</script>

<template>
  <section
    class="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card"
    :aria-label="t('book.detail.readingLog.attempts.title')"
  >
    <header class="flex flex-none items-center gap-2 border-b border-border px-3 py-2">
      <h2 class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{{ t('book.detail.readingLog.attempts.title') }}</h2>
      <p class="text-[11px] text-muted-foreground">{{ attempts.length > 0 ? attempts.length : t('book.detail.readingLog.attempts.none') }}</p>
      <div class="ml-auto flex items-center gap-1.5">
        <button
          class="inline-flex size-6 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          :title="t('book.detail.readingLog.attempts.addPast')"
          :aria-label="t('book.detail.readingLog.attempts.addPast')"
          @click="handleToggleAdd"
        >
          <Plus class="size-3" />
        </button>
        <button
          v-if="canManage"
          class="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="handleToggleReread"
        >
          <RotateCcw class="size-3" />
          {{ t('book.detail.readingLog.attempts.reread') }}
        </button>
      </div>
    </header>

    <p v-if="error || localError" role="alert" class="flex-none px-3 pt-2 text-[11px] text-destructive">{{ localError ?? error }}</p>

    <div v-if="rereadOpen" class="flex-none border-b border-border bg-muted/40 px-3 py-2.5">
      <p class="text-xs font-medium text-foreground">{{ t('book.detail.readingLog.attempts.rereadPrompt') }}</p>
      <label class="mt-2 flex items-start gap-2 text-[11px] leading-snug text-muted-foreground">
        <input v-model="resetProgress" type="checkbox" class="mt-0.5 size-3.5 shrink-0 rounded-xs border-input" />
        {{ t('book.detail.readingLog.attempts.rereadResetProgress') }}
      </label>
      <div class="mt-2.5 flex gap-2">
        <button
          class="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          :disabled="saving"
          @click="handleStartReread"
        >
          {{ t('book.detail.readingLog.attempts.rereadConfirm') }}
        </button>
        <button
          class="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="handleToggleReread"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>

    <div v-if="merging" class="flex-none border-b border-border bg-muted/40 px-3 py-2.5" data-test="attempt-merge">
      <p class="text-xs font-medium text-foreground">{{ t('book.detail.readingLog.attempts.mergePrompt', merging.ordinals) }}</p>
      <p class="mt-1 text-[11px] leading-snug text-muted-foreground">{{ t('book.detail.readingLog.attempts.mergeHint', merging.ordinals) }}</p>
      <div class="mt-2.5 flex gap-2">
        <button
          class="inline-flex h-7 items-center rounded-md bg-primary px-2.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          :disabled="saving"
          @click="handleConfirmMerge"
        >
          {{ t('book.detail.readingLog.attempts.mergeConfirm') }}
        </button>
        <button
          class="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="handleCancelMerge"
        >
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>

    <div v-if="addOpen || editingId !== null" class="flex-none border-b border-border bg-muted/40 px-3 py-2.5">
      <div class="grid gap-2 sm:grid-cols-3">
        <label class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {{ t('book.detail.readingLog.attempts.fieldStarted') }}
          <input
            v-model="draft.startedOn"
            type="date"
            class="mt-1 h-7 w-full rounded-md border border-input bg-background px-1.5 text-xs font-normal normal-case tracking-normal text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </label>
        <label class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {{ t('book.detail.readingLog.attempts.fieldEnded') }}
          <input
            v-model="draft.endedOn"
            type="date"
            class="mt-1 h-7 w-full rounded-md border border-input bg-background px-1.5 text-xs font-normal normal-case tracking-normal text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </label>
        <label class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {{ t('book.detail.readingLog.attempts.fieldOutcome') }}
          <select
            v-model="draft.outcome"
            class="mt-1 h-7 w-full rounded-md border border-input bg-background px-1.5 text-xs font-normal normal-case tracking-normal text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option v-for="option in outcomeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
      </div>
      <div class="mt-2.5 flex gap-2">
        <button
          class="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          :disabled="saving"
          @click="handleSubmit"
        >
          <Check class="size-3" />
          {{ t('common.save') }}
        </button>
        <button
          class="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="handleCancelEdit"
        >
          <X class="size-3" />
          {{ t('common.cancel') }}
        </button>
      </div>
    </div>

    <div v-if="ordered.length === 0 && loading" class="flex flex-1 flex-col gap-2 px-3 py-3" aria-hidden="true">
      <div v-for="row in 3" :key="row" class="h-8 rounded-xs bg-muted animate-shimmer" />
    </div>

    <div v-else-if="ordered.length === 0" class="flex flex-1 flex-col items-center justify-center gap-1.5 px-4 py-6 text-center">
      <p class="text-[13px] font-medium text-foreground">{{ t('book.detail.readingLog.attempts.empty') }}</p>
      <p class="max-w-[32ch] text-xs leading-relaxed text-muted-foreground">{{ t('book.detail.readingLog.attempts.emptyHint') }}</p>
    </div>

    <ol v-if="ordered.length > 0" class="min-h-0 flex-1 overflow-y-auto px-3 py-1.5">
      <li v-for="(attempt, index) in ordered" :key="attempt.id" class="group grid grid-cols-[0.875rem_minmax(0,1fr)] gap-x-2 py-1.5">
        <span class="relative flex justify-center">
          <span
            class="absolute left-1/2 w-px -translate-x-1/2 bg-border"
            :class="[index === 0 ? 'top-2.5' : 'top-0', index === ordered.length - 1 ? 'bottom-[calc(100%-0.625rem)]' : 'bottom-0']"
            aria-hidden="true"
          />
          <span class="relative mt-1 size-2.5 rounded-full ring-2 ring-card" :style="{ backgroundColor: outcomeColor(attempt) }" aria-hidden="true" />
        </span>
        <div class="min-w-0">
          <!-- The actions appear over the origin badge, so they take no room from the title while hidden. Touch has no hover: there they stay. -->
          <div class="group/title relative flex items-center gap-x-2 gap-y-0.5 [@media(hover:none)]:flex-wrap">
            <span class="text-[11.5px] font-semibold" :style="{ color: outcomeColor(attempt) }">
              {{ t('book.detail.readingLog.attempts.ordinal', { index: ordinalById.get(attempt.id) }) }} · {{ outcomeLabel(attempt) }}
            </span>
            <span
              class="inline-flex h-4 items-center rounded-xs border border-border px-1 text-[9px] font-medium uppercase tracking-wider text-muted-foreground transition-opacity group-hover:opacity-0 [@media(hover:hover)]:group-focus-within/title:opacity-0"
            >
              {{ attempt.origin }}
            </span>
            <span
              class="absolute inset-y-0 end-0 flex items-center gap-0.5 bg-card ps-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:ms-auto [@media(hover:none)]:ps-0 [@media(hover:none)]:opacity-100"
            >
              <button
                class="inline-flex size-5 items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                :aria-label="t('book.detail.readingLog.attempts.editAria')"
                @click="handleEdit(attempt)"
              >
                <Pencil class="size-3" />
              </button>
              <button
                v-if="previousById.has(attempt.id)"
                class="inline-flex size-5 items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                :title="t('book.detail.readingLog.attempts.mergeAria')"
                :aria-label="t('book.detail.readingLog.attempts.mergeAria')"
                @click="handleMergeClick(attempt)"
              >
                <Merge class="size-3" />
              </button>
              <template v-if="canManage">
                <button
                  v-if="confirmDeleteId === attempt.id"
                  class="inline-flex size-5 items-center justify-center rounded-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  :aria-label="t('book.detail.readingLog.attempts.cancelDeleteAria')"
                  @click="handleCancelDelete"
                >
                  <X class="size-3" />
                </button>
                <button
                  class="inline-flex size-5 items-center justify-center rounded-xs transition-colors"
                  :class="
                    confirmDeleteId === attempt.id
                      ? 'bg-destructive/15 text-destructive ring-1 ring-destructive/40'
                      : 'text-muted-foreground hover:bg-muted hover:text-destructive'
                  "
                  :aria-label="
                    confirmDeleteId === attempt.id
                      ? t('book.detail.readingLog.attempts.confirmDeleteAria')
                      : t('book.detail.readingLog.attempts.deleteAria')
                  "
                  @click="handleDeleteClick(attempt)"
                >
                  <Trash2 class="size-3" />
                </button>
              </template>
            </span>
          </div>
          <p class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
            <span>{{ spanLabel(attempt) }}</span>
            <template v-if="attempt.totalSessions > 0">
              <span aria-hidden="true">·</span>
              <span>{{ t('book.detail.readingLog.attempts.sessionCount', { count: attempt.totalSessions }, attempt.totalSessions) }}</span>
              <span aria-hidden="true">·</span>
              <span class="font-medium text-foreground">{{ formatDuration(attempt.totalSeconds) }}</span>
            </template>
          </p>
          <div
            v-if="attempt.outcome && cawpileEnabled && persistCawpile"
            class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1"
            data-test="attempt-rating-line"
          >
            <HistoryStars
              interactive
              :rating="attempt.ratingExact ?? attempt.rating"
              :size="11"
              :busy="isRatingBusy(attempt.id)"
              @rate="handleRate(attempt, $event)"
            />
            <CawpileRatingControl
              size="sm"
              :cawpile="attempt.cawpile"
              :stars="attempt.ratingExact ?? attempt.rating"
              :disabled="isRatingBusy(attempt.id)"
              :persist="cawpilePersistFor(attempt.id)"
            />
          </div>
          <HistoryStars
            v-else-if="attempt.outcome"
            class="mt-1"
            interactive
            :rating="attempt.ratingExact ?? attempt.rating"
            :size="11"
            @rate="handleRate(attempt, $event)"
          />
        </div>
      </li>
    </ol>
    <RouterLink
      v-if="hasFinished"
      :to="historyRoute"
      class="mx-3 mb-2 flex flex-none items-center gap-1 border-t border-border pt-2 text-[11.5px] font-semibold text-primary hover:underline"
    >
      {{ t('readingHistory.links.bookReads') }}<ArrowRight class="size-3" aria-hidden="true" />
    </RouterLink>
  </section>
</template>
