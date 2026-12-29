<script setup lang="ts" generic="C extends AnyChannel">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2, PlugZap } from '@lucide/vue'
import { isServiceFault, type ChannelEvents, type ChannelKind, type Locale, type PersonalChannel } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import SettingsEditorSheet from '@/features/settings/components/SettingsEditorSheet.vue'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import SettingsSection from '@/features/settings/components/SettingsSection.vue'
import SettingsToggleField from '@/features/settings/components/SettingsToggleField.vue'
import { formatNumber, formatUpcomingTime } from '@/i18n/formatters'
import { useAuth } from '@/features/auth/composables/useAuth'
import type { AnyChannel } from '../api/channel-calls'
import { useChannelEditor, type ChannelEditorSetup } from '../composables/useChannelEditor'
import { useChannelWords } from '../composables/useChannelWords'
import { choiceKey, type ChannelChoice, type ChannelChoiceGroup } from '../lib/channel-choices'
import type { SharedChannelDraft } from '../lib/channel-draft'
import { scopeOfChannel, type ChannelEventScope } from '../lib/channel-events'
import { channelState, restingState } from '../lib/channel-status'
import ChannelEventsPicker from './ChannelEventsPicker.vue'
import ChannelLanguageField from './ChannelLanguageField.vue'
import ChannelLastMessages from './ChannelLastMessages.vue'
import ChannelMessagePreview from './ChannelMessagePreview.vue'
import ChannelNotice from './ChannelNotice.vue'
import ChannelReadersSection from './ChannelReadersSection.vue'
import ChannelServicePicker from './ChannelServicePicker.vue'
import ChannelStatusPill from './ChannelStatusPill.vue'
import ChannelTextButton from './ChannelTextButton.vue'
import ChannelTile from './ChannelTile.vue'

/** Adds, changes and tests one channel, shared or a reader's own. Opened through `add` and `edit`. */
const props = defineProps<{
  kind: ChannelKind
  api: ChannelEditorSetup<C>['api']
  /** What a new channel can start with. */
  choices: readonly ChannelChoiceGroup[]
  /** What its channels can send. */
  scope: ChannelEventScope
  /** Null when messages go out without a link. */
  linkBase: string | null
}>()
const emit = defineEmits<{
  saved: [channel: C]
  deleted: [channel: C]
  /** The saved channel changed without being saved: a test started it again. */
  restarted: []
  /** Somebody else deleted the channel. */
  gone: [channel: C]
  sharedClosed: []
  openLog: [channel: C]
  closed: []
}>()

const { t, locale: appLocale } = useI18n()
const { user } = useAuth()
const { problem, answer, answerWords, pauseAnswer, ago, serviceName, serviceAbout } = useChannelWords()
const editor = useChannelEditor<C>(
  { kind: props.kind, api: props.api, scope: () => props.scope, username: () => user.value?.username ?? '' },
  {
    refused: focusProblem,
    restarted: () => emit('restarted'),
    gone: (channel) => emit('gone', channel),
    sharedClosed: () => emit('sharedClosed'),
  },
)
/** Readers see how the last message went, and have no log to open. */
const hasLog = computed(() => props.api.deliveries !== undefined)
const {
  open,
  step,
  service,
  definition,
  form,
  context,
  usesShared,
  baseGone,
  confirmStep,
  justSaved,
  canTest,
  channel,
  lastMessages,
  draft,
  isDirty,
  saving,
  testing,
  testResult,
  testFailed,
  destinationChanged,
  failure,
  problems,
} = editor

/** With a choice, straight to its form: it was made on the page. */
function add(choice?: ChannelChoice) {
  editor.add()
  if (choice) void handlePick(choice)
}
defineExpose({ add, edit: editor.edit })

const body = useTemplateRef<HTMLElement>('body')

const title = computed(() => {
  if (step.value === 'pick' || service.value === null) {
    return t(props.kind === 'shared' ? 'notificationChannels.sheet.pickTitle' : 'notificationChannels.sheet.pickOwnTitle')
  }
  return channel.value?.name ?? t(`notificationChannels.services.${service.value}.newTitle`)
})

