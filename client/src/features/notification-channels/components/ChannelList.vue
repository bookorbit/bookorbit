<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BellRing, Info, Plus } from '@lucide/vue'
import type { SharedChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ChannelRow from './ChannelRow.vue'

const props = defineProps<{
  channels: readonly SharedChannel[]
  /** Whether this server can send to anything at all. */
  canAdd: boolean
  /** No more can be added. */
  full: boolean
  maxChannels: number
  /** Null when messages go out without a link. */
  linkBase: string | null
  switchingIds: ReadonlySet<number>
  testingIds: ReadonlySet<number>
}>()
const emit = defineEmits<{
  add: []
  edit: [channel: SharedChannel]
  test: [channel: SharedChannel]
  switch: [channel: SharedChannel, on: boolean]
}>()

const { t } = useI18n()

const open = computed(() => props.channels.filter(({ openToReaders }) => openToReaders))

const TILE_STYLE = { color: 'var(--pill-source-green)', backgroundColor: 'color-mix(in oklch, var(--pill-source-green) 16%, transparent)' }

function handleAdd() {
  emit('add')
}
function handleEdit(channel: SharedChannel) {
  emit('edit', channel)
}
function handleTest(channel: SharedChannel) {
  emit('test', channel)
}
function handleSwitch(channel: SharedChannel, on: boolean) {
  emit('switch', channel, on)
}
</script>

<template>
  <section aria-labelledby="shared-channels-heading">
    <div class="mb-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
      <h3 id="shared-channels-heading" class="text-xs font-semibold tracking-[0.05em] uppercase text-muted-foreground sm:whitespace-nowrap">
        {{ t('notificationChannels.list.title') }}
      </h3>
      <p class="order-3 min-w-0 basis-full text-[12.5px] text-muted-foreground sm:order-none sm:basis-auto">
        {{ full ? t('notificationChannels.list.full', { count: maxChannels }) : t('notificationChannels.list.hint') }}
      </p>
      <Button
        v-if="canAdd && channels.length > 0"
        size="sm"
        type="button"
        class="ms-auto h-7 gap-[5px] rounded-[7px] px-[9px] text-[13px] has-[>svg]:px-[9px]"
        :disabled="full"
        @click="handleAdd"
      >
        <Plus :size="14" aria-hidden="true" />{{ t('notificationChannels.list.add') }}
      </Button>
    </div>

    <div v-if="channels.length === 0" class="settings-empty-state flex flex-col items-center gap-1.5 py-9">
      <span class="inline-flex size-10 items-center justify-center rounded-[10px]" :style="TILE_STYLE" aria-hidden="true">
        <BellRing :size="19" />
      </span>
      <p class="mt-1 text-sm font-semibold text-foreground">{{ t('notificationChannels.list.emptyTitle') }}</p>
      <p class="max-w-[470px] text-[12.5px] leading-[1.55] text-muted-foreground">{{ t('notificationChannels.list.emptyBody') }}</p>
      <Button
        v-if="canAdd"
        size="sm"
        type="button"
        class="mt-2 h-7 gap-[5px] rounded-[7px] px-[9px] text-[13px] has-[>svg]:px-[9px]"
        @click="handleAdd"
      >
        <Plus :size="14" aria-hidden="true" />{{ t('notificationChannels.list.add') }}
      </Button>
    </div>

    <div v-else class="settings-card @container">
      <!-- The outer columns hold the padding of the rows, which share these columns so that all lines agree. -->
      <div
        class="@4xl:grid @4xl:grid-cols-[52px_minmax(0,1fr)_fit-content(260px)_minmax(0,176px)_minmax(188px,max-content)] @4xl:gap-x-4"
        data-testid="channel-table"
      >
        <div
          class="hidden h-9 items-center bg-foreground/[0.03] px-4 text-[11.5px] font-semibold tracking-[0.07em] uppercase text-muted-foreground @4xl:col-span-full @4xl:grid @4xl:grid-cols-subgrid"
          aria-hidden="true"
        >
          <span class="col-start-2">{{ t('notificationChannels.list.columns.channel') }}</span>
          <span>{{ t('notificationChannels.list.columns.sends') }}</span>
          <span>{{ t('notificationChannels.list.columns.lastMessage') }}</span>
        </div>
        <ul class="divide-y divide-border border-border @4xl:col-span-full @4xl:grid @4xl:grid-cols-subgrid @4xl:border-t">
          <ChannelRow
            v-for="channel in channels"
            :key="channel.id"
            :channel="channel"
            :switching="switchingIds.has(channel.id)"
            :testing="testingIds.has(channel.id)"
            @edit="handleEdit"
            @test="handleTest"
            @switch="handleSwitch"
          />
        </ul>
      </div>
    </div>

    <p v-if="channels.length > 0" class="mt-3 flex items-start gap-[9px] text-[12.5px] leading-[1.7] text-muted-foreground">
      <Info :size="14" class="mt-[3.5px] shrink-0 text-primary" aria-hidden="true" />
      <span class="min-w-0 [overflow-wrap:anywhere]">
        {{ t('notificationChannels.list.readers') }}
        <template v-for="channel in open" :key="channel.id">
          {{ ' ' }}
          <i18n-t :keypath="`notificationChannels.services.${channel.service}.mayUse`" tag="span" scope="global">
            <template #name
              ><b class="font-semibold text-foreground">{{ channel.name }}</b></template
            >
          </i18n-t>
        </template>
      </span>
    </p>
    <p v-if="linkBase === null && channels.length > 0" class="mt-3 flex items-start gap-[9px] text-[12.5px] leading-[1.7] text-muted-foreground">
      <Info :size="14" class="mt-[3.5px] shrink-0 text-primary" aria-hidden="true" />
      <span class="min-w-0">{{ t('notificationChannels.list.noLinks') }}</span>
    </p>
  </section>
</template>
