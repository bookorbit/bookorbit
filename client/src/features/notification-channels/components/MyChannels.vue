<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Info, Plus } from '@lucide/vue'
import type { PersonalChannel, PersonalChannelList } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useBookRequestVisibility } from '@/features/book-requests/composables/useBookRequestVisibility'
import { myChannelsApi } from '../api/my-channels'
import type { useChannelList } from '../composables/useChannelList'
import { useChannelPage } from '../composables/useChannelPage'
import { useDeviceAlerts } from '../composables/useDeviceAlerts'
import { personalChoices, type ChannelChoice } from '../lib/channel-choices'
import { personalEventScope } from '../lib/channel-events'
import ChannelServicePicker from './ChannelServicePicker.vue'
import ChannelSheet from './ChannelSheet.vue'
import DeviceAlertsCard from './DeviceAlertsCard.vue'
import MyChannelRow from './MyChannelRow.vue'

/** The channels of one reader. The list is the page's, whose tab counts them. */
const props = defineProps<{ mine: ReturnType<typeof useChannelList<PersonalChannel, PersonalChannelList>> }>()

const { t } = useI18n()
const { isSuperuser, userPermissions } = usePermissions()
const { showBookRequests } = useBookRequestVisibility()
const { list, channels, services, linkBase, maxChannels, isFull, loading, error, switchingIds, load } = props.mine

const sheet = useTemplateRef<{ add: (choice?: ChannelChoice) => void; edit: (channel: PersonalChannel, at?: 'confirm') => Promise<void> }>('sheet')
const heading = useTemplateRef<HTMLElement>('heading')
const deviceCard = useTemplateRef<{ focus: () => void }>('deviceCard')

const scope = computed(() =>
  personalEventScope({ isSuperuser: isSuperuser.value, permissions: userPermissions.value, showBookRequests: showBookRequests.value }),
)
const choices = computed(() => personalChoices(services.value, list.value?.offered ?? []))

const device = useDeviceAlerts(list, scope, () => refreshAll())
const { state: deviceState, isOn: isDeviceOn, problem: deviceProblem } = device
const { announcement, refreshAll, refreshSoon, handleSwitch, handleSaved, handleDeleted, handleGone } = useChannelPage(props.mine, {
  forgotten: (channel) => {
    if (channel.web_push?.thisDevice) void device.forget()
  },
})

async function handleTurnOn() {
  const channel = await device.turnOn()
  if (channel) {
    toast.success(t('notificationChannels.services.web_push.turnedOn'))
    handleSaved(channel)
  }
  // The button goes away once alerts are on, and when the browser said no for good.
  await nextTick()
  if (document.activeElement === document.body) (deviceCard.value ?? heading.value)?.focus()
}

function handleAdd() {
  sheet.value?.add()
}
function handlePick(choice: ChannelChoice) {
  sheet.value?.add(choice)
}
function handleEdit(channel: PersonalChannel) {
  void sheet.value?.edit(channel)
}
function handleConfirm(channel: PersonalChannel) {
  void sheet.value?.edit(channel, 'confirm')
}
/** What opened the sheet may be gone: its channel was deleted, or it was the first one and the cards to pick from went away. */
function handleClosed() {
  if (document.activeElement === document.body) heading.value?.focus()
}
</script>

<template>
  <!-- Before the content: behind it, what nobody sees would make the page longer than the window. -->
  <p role="status" class="sr-only">{{ announcement }}</p>

  <p v-if="loading && !list" role="status" class="settings-loading-state">{{ t('common.loading') }}</p>
  <div v-else-if="error" role="alert" class="settings-error-state flex flex-wrap items-center gap-3">
    {{ error }}
    <Button size="sm" variant="outline" type="button" @click="load">{{ t('common.retry') }}</Button>
  </div>

  <section v-else aria-labelledby="my-channels-heading" class="@container max-w-[720px]">
    <div class="mb-3 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
      <h2
        id="my-channels-heading"
        ref="heading"
        tabindex="-1"
        class="text-xs font-semibold tracking-[0.05em] uppercase text-muted-foreground outline-none sm:whitespace-nowrap"
      >
        {{ t('notificationChannels.mine.title') }}
      </h2>
      <p class="order-3 min-w-0 basis-full text-[12.5px] text-muted-foreground sm:order-none sm:basis-auto">
        {{ isFull ? t('notificationChannels.mine.full', { count: maxChannels }) : t('notificationChannels.mine.hint') }}
      </p>
      <Button
        v-if="choices.length > 0 && channels.length > 0"
        size="sm"
        type="button"
        class="ms-auto h-7 gap-[5px] rounded-[7px] px-[9px] text-[13px] has-[>svg]:px-[9px]"
        :disabled="isFull"
        @click="handleAdd"
      >
        <Plus :size="14" aria-hidden="true" />{{ t('notificationChannels.list.add') }}
      </Button>
    </div>

    <DeviceAlertsCard
      v-if="!isDeviceOn"
      ref="deviceCard"
      :state="deviceState"
      :problem="deviceProblem"
      :link-base="linkBase"
      :class="channels.length > 0 ? 'mb-3' : 'mb-6'"
      @turn-on="handleTurnOn"
    />

    <template v-if="channels.length > 0">
      <!-- What a channel is, what it sends, its switch, "Confirm" where one has it, and the pencil. -->
      <ul
        class="settings-card divide-y divide-border border-border @xl:grid @xl:grid-cols-[auto_minmax(0,1fr)_fit-content(260px)_auto_auto_auto]"
        data-testid="my-channels"
      >
        <MyChannelRow
          v-for="channel in channels"
          :key="channel.id"
          :channel="channel"
          :scope="scope"
          :switching="switchingIds.has(channel.id)"
          :stopped-here="!isDeviceOn"
          @edit="handleEdit"
          @confirm="handleConfirm"
          @switch="handleSwitch"
        />
      </ul>
      <p class="mt-3 hidden items-start gap-[9px] text-[12.5px] leading-[1.7] text-muted-foreground sm:flex">
        <Info :size="14" class="mt-[3.5px] shrink-0 text-primary" aria-hidden="true" />
        <span class="min-w-0">{{ t('notificationChannels.mine.note') }}</span>
      </p>
    </template>
    <div v-else-if="choices.length > 0" class="flex flex-col gap-6">
      <ChannelServicePicker kind="personal" :groups="choices" @pick="handlePick" />
    </div>
    <p v-else class="settings-empty-state">{{ t('notificationChannels.mine.none') }}</p>
  </section>

  <ChannelSheet
    ref="sheet"
    kind="personal"
    :api="myChannelsApi"
    :choices="choices"
    :scope="scope"
    :link-base="linkBase"
    @saved="handleSaved"
    @deleted="handleDeleted"
    @restarted="refreshSoon"
    @gone="handleGone"
    @shared-closed="refreshAll"
    @closed="handleClosed"
  />
</template>