/** The line under the name of the service, before there is a channel. */
const about = computed(() => {
  if (service.value === null) return ''
  const { shared } = context.value
  return shared ? t('notificationChannels.sheet.sharedByServer', { name: shared.name }) : serviceAbout(service.value, props.kind)
})
/** One's own messages are in the language one reads BookOrbit in. */
const messageLocale = computed<Locale>(() => draft.value?.shared?.locale ?? (appLocale.value as Locale))
const deleteConsequence = computed(() => {
  if (props.kind === 'personal') return t('notificationChannels.sheet.deleteOwnConsequence')
  const isOpen = channel.value !== null && 'openToReaders' in channel.value && channel.value.openToReaders
  return t(isOpen ? 'notificationChannels.sheet.deleteOpenConsequence' : 'notificationChannels.sheet.deleteConsequence')
})

/** Most readers are never told who asked, so there is nothing of it to leave out. */
const hideDetailsHint = computed(() => {
  if (definition.value?.withoutCover) return t(`notificationChannels.form.${props.scope.everyRequest ? 'hideTextHint' : 'hideOwnTextHint'}`)
  return t(`notificationChannels.form.${props.scope.everyRequest ? 'hideDetailsHint' : 'hideOwnDetailsHint'}`)
})

const isUnconfirmed = computed(() => channel.value?.status === 'unconfirmed')
const wasPaused = computed(() => channel.value?.status === 'paused')
/** What starts a paused channel again. The service behind a shared one is not its reader's to mend. */
const pausedHint = computed(() => {
  if (baseGone.value) return t('notificationChannels.sheet.baseGoneHint')
  const own = definition.value?.pausedHint?.(channel.value?.pauseReason ?? null)
  if (own) return t(own)
  const isServiceDown = usesShared.value && isServiceFault(channel.value?.pauseReason ?? null)
  return t(isServiceDown ? 'notificationChannels.sheet.sharedPausedHint' : 'notificationChannels.sheet.pausedHint')
})
/** Why nothing arrives right now, for a channel that is paused or waits for its service. */
const trouble = computed(() => {
  const saved = channel.value
  if (!saved) return null
  if (saved.status === 'paused') {
    const isResting = restingState(saved) !== null
    return {
      tone: isResting ? ('warn' as const) : ('err' as const),
      lead: problem(saved.pauseReason, saved.service),
      hint: pausedHint.value,
      code: pauseAnswer(saved),
      // Nothing was tried when the shared channel was closed or deleted, or the browser went.
      detail: saved.pausedAt && !baseGone.value && !isResting ? t('notificationChannels.sheet.lastTried', { time: ago(saved.pausedAt) }) : null,
    }
  }
  if (saved.status !== 'active' || !saved.failingSince || !saved.nextAttemptAt) return null
  const { lastFailure } = saved
  return {
    tone: 'warn' as const,
    lead: lastFailure?.errorCode ? problem(lastFailure.errorCode, saved.service) : t('notificationChannels.sheet.failing'),
    hint: t('notificationChannels.sheet.failingHint'),
    code: lastFailure?.responseStatus ? answer(lastFailure, saved.service) : null,
    detail: t('notificationChannels.sheet.nextTry', { time: formatUpcomingTime(new Date(saved.nextAttemptAt)) }),
  }
})

/** What the strip above the buttons says after a test, or when something did not work. */
const outcome = computed(() => {
  if (failure.value) return { tone: 'err' as const, lead: null, text: [failure.value] }
  const result = testResult.value
  if (!result) return null
  // The address of a shared channel is not a reader's to know.
  const { host } = result
  const answered = (status: string) =>
    host === null
      ? t('notificationChannels.test.sharedAnswered', { answer: status })
      : t('notificationChannels.test.answered', { host, answer: status })
  const ms = formatNumber(result.durationMs)
  if (!result.ok) {
    const words = result.status === null ? [] : [answered(answerWords(service.value, result.status))]
    // Also when it stands at a field, which may be far above.
    const [atField] = Object.values(problems.value)
    return {
      tone: 'err' as const,
      lead: t('notificationChannels.test.failedLead'),
      text: [...words, atField ? t(atField) : problem(result.code, service.value)],
    }
  }
  const next = result.restarted
    ? t('notificationChannels.test.restarted')
    : wasPaused.value && destinationChanged.value
      ? t('notificationChannels.test.saveToStart')
      : form.value?.arrivedHint
        ? t(form.value.arrivedHint)
        : null
  return {
    tone: 'ok' as const,
    lead: t('notificationChannels.test.arrivedLead'),
    text: [
      host === null ? t('notificationChannels.test.sharedArrived', { ms }) : t('notificationChannels.test.arrived', { host, ms }),
      ...(next ? [next] : []),
    ],
  }
})

