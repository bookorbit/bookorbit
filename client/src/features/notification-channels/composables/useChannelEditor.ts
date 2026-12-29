import { computed, ref, watch, type Ref } from 'vue'
import type { ChannelDelivery, ChannelKind, ChannelOfferedToReaders, ChannelRequestError, ChannelService, ChannelTestResult } from '@bookorbit/types'

import { ApiError, errorMessage } from '@/lib/api-json'
import { createRequestGeneration } from '@/lib/async'
import { useSettingsDraft } from '@/features/settings/composables/useSettingsDraft'
import type { AnyChannel, ChannelCalls } from '../api/channel-calls'
import type { SharedChannelsApi } from '../api/shared-channels'
import {
  createRequest,
  destinationChange,
  nameProblem,
  newChannelDraft,
  refusedField,
  sameValue,
  savedChannelDraft,
  updateRequest,
  type ChannelDraft,
} from '../lib/channel-draft'
import type { ChannelEventScope } from '../lib/channel-events'
import { isGone } from '../lib/is-gone'
import { serviceDefinition, type ChannelFormContext, type ChannelFormDefinition, type FieldProblems } from '../services'

const LAST_MESSAGES = 3
/** Long enough for a server at home, and too short to be noticed after a click. */
const LAST_MESSAGES_WAIT_MS = 300

const copyOf = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export interface ChannelEditorSetup<C extends AnyChannel> {
  kind: ChannelKind
  /** The log is for shared channels only. */
  api: Pick<ChannelCalls<C>, 'create' | 'update' | 'remove' | 'test'> & Partial<Pick<SharedChannelsApi, 'deliveries'>>
  /** What its channels can send. */
  scope: () => ChannelEventScope
  username: () => string
}

export interface ChannelEditorEvents<C extends AnyChannel> {
  /** A field is not right, and `problems` says which. */
  refused?: () => void
  /** A test started the saved channel again, also when its sheet was closed meanwhile. */
  restarted?: (channel: C) => void
  /** Somebody else deleted the channel. The sheet is closed by then. */
  gone?: (channel: C) => void
  /** An admin closed the shared channel this one goes through, so what is on the page is out of date. */
  sharedClosed?: () => void
}

