<script setup lang="ts">
import { computed, onMounted, useTemplateRef, watch, type ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { ChannelDelivery, ChannelDeliveryFilter, SharedChannel, SharedChannelList } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { useRouteTab } from '@/composables/useRouteTab'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import SettingsTabs from '@/features/settings/components/SettingsTabs.vue'
import { errorMessage } from '@/lib/api-json'
import { sharedChannelsApi } from '../api/shared-channels'
import { useChannelDeliveries } from '../composables/useChannelDeliveries'
import { useChannelList } from '../composables/useChannelList'
import { useChannelPage } from '../composables/useChannelPage'
import { sharedChoices } from '../lib/channel-choices'
import { SHARED_EVENT_SCOPE } from '../lib/channel-events'
import { normalizeChannelTab, type ChannelTab } from '../lib/channel-tabs'
import { isGone } from '../lib/is-gone'
import ChannelAttentionBand from './ChannelAttentionBand.vue'
import ChannelList from './ChannelList.vue'
import ChannelLog from './ChannelLog.vue'
import ChannelSheet from './ChannelSheet.vue'

const { t } = useI18n()
const { isSuperuser } = usePermissions()
const { libraries, loaded: librariesLoaded, fetchLibraries } = useLibraries()
const shared = useChannelList<SharedChannel, SharedChannelList>(sharedChannelsApi)
const { channels, services, linkBase, maxChannels, paused, isFull, loading, error, switchingIds, testingIds } = shared
const log = useChannelDeliveries(sharedChannelsApi)

const sheet = useTemplateRef<{ add: () => void; edit: (channel: SharedChannel) => Promise<void> }>('sheet')
const tabBar = useTemplateRef<ComponentPublicInstance>('tabBar')
const choices = computed(() => sharedChoices(services.value))
/** Until they are known there is no limit here, and the server names them itself. */
const scope = computed(() => ({
  ...SHARED_EVENT_SCOPE,
  libraryIds: isSuperuser.value || !librariesLoaded.value ? null : libraries.value.map(({ id }) => id),
}))

const tabs = computed<{ id: ChannelTab; label: string; count?: number }[]>(() => [
  { id: 'channels', label: t('notificationChannels.tabs.channels'), count: channels.value.length },
  { id: 'log', label: t('notificationChannels.tabs.log') },
])
const { activeTab, selectTab } = useRouteTab<ChannelTab>({
  routeName: 'settings-admin-notification-channels',
  normalize: normalizeChannelTab,
  availableTabs: ['channels', 'log'],
  fallback: 'channels',
})

const { announcement, refreshAll, refreshSoon, handleSwitch, handleTest, handleSaved, handleDeleted, handleGone } = useChannelPage<
  SharedChannel,
  SharedChannelList
>(shared, {
  refreshRest: () => (activeTab.value === 'log' ? log.refresh() : undefined),
  forgotten: ({ id }) => void log.forgetChannel(id),
})

onMounted(() => {
  void shared.load()
  if (!isSuperuser.value) void fetchLibraries()
})
watch(
  activeTab,
  (tab) => {
    if (tab === 'log') {
      if (!log.loading.value) void (log.loaded.value ? log.refresh() : log.load())
    } else if (!loading.value) void shared.refresh()
  },
  { immediate: true },
)

function handleAdd() {
  sheet.value?.add()
}
function handleEdit(channel: SharedChannel) {
  void sheet.value?.edit(channel)
}

/** What opened the sheet may be gone: its channel was deleted, or it was the first one and the empty page went away. */
function handleClosed() {
  if (document.activeElement === document.body) tabBar.value?.$el.querySelector('[aria-selected="true"]')?.focus()
}

function handleFilter(filter: ChannelDeliveryFilter) {
  void log.show(filter)
}
function handleShowAll() {
  void log.showChannel(null)
}
function handleOpenLog(channel: SharedChannel) {
  void log.showChannel(channel.id)
  if (activeTab.value !== 'log') selectTab('log')
}
async function handleResend(delivery: ChannelDelivery) {
  try {
    await log.resend(delivery)
    toast.success(t('notificationChannels.log.resent'))
    refreshSoon()
  } catch (reason) {
    if (isGone(reason)) void refreshAll()
    toast.error(isGone(reason) ? t('notificationChannels.failures.messageGone') : errorMessage(reason, 'notificationChannels.failures.resend'))
  }
}
function handleRetry() {
  void (log.items.value.length > 0 ? log.refresh() : log.load())
}
</script>

<template>
  <!-- Before the content: behind it, what nobody sees would make the page longer than the window. -->
  <p role="status" class="sr-only">{{ announcement }}</p>

  <p v-if="loading" role="status" class="settings-loading-state">{{ t('common.loading') }}</p>
  <div v-else-if="error" role="alert" class="settings-error-state flex flex-wrap items-center gap-3">
    {{ error }}
    <Button size="sm" variant="outline" type="button" @click="shared.load">{{ t('common.retry') }}</Button>
  </div>

  <template v-else>
    <SettingsTabs ref="tabBar" :tabs="tabs" :active-tab="activeTab" @select="selectTab" />

    <template v-if="activeTab === 'channels'">
      <ChannelAttentionBand v-if="paused.length > 0" class="mb-6" :channels="paused" @fix="handleEdit" />
      <ChannelList
        :channels="channels"
        :can-add="services.length > 0"
        :full="isFull"
        :max-channels="maxChannels"
        :link-base="linkBase"
        :switching-ids="switchingIds"
        :testing-ids="testingIds"
        @add="handleAdd"
        @edit="handleEdit"
        @test="handleTest"
        @switch="handleSwitch"
      />
    </template>

    <template v-else>
      <div v-if="log.error.value && !log.loaded.value" role="alert" class="settings-error-state flex flex-wrap items-center gap-3">
        {{ log.error.value }}
        <Button size="sm" variant="outline" type="button" @click="log.load">{{ t('common.retry') }}</Button>
      </div>
      <p v-else-if="!log.loaded.value" role="status" class="settings-loading-state">{{ t('common.loading') }}</p>
      <ChannelLog
        v-else
        :deliveries="log.items.value"
        :channels="channels"
        :filter="log.filter.value"
        :counts="log.counts.value"
        :total="log.total.value"
        :only-channel-id="log.channelId.value"
        :has-more="log.hasMore.value"
        :loading="log.loading.value"
        :loading-more="log.loadingMore.value"
        :error="log.error.value"
        :more-error="log.moreError.value"
        :resending-ids="log.resendingIds.value"
        @filter="handleFilter"
        @show-all="handleShowAll"
        @load-more="log.loadMore"
        @retry="handleRetry"
        @resend="handleResend"
        @open-channel="handleEdit"
      />
    </template>
  </template>

  <ChannelSheet
    ref="sheet"
    kind="shared"
    :api="sharedChannelsApi"
    :choices="choices"
    :scope="scope"
    :link-base="linkBase"
    @saved="handleSaved"
    @deleted="handleDeleted"
    @restarted="refreshSoon"
    @gone="handleGone"
    @open-log="handleOpenLog"
    @closed="handleClosed"
  />
</template>