const testLabel = computed(() => {
  if (testFailed.value) return { long: t('notificationChannels.test.again'), short: t('notificationChannels.test.again') }
  return testResult.value?.ok
    ? { long: t('notificationChannels.test.another'), short: t('notificationChannels.test.anotherShort') }
    : { long: t('notificationChannels.test.send'), short: t('notificationChannels.test.sendShort') }
})

const eventScope = computed(() => scopeOfChannel(props.scope, channel.value?.events ?? null))
const nameError = computed(() => (problems.value.name ? t(problems.value.name) : null))

async function focusProblem() {
  await nextTick()
  body.value?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
}

async function handlePick(choice: ChannelChoice) {
  editor.pick(choice.service, choice.shared)
  await nextTick()
  body.value?.querySelector<HTMLElement>('#channel-name')?.focus()
}
async function handleChangeService() {
  editor.changeService()
  await nextTick()
  if (service.value === null) return
  const key = choiceKey({ service: service.value, shared: context.value.shared })
  body.value?.querySelector<HTMLElement>(`[data-testid="channel-service-${key}"]`)?.focus()
}
function handleDestination(destination: object) {
  if (draft.value) draft.value.destination = destination
}
function handleEvents(events: ChannelEvents) {
  if (draft.value) draft.value.events = events
}
function handleHideDetails(value: boolean) {
  if (draft.value) draft.value.hideDetails = value
}
function handleShared(shared: SharedChannelDraft) {
  if (draft.value) draft.value.shared = shared
}
function handleLocale(locale: Locale) {
  if (draft.value?.shared) draft.value.shared.locale = locale
}

async function handleSave() {
  const restarts = wasPaused.value && destinationChanged.value
  const added = channel.value === null
  const saved = await editor.save()
  if (!saved) return
  const key = added ? 'added' : restarts && saved.status === 'active' ? 'savedAndStarted' : 'saved'
  toast.success(t(`notificationChannels.sheet.${key}`, { name: saved.name }))
  emit('saved', saved)
  if (!editor.goOnToConfirm(saved)) editor.close()
}
function handleConfirmed(confirmed: PersonalChannel) {
  const saved = confirmed as AnyChannel as C
  emit('saved', saved)
  editor.confirmed(saved)
}
function handleRefused(reason: unknown) {
  editor.refuse(reason)
}
async function handleEditInstead() {
  editor.backToForm()
  await nextTick()
  body.value?.querySelector<HTMLElement>('#channel-name')?.focus()
}
function handleTest() {
  void editor.test()
}
async function handleRemove() {
  const removed = await editor.remove()
  if (!removed) return
  toast.success(t('notificationChannels.sheet.deleted', { name: removed.name }))
  emit('deleted', removed)
  editor.close()
}

function handleClosed() {
  editor.clear()
  emit('closed')
}

const leavingForLog = ref(false)
function goToLog() {
  leavingForLog.value = false
  const saved = channel.value
  editor.close()
  if (saved) emit('openLog', saved)
}
function handleOpenLog() {
  if (saving.value) return
  if (isDirty.value) leavingForLog.value = true
  else goToLog()
}
function handleStay() {
  leavingForLog.value = false
}
</script>