/** Adding, changing and testing one channel: everything the sheet does, without how it looks. */
export function useChannelEditor<C extends AnyChannel>({ kind, api, scope, username }: ChannelEditorSetup<C>, on: ChannelEditorEvents<C> = {}) {
  const { draft, open, start, close: closeDraft } = useSettingsDraft<ChannelDraft>()
  /** `confirm`: the reader shows that the place is theirs, after saving or when the channel is opened again. */
  const step = ref<'pick' | 'form' | 'confirm'>('pick')
  const service = ref<ChannelService | null>(null)
  /** The saved channel, or null while adding one. */
  const channel = ref(null) as Ref<C | null>
  /** A reader's channel that goes through a shared one asks for less. `shared` is null when that one is gone. */
  const usesShared = ref(false)
  const shared = ref<ChannelOfferedToReaders | null>(null)
  /** Whether the confirming step follows right after saving. */
  const justSaved = ref(false)
  const lastMessages = ref<ChannelDelivery[]>([])
  const before = ref<ChannelDraft | null>(null)

  const saving = ref(false)
  const testing = ref(false)
  const testResult = ref<ChannelTestResult | null>(null)
  /** Why saving or testing did not work, when it is about no single field. */
  const failure = ref<string | null>(null)
  const problems = ref<FieldProblems>({})
  let checked: 'nothing' | 'destination' | 'everything' = 'nothing'
  /** One for each time the sheet opens. */
  const sheets = createRequestGeneration()
  const tests = createRequestGeneration()

  const definition = computed(() => (service.value === null ? undefined : serviceDefinition(service.value)))
  /** The form on screen, and how it travels. */
  const form = computed<ChannelFormDefinition | undefined>(() => (usesShared.value ? definition.value?.sharing?.reader : definition.value))
  const context = computed<ChannelFormContext>(() => ({ kind, channelId: channel.value?.id ?? null, shared: shared.value, username: username() }))
  /** Whether anything would be saved. Not everything typed is, such as a text of one's own after going back to the standard one. */
  const isDirty = computed(() => {
    if (!open.value || !service.value || !form.value || !draft.value || !before.value) return false
    const [now, then] = [draft.value, before.value].map((item) => createRequest(service.value!, form.value!, item))
    return !sameValue(now, then)
  })
  /** Nothing can be sent through a shared channel that is gone. */
  const baseGone = computed(() => usesShared.value && shared.value === null)
  /** What a reader goes through before anything is sent, for a service that asks for it. */
  const confirmStep = computed(() => (baseGone.value || !usesShared.value ? undefined : definition.value?.sharing?.confirm))
  const testFailed = computed(() => testResult.value?.ok === false)
  const destinationChanged = computed(
    () => channel.value !== null && draft.value !== null && JSON.stringify(draft.value.destination) !== JSON.stringify(before.value?.destination),
  )

  /** A test goes to a place that was shown to be the reader's, and to no other. Nor to a browser that takes none until BookOrbit is opened there. */
  const canTest = computed(() => {
    if (baseGone.value) return false
    if (channel.value?.status === 'paused' && definition.value?.resumesThere?.(channel.value.pauseReason)) return false
    if (!confirmStep.value) return true
    const saved = channel.value
    return saved !== null && 'confirmed' in saved && saved.confirmed && !destinationChanged.value
  })

  /** A test may take twenty seconds. Its answer says nothing about another channel, or about other settings. */
  function dropTest(): void {
    tests.invalidate()
    testing.value = false
  }

  function reset(nextStep: 'pick' | 'form' | 'confirm', saved: C | null): void {
    dropTest()
    step.value = nextStep
    channel.value = saved
    lastMessages.value = []
    testResult.value = null
    failure.value = null
    problems.value = {}
    checked = 'nothing'
  }

  function begin(next: ChannelDraft): void {
    before.value = copyOf(next)
    start(next)
  }

  function add(): void {
    sheets.begin()
    reset('pick', null)
    service.value = null
    usesShared.value = false
    shared.value = null
    draft.value = null
    before.value = null
    open.value = true
  }

  /** With `offered`, a reader's channel through that shared one. Going back and picking the same again finds everything as it was. */
  function pick(next: ChannelService, offered: ChannelOfferedToReaders | null = null): void {
    if (!serviceDefinition(next)) return
    if (service.value !== next || shared.value?.channelId !== offered?.channelId || draft.value === null) {
      const kept = draft.value
      service.value = next
      usesShared.value = offered !== null
      shared.value = offered
      reset('form', null)
      if (!form.value) return
      begin(newChannelDraft(form.value, context.value, scope()))
      if (kept && draft.value) {
        Object.assign(draft.value, { name: kept.name, events: kept.events, hideDetails: kept.hideDetails })
        if (draft.value.shared && kept.shared) draft.value.shared.locale = kept.shared.locale
      }
    }
    step.value = 'form'
  }

  function changeService(): void {
    step.value = 'pick'
  }

  /** What the form starts with, for one that had to ask first. What was typed until then still counts as typed. */
  function settle(destination: object): void {
    if (!draft.value || !before.value) return
    draft.value.destination = destination
    before.value.destination = copyOf(destination)
  }

  function show(saved: C, nextStep: 'form' | 'confirm'): void {
    const rules = form.value
    if (!rules) return
    reset(nextStep, saved)
    begin(savedChannelDraft(rules, context.value, saved))
  }

  /** After saving: true when the channel still waits for its reader, which the sheet then goes on with. */
  function goOnToConfirm(saved: C): boolean {
    if (saved.status !== 'unconfirmed' || !confirmStep.value) return false
    show(saved, 'confirm')
    justSaved.value = true
    return true
  }

  /** From the form, for another place or because it was put off. */
  function startConfirming(): void {
    if (!confirmStep.value || !channel.value) return
    dropTest()
    testResult.value = failure.value = null
    justSaved.value = false
    step.value = 'confirm'
  }

  function backToForm(): void {
    failure.value = null
    step.value = 'form'
  }

  /** Shown to be theirs. The sheet stays only for changes that are not saved yet. */
  function confirmed(saved: C): void {
    channel.value = saved
    if (isDirty.value) backToForm()
    else close()
  }

  /**
   * Waits a moment for the last messages, so that the form does not move once they are there. With
   * `confirm` it opens where a channel that waits for its reader is confirmed.
   */
  async function edit(saved: C, at: 'form' | 'confirm' = 'form'): Promise<void> {
    const chosen = serviceDefinition(saved.service)
    const throughShared = 'usesShared' in saved && saved.usesShared
    const next = throughShared ? chosen?.sharing?.reader : chosen
    if (!next) return
    const sheet = sheets.begin()
    const known = saved.lastDelivery ? [saved.lastDelivery] : []
    let recent = known
    if (api.deliveries && known.length > 0) {
      // Good to have, and no reason to keep the form closed.
      const reading = api.deliveries({ filter: 'all', limit: LAST_MESSAGES, channelId: saved.id }).then(
        (page) => page.items,
        () => known,
      )
      recent = await Promise.race([reading, new Promise<typeof known>((resolve) => setTimeout(resolve, LAST_MESSAGES_WAIT_MS, known))])
      if (!sheets.isCurrent(sheet)) return
    }

    service.value = saved.service
    usesShared.value = throughShared
    shared.value = throughShared ? saved.sharedChannel : null
    show(saved, at === 'confirm' && saved.status === 'unconfirmed' && confirmStep.value ? 'confirm' : 'form')
    justSaved.value = false
    lastMessages.value = recent
  }

  function close(): void {
    sheets.invalidate()
    dropTest()
    closeDraft()
  }

  /** Once the sheet is gone: what was typed may be a secret, and is not kept until the next one opens. */
  function clear(): void {
    if (open.value) return
    draft.value = null
    before.value = null
  }

  function check(): boolean {
    if (!draft.value || !form.value) return false
    const { shared: forReaders } = draft.value
    problems.value = {
      ...(checked === 'everything' ? nameProblem(draft.value) : {}),
      ...form.value.check(draft.value.destination, channel.value),
      ...(checked === 'everything' && forReaders?.openToReaders ? definition.value?.sharing?.checkConfig(forReaders.readerConfig) : {}),
    }
    return Object.keys(problems.value).length === 0
  }

  function refuse(reason: unknown, fallbackKey = 'notificationChannels.failures.save'): void {
    const saved = channel.value
    if (saved && isGone(reason)) {
      close()
      on.gone?.(saved)
      return
    }
    if (reason instanceof ApiError && reason.errorCode === ('SHARED_CHANNEL_UNAVAILABLE' satisfies ChannelRequestError)) on.sharedClosed?.()
    const rules = form.value && { ...form.value, refused: { ...form.value.refused, ...definition.value?.sharing?.refusedConfig } }
    const field = reason instanceof ApiError && rules ? refusedField(rules, reason.errorCode, reason.errorMeta.field) : null
    if (!field) {
      failure.value = errorMessage(reason, fallbackKey)
      return
    }
    problems.value = field
    on.refused?.()
  }

  /** The answer, or null when there is none for what is in the form now. */
  async function test(): Promise<ChannelTestResult | null> {
    if (saving.value || testing.value || !service.value) return null
    testResult.value = null
    failure.value = null
    if (checked === 'nothing') checked = 'destination'
    if (!check()) {
      on.refused?.()
      return null
    }
    if (!draft.value || !form.value || !before.value) return null

    const asked = tests.begin()
    const tested = channel.value
    testing.value = true
    try {
      const result = await api.test({
        ...(tested ? { channelId: tested.id } : shared.value ? { sharedChannelId: shared.value.channelId } : {}),
        service: service.value,
        ...(draft.value.shared ? { locale: draft.value.shared.locale } : {}),
        ...destinationChange(form.value, draft.value, before.value, tested),
      })
      if (result.restarted && tested) on.restarted?.(tested)
      if (!tests.isCurrent(asked)) return null
      testResult.value = result
      if (!result.ok && result.code) problems.value = form.value.testProblem?.(result.code) ?? {}
      if (result.restarted && channel.value) {
        channel.value = {
          ...channel.value,
          status: 'active',
          pauseReason: null,
          pausedAt: null,
          failingSince: null,
          nextAttemptAt: null,
          lastFailure: null,
        }
      }
      return result
    } catch (reason) {
      if (tests.isCurrent(asked)) refuse(reason, 'notificationChannels.failures.test')
      return null
    } finally {
      if (tests.isCurrent(asked)) testing.value = false
    }
  }

  /** The saved channel, or null when something in the form is not right yet. Does not wait for a test. */
  async function save(): Promise<C | null> {
    // Its button is still there for a moment while the sheet closes, and Enter would add the channel twice.
    if (saving.value || !open.value || !service.value) return null
    dropTest()
    failure.value = null
    checked = 'everything'
    if (!check()) {
      // What the last test came to is not what is wrong now.
      testResult.value = null
      on.refused?.()
      return null
    }
    if (!draft.value || !form.value || !before.value) return null

    saving.value = true
    try {
      if (!channel.value) return await api.create(createRequest(service.value, form.value, draft.value, shared.value?.channelId))
      // Also when nothing was changed: saving a channel lets it try again what its service once refused, such as pictures.
      return await api.update(channel.value.id, updateRequest(form.value, draft.value, before.value, channel.value))
    } catch (reason) {
      refuse(reason, 'notificationChannels.failures.save')
      return null
    } finally {
      saving.value = false
    }
  }

  async function remove(): Promise<C | null> {
    const removed = channel.value
    if (!removed || saving.value || !open.value) return null
    dropTest()
    saving.value = true
    failure.value = null
    try {
      await api.remove(removed.id)
      return removed
    } catch (reason) {
      refuse(reason, 'notificationChannels.failures.delete')
      return null
    } finally {
      saving.value = false
    }
  }

  // An answer is about the settings it was asked with. Once they change, it says nothing any more.
  watch(
    () => JSON.stringify(draft.value?.destination),
    () => {
      if (!open.value) return
      dropTest()
      testResult.value = null
      failure.value = null
      if (checked === 'nothing') problems.value = {}
      else check()
    },
  )
  watch(
    () => [draft.value?.name, JSON.stringify(draft.value?.shared)],
    () => {
      if (checked === 'everything' && open.value) check()
    },
  )

  return {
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
    add,
    pick,
    changeService,
    settle,
    goOnToConfirm,
    startConfirming,
    backToForm,
    confirmed,
    refuse,
    edit,
    test,
    save,
    remove,
    close,
    clear,
  }
}
