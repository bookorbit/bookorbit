<script setup lang="ts">
import { computed, nextTick, onBeforeUpdate, onUpdated, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Inbox, X } from '@lucide/vue'
import type { ChannelDelivery, ChannelDeliveryCounts, ChannelDeliveryFilter, SharedChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import { PAGE_SIZE } from '../composables/useChannelDeliveries'
import { useSteadyList } from '../composables/useSteadyList'
import ChannelLogRow from './ChannelLogRow.vue'
import ChannelStatusPill from './ChannelStatusPill.vue'

const props = defineProps<{
  deliveries: readonly ChannelDelivery[]
  channels: readonly SharedChannel[]
  filter: ChannelDeliveryFilter
  counts: ChannelDeliveryCounts
  total: number
  /** Only the messages of this one. */
  onlyChannelId: number | null
  hasMore: boolean
  /** Another list was asked for, and nothing of it is there yet. */
  loading: boolean
  loadingMore: boolean
  /** Why the list could not be read, or not be brought up to date. */
  error: string | null
  /** Why the next page could not be read. */
  moreError: string | null
  resendingIds: ReadonlySet<string>
}>()
const emit = defineEmits<{
  filter: [filter: ChannelDeliveryFilter]
  showAll: []
  loadMore: []
  retry: []
  resend: [delivery: ChannelDelivery]
  openChannel: [channel: SharedChannel]
}>()

const { t } = useI18n()

/** As wide as a pill here can get, so that the columns stay where they are when one appears. */
const WIDEST_TIME = '2026-12-30T22:58:00'

const filters = computed(() => [
  { value: 'all' as const, label: t('notificationChannels.log.all'), count: props.counts.all },
  { value: 'problems' as const, label: t('notificationChannels.log.problems'), count: props.counts.problems },
  { value: 'waiting' as const, label: t('notificationChannels.log.waiting'), count: props.counts.waiting },
])
const nothingSent = computed(
  () => props.filter === 'all' && props.onlyChannelId === null && props.total === 0 && !props.loading && props.error === null,
)
const channelById = computed(() => new Map(props.channels.map((channel) => [channel.id, channel])))
const onlyChannel = computed(() => (props.onlyChannelId === null ? null : (channelById.value.get(props.onlyChannelId) ?? null)))

const root = useTemplateRef<HTMLElement>('root')
const table = useTemplateRef<HTMLElement>('table')
const list = useTemplateRef<HTMLElement>('list')
const counter = useTemplateRef<HTMLElement>('counter')
useSteadyList(list)

/** The table keeps its height until the other list is there, or the page would jump twice. */
const heldHeight = ref(0)
watch(
  () => props.loading,
  (loading) => (heldHeight.value = loading ? (table.value?.offsetHeight ?? 0) : 0),
)

// "Resend" goes with the message that was sent, and "Load more" with the last page. The focus stays near them.
let focused: { element: Element; row: string | null } | null = null
onBeforeUpdate(() => {
  const element = document.activeElement
  focused =
    element && root.value?.contains(element) ? { element, row: element.closest<HTMLElement>('li[data-testid]')?.dataset.testid ?? null } : null
})
onUpdated(() => {
  if (!focused || focused.element.isConnected) return
  const inRow = focused.row && list.value?.querySelector<HTMLElement>(`[data-testid="${focused.row}"] [data-row-menu]`)
  const next = inRow || (focused.row === null && counter.value) || root.value?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (next) void nextTick(() => next.focus())
  focused = null
})

function handleFilter(value: ChannelDeliveryFilter) {
  emit('filter', value)
}
function handleShowAll() {
  emit('showAll')
}
function handleLoadMore() {
  if (!props.loadingMore) emit('loadMore')
}
function handleRetry() {
  emit('retry')
}
function handleResend(delivery: ChannelDelivery) {
  emit('resend', delivery)
}
function handleOpenChannel(delivery: ChannelDelivery) {
  const channel = channelById.value.get(delivery.channelId)
  if (channel) emit('openChannel', channel)
}
</script>

<template>
  <div v-if="nothingSent" class="settings-empty-state flex flex-col items-center gap-1.5 py-9">
    <span class="inline-flex size-10 items-center justify-center rounded-[10px] bg-foreground/8 text-muted-foreground" aria-hidden="true">
      <Inbox :size="19" />
    </span>
    <p class="mt-1 text-sm font-semibold text-foreground">{{ t('notificationChannels.log.emptyTitle') }}</p>
    <p class="max-w-[440px] text-[12.5px] leading-[1.55] text-muted-foreground">{{ t('notificationChannels.log.emptyBody') }}</p>
  </div>

  <div v-else ref="root">
    <div class="mb-3 flex flex-wrap items-center gap-2">
      <div
        role="group"
        :aria-label="t('notificationChannels.log.filterLabel')"
        class="inline-flex h-9 max-w-full items-center gap-0.5 overflow-x-auto rounded-[9px] border border-border bg-background/45 p-[3px] scrollbar-none"
      >
        <button
          v-for="option in filters"
          :key="option.value"
          type="button"
          class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] px-2.5 text-[13.5px] font-medium whitespace-nowrap text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :class="filter === option.value ? 'bg-sidebar-accent shadow-xs' : 'hover:bg-foreground/5'"
          :aria-pressed="filter === option.value"
          @click="handleFilter(option.value)"
        >
          {{ option.label }}
          <span
            class="rounded-[5px] px-[5px] text-[11.5px] leading-[17px] tabular-nums"
            :class="filter === option.value ? 'bg-primary/15 text-primary' : 'bg-foreground/8 text-muted-foreground'"
          >
            {{ formatNumber(option.count) }}
          </span>
        </button>
      </div>
      <button
        v-if="onlyChannel"
        type="button"
        class="inline-flex min-h-[30px] max-w-full items-center gap-1.5 rounded-full border border-primary/55 bg-primary/10 px-[11px] text-start text-[13px] font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="`${t('notificationChannels.log.onlyChannel', { name: onlyChannel.name })}. ${t('notificationChannels.log.showAllChannels')}`"
        :title="t('notificationChannels.log.showAllChannels')"
        @click="handleShowAll"
      >
        <span class="truncate">{{ t('notificationChannels.log.onlyChannel', { name: onlyChannel.name }) }}</span>
        <X :size="13" class="shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      <p class="ms-auto hidden text-[12.5px] text-muted-foreground sm:block">{{ t('notificationChannels.log.hint') }}</p>
    </div>

    <div v-if="error" role="alert" class="settings-error-state mb-3 flex flex-wrap items-center gap-3">
      {{ error }}
      <Button size="sm" variant="outline" type="button" @click="handleRetry">{{ t('common.retry') }}</Button>
    </div>

    <div v-if="deliveries.length > 0 || !error" ref="table" class="settings-card @container" :style="{ minHeight: `${heldHeight}px` }">
      <!-- The outer columns hold the padding of the rows, which share these columns so that all lines agree. -->
      <div
        class="@4xl:grid @4xl:grid-cols-[32px_minmax(0,1.35fr)_minmax(0,0.85fr)_minmax(132px,max-content)_minmax(0,170px)_minmax(0,92px)_minmax(88px,max-content)] @4xl:gap-x-4"
      >
        <div
          class="hidden h-9 items-center overflow-hidden bg-foreground/[0.03] px-4 text-[11.5px] font-semibold tracking-[0.07em] uppercase text-muted-foreground @4xl:col-span-full @4xl:grid @4xl:grid-cols-subgrid"
          aria-hidden="true"
        >
          <span class="col-start-2">{{ t('notificationChannels.log.columns.message') }}</span>
          <span>{{ t('notificationChannels.log.columns.channel') }}</span>
          <span class="flex flex-col">
            {{ t('notificationChannels.log.columns.status') }}
            <span class="invisible h-0 tracking-normal normal-case"><ChannelStatusPill state="retrying" :next-attempt-at="WIDEST_TIME" /></span>
          </span>
          <span>{{ t('notificationChannels.log.columns.answer') }}</span>
          <span>{{ t('notificationChannels.log.columns.when') }}</span>
          <span class="invisible me-[34px] border px-2 text-xs tracking-normal whitespace-nowrap normal-case">{{
            t('notificationChannels.log.resend')
          }}</span>
        </div>
        <p
          v-if="loading"
          role="status"
          class="animate-in fade-in border-border fill-mode-both px-5 py-10 text-center text-sm text-muted-foreground delay-300 @4xl:col-span-full @4xl:border-t"
        >
          {{ t('common.loading') }}
        </p>
        <p
          v-else-if="deliveries.length === 0"
          class="border-border px-5 py-10 text-center text-sm text-muted-foreground @4xl:col-span-full @4xl:border-t"
        >
          {{ t('notificationChannels.log.emptyFilter') }}
        </p>
        <ul
          v-else
          ref="list"
          class="divide-y divide-border border-border [overflow-anchor:none] @4xl:col-span-full @4xl:grid @4xl:grid-cols-subgrid @4xl:border-t"
        >
          <ChannelLogRow
            v-for="delivery in deliveries"
            :key="delivery.id"
            :delivery="delivery"
            :channel="channelById.get(delivery.channelId) ?? null"
            :busy="resendingIds.has(delivery.id)"
            @resend="handleResend"
            @open-channel="handleOpenChannel"
          />
        </ul>
      </div>
      <div
        v-if="deliveries.length > 0 && (hasMore || deliveries.length > PAGE_SIZE)"
        class="flex min-h-[53px] flex-wrap items-center justify-center gap-x-2.5 gap-y-2 border-t border-border px-3 py-3 text-[12.5px] text-muted-foreground"
      >
        <span v-if="moreError" role="alert" class="text-destructive">{{ moreError }}</span>
        <span v-else ref="counter" role="status" tabindex="-1" class="rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">{{
          t('notificationChannels.log.showing', { shown: formatNumber(deliveries.length), total: formatNumber(total) })
        }}</span>
        <Button
          v-if="hasMore"
          variant="outline"
          size="sm"
          type="button"
          class="h-7 rounded-[7px] px-[9px] text-[13px] aria-disabled:cursor-default aria-disabled:opacity-50"
          :aria-disabled="loadingMore"
          @click="handleLoadMore"
          >{{ moreError ? t('common.retry') : t('notificationChannels.log.loadMore') }}</Button
        >
      </div>
    </div>
  </div>
</template>