<template>
  <SettingsEditorSheet
    :open="open"
    :step="step"
    :title="title"
    :description="t('notificationChannels.sheet.description')"
    :dirty="isDirty"
    :busy="saving"
    :save-label="testFailed ? t('notificationChannels.sheet.saveAnyway') : undefined"
    :removable="channel !== null"
    :remove-label="t('notificationChannels.sheet.delete')"
    :remove-confirm="t('notificationChannels.sheet.deleteQuestion', { name: channel?.name ?? '' })"
    :remove-consequence="deleteConsequence"
    @save="handleSave"
    @cancel="editor.close"
    @remove="handleRemove"
    @closed="handleClosed"
  >
    <template #badge>
      <ChannelStatusPill v-if="channel && wasPaused && step === 'form'" :state="channelState(channel)" />
      <ChannelStatusPill v-else-if="isUnconfirmed && step !== 'pick'" state="unconfirmed" />
    </template>

    <template v-if="step !== 'form'" #footer="{ requestClose }">
      <Button v-if="step === 'pick'" size="sm" variant="outline" type="button" @click="requestClose">{{ t('common.cancel') }}</Button>
      <!-- Not where "Save" was a moment ago, or the second click of a double click would put it off. -->
      <div v-else class="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" type="button" @click="handleEditInstead">{{ t('notificationChannels.sheet.editInstead') }}</Button>
        <Button size="sm" variant="outline" type="button" @click="requestClose">{{ t('notificationChannels.sheet.confirmLater') }}</Button>
      </div>
    </template>

    <template #notice>
      <ChannelNotice v-if="outcome && step !== 'pick'" :tone="outcome.tone" class="mb-3">
        <b v-if="outcome.lead" class="font-semibold">{{ outcome.lead }}</b>
        {{ outcome.text.join(' ') }}
      </ChannelNotice>
      <span v-if="testing" class="sr-only">{{ t('notificationChannels.test.sending') }}</span>
    </template>

    <template #actions>
      <!-- Not `disabled`: a button that is loses the focus, and the answer is announced where the focus is. -->
      <Button
        v-if="canTest"
        size="sm"
        variant="outline"
        type="button"
        class="aria-disabled:cursor-default aria-disabled:opacity-50"
        :aria-disabled="saving || testing"
        @click="handleTest"
      >
        <Loader2 v-if="testing" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <PlugZap v-else :size="14" aria-hidden="true" />
        <span class="max-sm:hidden">{{ testLabel.long }}</span>
        <span class="sm:hidden">{{ testLabel.short }}</span>
      </Button>
    </template>

    <div v-if="step === 'pick'" ref="body" class="flex flex-col gap-6">
      <ChannelServicePicker :kind="kind" :groups="choices" @pick="handlePick" />
    </div>

    <div v-else-if="step === 'confirm' && confirmStep && channel" ref="body">
      <component :is="confirmStep" :channel="channel" :fresh="justSaved" @confirmed="handleConfirmed" @refused="handleRefused" />
    </div>

    <div v-else-if="draft && definition && form && service" ref="body" class="flex flex-col gap-6">
      <ChannelNotice v-if="isUnconfirmed && confirmStep" tone="warn">
        <b class="font-semibold">{{ t('notificationChannels.sheet.unconfirmedLead') }}</b> {{ t('notificationChannels.sheet.unconfirmedHint') }}
        <ChannelTextButton class="ms-1" @click="editor.startConfirming">{{ t('notificationChannels.sheet.confirmNow') }}</ChannelTextButton>
      </ChannelNotice>
      <ChannelNotice v-if="trouble" :tone="trouble.tone">
        <b class="font-semibold">{{ trouble.lead }}</b> {{ trouble.hint }}
        <span class="mt-1 block text-xs text-muted-foreground">
          <span v-if="trouble.code" class="font-mono" dir="ltr">{{ trouble.code }}</span>
          <span v-if="trouble.code && trouble.detail" aria-hidden="true"> · </span>
          <span v-if="trouble.detail">{{ trouble.detail }}</span>
        </span>
      </ChannelNotice>

      <div v-if="!channel" class="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 shadow-xs">
        <ChannelTile :service="service" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-foreground">{{ serviceName(service) }}</p>
          <p class="text-xs [overflow-wrap:anywhere] text-muted-foreground">{{ about }}</p>
        </div>
        <Button size="sm" variant="outline" type="button" class="h-7 rounded-[7px] px-[9px] text-[13px]" @click="handleChangeService">
          {{ t('notificationChannels.sheet.change') }}
        </Button>
      </div>

      <SettingsSection :title="t('notificationChannels.sheet.where')">
        <SettingsField :label="t('notificationChannels.form.name')" input-id="channel-name" required :error="nameError">
          <template #default="{ describedBy, invalid }">
            <input
              id="channel-name"
              v-model="draft.name"
              type="text"
              class="settings-control"
              autocomplete="off"
              maxlength="100"
              :aria-describedby="describedBy"
              :aria-invalid="invalid || undefined"
            />
          </template>
        </SettingsField>
        <component
          :is="form.form"
          :key="service"
          :draft="draft.destination"
          :saved="channel"
          :problems="problems"
          :context="context"
          @update:draft="handleDestination"
          @settle="editor.settle"
          @confirm="editor.startConfirming"
        />
      </SettingsSection>

      <SettingsSection v-if="definition.machine" :title="t('notificationChannels.sheet.receives')">
        <component
          :is="definition.body"
          :draft="draft.destination"
          :problems="problems"
          :kind="kind"
          :locale="messageLocale"
          :hide-details="draft.hideDetails"
          :link-base="props.linkBase"
          @update:draft="handleDestination"
        />
        <ChannelLanguageField
          v-if="draft.shared && definition.hasWords?.(draft.destination)"
          :model-value="draft.shared.locale"
          @update:model-value="handleLocale"
        />
        <SettingsToggleField
          :model-value="draft.hideDetails"
          :label="t('notificationChannels.form.hideDetails')"
          :brief="hideDetailsHint"
          input-id="channel-hide-details"
          @update:model-value="handleHideDetails"
        />
      </SettingsSection>

      <SettingsSection v-if="channel && lastMessages.length > 0" :title="t(`notificationChannels.sheet.${hasLog ? 'last' : 'lastOne'}`)">
        <ChannelLastMessages :messages="lastMessages" />
        <p v-if="channel.skippedCount > 0" class="-mt-1 text-xs text-muted-foreground">
          {{ t('notificationChannels.sheet.skipped', { count: channel.skippedCount }) }}
        </p>
        <Button
          v-if="hasLog"
          size="sm"
          variant="outline"
          type="button"
          class="-mt-1 h-7 self-start rounded-[7px] px-[9px] text-[13px]"
          @click="handleOpenLog"
        >
          {{ t('notificationChannels.sheet.openLog') }}
        </Button>
      </SettingsSection>

      <SettingsSection :title="t('notificationChannels.sheet.sends')" :brief="t('notificationChannels.sheet.sendsHint')">
        <ChannelEventsPicker :model-value="draft.events" :scope="eventScope" @update:model-value="handleEvents" />
      </SettingsSection>

      <SettingsSection
        v-if="!definition.machine"
        :title="t('notificationChannels.sheet.message')"
        :brief="kind === 'shared' ? t('notificationChannels.sheet.messageHint') : undefined"
      >
        <ChannelLanguageField v-if="draft.shared" :model-value="draft.shared.locale" @update:model-value="handleLocale" />
        <SettingsToggleField
          :model-value="draft.hideDetails"
          :label="t('notificationChannels.form.hideDetails')"
          :brief="hideDetailsHint"
          input-id="channel-hide-details"
          @update:model-value="handleHideDetails"
        />
        <ChannelMessagePreview
          :kind="kind"
          :locale="messageLocale"
          :hide-details="draft.hideDetails"
          :has-link="props.linkBase !== null && !definition.withoutLink"
          :has-cover="!definition.withoutCover"
        />
      </SettingsSection>

      <ChannelReadersSection
        v-if="draft.shared && definition.sharing"
        :service="service"
        :draft="draft.shared"
        :problems="problems"
        @update:draft="handleShared"
      />
    </div>
  </SettingsEditorSheet>

  <ConfirmDialog
    :open="leavingForLog"
    :title="t('settings.editor.discardTitle')"
    :description="t('settings.editor.discardDescription')"
    :confirm-label="t('settings.editor.discardConfirm')"
    @confirm="goToLog"
    @cancel="handleStay"
  />
</template>
