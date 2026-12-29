<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleCheck, CircleX, Download, Library as LibraryIcon } from '@lucide/vue'
import type { BookRequestItem, BookRequestStatus } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { formatPercent } from '@/i18n/formatters'
import { api } from '@/lib/api'
import { useBookRequestProgress } from '../composables/useBookRequestProgress'
import type { FollowedRequest } from '../followedRequest'
import { currentRequestProgress, requestPresentationStatus } from '../requestPipeline'

/** Where a book's request stands, in the place the Request button was. */
const props = defineProps<{ requests: FollowedRequest[] }>()
const emit = defineEmits<{ view: [requestId: number]; openBook: [bookId: number] }>()

const { t } = useI18n()
const { progressByRequest, onRequestsChanged } = useBookRequestProgress()
const details = shallowRef<Record<number, BookRequestItem>>({})

async function refresh() {
  const loaded = await Promise.all(props.requests.map(({ id }) => fetchRequest(id)))
  details.value = Object.fromEntries(loaded.filter((request) => request !== null).map((request) => [request.id, request]))
}

async function fetchRequest(id: number): Promise<BookRequestItem | null> {
  try {
    const response = await api(`/api/v1/book-requests/${id}`)
    return response.ok ? ((await response.json()) as BookRequestItem) : null
  } catch {
    return null
  }
}

onMounted(refresh)
watch(() => props.requests.map(({ id }) => id).join(), refresh)
onRequestsChanged(() => void refresh())

/** The order a request moves in. Of a pair, the half with the most still to happen speaks for both. */
const ORDER: BookRequestStatus[] = [
  'failed',
  'pending',
  'approved',
  'searching',
  'grabbed',
  'downloading',
  'importing',
  'needs_review',
  'rejected',
  'cancelled',
  'available',
]

const halves = computed(() =>
  props.requests
    .map((request) => {
      const detail = details.value[request.id]
      const live = progressByRequest.value[request.id] ?? null
      const status = detail ? requestPresentationStatus(detail, live) : request.status
      const percent =
        detail && status === 'downloading' ? (currentRequestProgress(detail, live)?.progressPercent ?? detail.download?.progressPercent) : null
      return { ...request, status, percent: percent == null ? null : Math.round(Math.max(0, Math.min(100, percent))) }
    })
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)),
)
const lead = computed(() => halves.value[0])

type Stage = 'requested' | 'onItsWay' | 'arrived' | 'stopped'
const stage = computed<Stage>(() => {
  switch (lead.value?.status) {
    case 'grabbed':
    case 'downloading':
    case 'importing':
    case 'needs_review':
      return 'onItsWay'
    case 'available':
      return 'arrived'
    case 'failed':
    case 'rejected':
    case 'cancelled':
      return 'stopped'
    default:
      return 'requested'
  }
})
const medium = computed(() => (props.requests.length > 1 ? 'both' : (props.requests[0]?.mediaKind ?? 'ebook')))
const title = computed(() => t(`bookRequests.requested.${stage.value}.${medium.value}`))

const LINES: Partial<Record<BookRequestStatus, string>> = {
  pending: 'bookRequests.outcome.awaitingApproval',
  approved: 'bookRequests.outcome.atStage.release',
  searching: 'bookRequests.outcome.atStage.release',
  importing: 'bookRequests.outcome.atStage.filed',
  needs_review: 'bookRequests.outcome.awaitingReview',
  failed: 'bookRequests.nextStep.needsRelease',
}
const line = computed(() => {
  const half = lead.value
  if (!half) return ''
  if (half.percent !== null) return t('bookRequests.requested.progress', { percent: formatPercent(half.percent / 100) })
  return t(LINES[half.status] ?? `bookRequests.status.${half.status}`)
})

const TONES: Record<Stage, string> = {
  requested: 'border-success/40 bg-success/10 [--tone:var(--success)]',
  onItsWay: 'border-info/40 bg-info/10 [--tone:var(--info)]',
  arrived: 'border-success/40 bg-success/10 [--tone:var(--success)]',
  stopped: 'border-destructive/40 bg-destructive/10 [--tone:var(--destructive)]',
}
const ICONS = { requested: CircleCheck, onItsWay: Download, arrived: LibraryIcon, stopped: CircleX }

/** Once the book is here the request is finished business, so the book takes the button and the request becomes a link. */
const arrivedBookId = computed(() => {
  if (stage.value !== 'arrived') return null
  return props.requests.map(({ id }) => details.value[id]?.matchedBookId ?? null).find((bookId) => bookId !== null) ?? null
})

function openBook() {
  if (arrivedBookId.value !== null) emit('openBook', arrivedBookId.value)
}
function view() {
  if (lead.value) emit('view', lead.value.id)
}
</script>

<template>
  <div
    class="flex flex-col gap-2.5 rounded-[14px] border py-[11px] ps-[13px] pe-[11px] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
    :class="TONES[stage]"
    data-testid="requested-card"
  >
    <div class="flex items-center gap-3">
      <component :is="ICONS[stage]" class="size-[22px] shrink-0 text-(--tone)" aria-hidden="true" />
      <div role="status" class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="text-sm leading-5 font-semibold">{{ title }}</span>
        <button
          v-if="arrivedBookId !== null"
          type="button"
          class="self-start rounded-sm text-[13px] leading-[18px] text-foreground underline decoration-muted-foreground underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
          @click="view"
        >
          {{ t('bookRequests.missingFormat.viewRequest') }}
        </button>
        <span v-else class="text-[13px] leading-[18px] text-muted-foreground">{{ line }}</span>
      </div>
      <Button v-if="arrivedBookId !== null" size="sm" class="text-[13px]" @click="openBook">{{ t('bookRequests.requested.openBook') }}</Button>
      <Button v-else variant="outline" size="sm" class="text-[13px]" @click="view">{{ t('bookRequests.missingFormat.viewRequest') }}</Button>
    </div>
    <div
      v-if="lead?.percent != null"
      role="progressbar"
      :aria-label="line"
      :aria-valuenow="lead.percent"
      aria-valuemin="0"
      aria-valuemax="100"
      class="h-1 overflow-hidden rounded-full bg-muted"
    >
      <div class="h-full bg-(--tone) transition-[width] motion-reduce:transition-none" :style="{ width: `${lead.percent}%` }" />
    </div>
  </div>
</template>
