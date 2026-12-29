<script setup lang="ts">
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PersonalChannel, PersonalChannelList } from '@bookorbit/types'

import { useRouteTab } from '@/composables/useRouteTab'
import NotificationPreferences from '@/features/notifications/components/NotificationPreferences.vue'
import SettingsTabs from '@/features/settings/components/SettingsTabs.vue'
import { myChannelsApi } from '../api/my-channels'
import { useChannelList } from '../composables/useChannelList'
import { normalizeNotificationTab, type NotificationTab } from '../lib/channel-tabs'
import MyChannels from './MyChannels.vue'

const { t } = useI18n()
const mine = useChannelList<PersonalChannel, PersonalChannelList>(myChannelsApi, 'notificationChannels.failures.loadMine')

const tabs = computed<{ id: NotificationTab; label: string; count?: number }[]>(() => [
  { id: 'bell', label: t('notificationChannels.mine.tabs.bell') },
  {
    id: 'channels',
    label: t('notificationChannels.mine.tabs.channels'),
    ...(mine.channels.value.length > 0 ? { count: mine.channels.value.length } : {}),
  },
])
const { activeTab, selectTab } = useRouteTab<NotificationTab>({
  routeName: 'settings-notifications',
  normalize: normalizeNotificationTab,
  availableTabs: ['bell', 'channels'],
  fallback: 'bell',
})

void mine.load()
watch(activeTab, (tab) => {
  if (tab === 'channels' && !mine.loading.value) void mine.refresh()
})
</script>

<template>
  <SettingsTabs :tabs="tabs" :active-tab="activeTab" @select="selectTab" />
  <!-- Only out of sight behind the other tab, so that what was changed and not saved stays. -->
  <div v-show="activeTab === 'bell'">
    <NotificationPreferences embedded />
  </div>
  <MyChannels v-if="activeTab === 'channels'" :mine="mine" />
</template>
