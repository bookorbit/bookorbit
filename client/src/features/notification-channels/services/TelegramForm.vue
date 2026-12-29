<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useTimeoutFn } from '@vueuse/core'
import { Loader2, RefreshCw } from '@lucide/vue'
import type { ChannelRequestError, TelegramChatFound } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { ApiError, errorMessage } from '@/lib/api-json'
import { createRequestGeneration } from '@/lib/async'
import { findTelegramChats } from '../api/telegram-chats'
import ChannelSecretField from '../components/ChannelSecretField.vue'
import { PROBLEM, SECRET_AGAIN, type ChannelServiceFormEvents, type ChannelServiceFormProps, type SecretDraft } from './channel-service'
import { CHAT_ICONS, isBotToken, keepsBot, type TelegramDraft } from './telegram'

const props = defineProps<ChannelServiceFormProps<TelegramDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<TelegramDraft>>()

const { t } = useI18n()

/** Long enough to paste over what was there. */
const TYPED_MS = 400
const id = useId()

type ChatRow = Omit<TelegramChatFound, 'members'> & { members?: number | null }

const found = ref<TelegramChatFound[]>([])
/** Whether the bot was asked, so that "none" is an answer. */
const looked = ref(false)
const looking = ref(false)
const tokenProblem = ref<string | null>(null)
const failure = ref<string | null>(null)
const looks = createRequestGeneration()

const usable = computed(() => props.saved?.telegram?.hasSecret === true)
const canLook = computed(() => keepsBot(props.draft, props.saved) || isBotToken(props.draft.token.value))
/** Null once another token is typed, until Telegram said whose that one is. The chat waits in the draft: a bot can be given a new token. */
const bot = computed(() => (looked.value || keepsBot(props.draft, props.saved) ? props.draft.bot : null))
/** Telegram forgets after a day what was written to a bot, so the chosen chat may not be among those it still knows. */
const chats = computed<ChatRow[]>(() => {
  const { chat } = props.draft
  return !chat || found.value.some((item) => item.id === chat.id) ? found.value : [chat, ...found.value]
})
const problem = (key: string | null | undefined) => (key ? t(key) : null)
const tokenError = computed(() => problem(props.problems.token ?? tokenProblem.value))
const chatProblem = computed(() => problem(props.problems.chatId))
const emptyText = computed(() => {
  if (looking.value) return t('notificationChannels.services.telegram.looking')
  if (failure.value) return failure.value
  if (looked.value) return t('notificationChannels.services.telegram.noChats')
  const isWrong = props.draft.token.value.trim() !== '' && tokenError.value !== null
  return t(isWrong ? 'notificationChannels.services.telegram.waitsForRightToken' : 'notificationChannels.services.telegram.waitsForToken')
})
const announcement = computed(() => {
  if (looking.value) return t('notificationChannels.services.telegram.looking')
  return looked.value && !failure.value ? t('notificationChannels.services.telegram.found', { count: found.value.length }) : ''
})

function kindOf({ kind, members }: ChatRow): string {
  if (kind === 'private') return t('notificationChannels.services.telegram.privateChat')
  if (kind === 'channel') return t('notificationChannels.services.telegram.channel')
  return members ? t('notificationChannels.services.telegram.groupOf', { count: members }) : t('notificationChannels.services.telegram.group')
}

function change(part: Partial<TelegramDraft>) {
  emit('update:draft', { ...props.draft, ...part })
}

async function look() {
  if (!canLook.value) return
  const asked = looks.begin()
  const isSaved = keepsBot(props.draft, props.saved)
  const { channelId } = props.context
  looking.value = true
  tokenProblem.value = failure.value = null
  try {
    const answer = await findTelegramChats(
      props.context.kind,
      isSaved && channelId !== null ? { channelId } : { token: props.draft.token.value.trim() },
    )
    if (!looks.isCurrent(asked)) return
    found.value = answer.chats
    looked.value = true
    if (isSaved) return
    // Another bot is in other chats.
    const kept = answer.bot === props.draft.bot ? props.draft.chat : null
    const [first, ...more] = answer.chats
    const only = first && more.length === 0 ? { id: first.id, name: first.name, kind: first.kind } : null
    change({ bot: answer.bot, chat: kept ?? only })
  } catch (reason) {
    if (looks.isCurrent(asked)) refuse(reason)
  } finally {
    if (looks.isCurrent(asked)) looking.value = false
  }
}

function refuse(reason: unknown) {
  const { errorCode, errorMeta } = reason instanceof ApiError ? reason : { errorCode: null, errorMeta: {} as Record<string, unknown> }
  const code = errorCode as ChannelRequestError | null
  if (errorMeta.field === 'token' && (code === 'CHANNEL_INVALID' || code === 'SECRET_REQUIRED')) {
    tokenProblem.value = code === 'SECRET_REQUIRED' ? SECRET_AGAIN : `${PROBLEM}.botTokenRefused`
  } else {
    failure.value = code === 'BOT_IN_USE' ? t(`${PROBLEM}.botInUse`) : errorMessage(reason, 'notificationChannels.failures.look')
  }
}

const { start: lookOnceTyped } = useTimeoutFn(look, TYPED_MS, { immediate: false })
watch(
  () => props.draft.token.value,
  () => {
    // What is on screen belongs to the token from before.
    looks.invalidate()
    looking.value = looked.value = false
    found.value = []
    tokenProblem.value = failure.value = null
    lookOnceTyped()
  },
)
// Back from choosing another service, with the token still filled in.
onMounted(() => {
  if (isBotToken(props.draft.token.value)) void look()
})

function handleToken(token: SecretDraft) {
  const { telegram } = props.saved ?? {}
  // With the saved token come its bot and its chat.
  change(token.keep && telegram ? { token, bot: telegram.bot, chat: telegram.chat } : { token })
}
function handleChat({ id: chatId, name, kind }: ChatRow) {
  change({ chat: { id: chatId, name, kind } })
}
/** Not `disabled`: a button that is loses the focus. */
function handleLook() {
  if (!looking.value) void look()
}
</script>

<template>
  <ChannelSecretField
    input-id="channel-telegram-token"
    :model-value="draft.token"
    :label="t('notificationChannels.services.telegram.token')"
    required
    :usable="usable"
    :error="tokenError"
    @update:model-value="handleToken"
  >
    <template #hint>
      <i18n-t keypath="notificationChannels.services.telegram.tokenHint" scope="global">
        <template #command><b class="font-semibold text-foreground" dir="ltr">/newbot</b></template>
        <template #bot><bdi>@BotFather</bdi></template>
      </i18n-t>
    </template>
  </ChannelSecretField>

  <div class="flex min-w-0 flex-col gap-1.5">
    <p :id="`${id}-label`" class="settings-label">
      {{ t('notificationChannels.services.telegram.chat') }}
      <span class="text-primary" aria-hidden="true">*</span>
      <span class="sr-only">{{ t('settings.field.required') }}</span>
    </p>
    <p :id="`${id}-hint`" class="settings-hint mt-0">
      <i18n-t v-if="bot" keypath="notificationChannels.services.telegram.chatHint" scope="global">
        <template #bot
          ><b class="font-semibold text-foreground"
            ><bdi>@{{ bot }}</bdi></b
          ></template
        >
      </i18n-t>
      <template v-else>{{ t('notificationChannels.services.telegram.chatHintNoBot') }}</template>
    </p>
    <!-- As high as one chat before there is any, so that the first one takes a place that is there. -->
    <div
      role="radiogroup"
      tabindex="-1"
      class="mt-1 min-h-[54px] divide-y divide-border overflow-hidden rounded-lg border bg-card shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      :class="chatProblem ? 'border-destructive' : 'border-border'"
      :aria-labelledby="`${id}-label`"
      :aria-describedby="chatProblem ? `${id}-error` : `${id}-hint`"
      :aria-invalid="chatProblem ? true : undefined"
      aria-required="true"
    >
      <label
        v-for="chat in chats"
        :key="chat.id"
        class="flex min-h-[52px] cursor-pointer items-center gap-3 px-3.5 py-1.5 transition-colors hover:bg-muted/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-inset"
      >
        <input
          type="radio"
          class="size-4 shrink-0 accent-primary outline-none"
          :name="`${id}-chat`"
          :value="chat.id"
          :checked="chat.id === draft.chat?.id"
          @change="handleChat(chat)"
        />
        <component :is="CHAT_ICONS[chat.kind]" :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere] text-foreground"
          ><bdi>{{ chat.name }}</bdi></span
        >
        <span class="shrink-0 text-xs text-muted-foreground">{{ kindOf(chat) }}</span>
      </label>
      <p v-if="chats.length === 0" class="flex min-h-[52px] items-center gap-2.5 px-3.5 py-1.5 text-[13px] text-muted-foreground">
        <Loader2 v-if="looking" :size="15" class="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <span class="min-w-0">{{ emptyText }}</span>
      </p>
    </div>
    <p v-if="chatProblem" :id="`${id}-error`" role="alert" class="text-xs text-destructive">{{ chatProblem }}</p>
    <p v-else-if="failure && chats.length > 0" class="text-xs text-destructive">{{ failure }}</p>
    <p v-else-if="looked && !looking && chats.length > 0" class="settings-hint mt-0">
      {{ t('notificationChannels.services.telegram.chatHintLong') }}
    </p>
    <p role="status" class="sr-only">{{ failure ?? announcement }}</p>
    <Button
      size="sm"
      variant="outline"
      type="button"
      class="mt-1 h-7 gap-1.5 self-start rounded-[7px] px-[9px] text-[13px] aria-disabled:cursor-default aria-disabled:opacity-50"
      :aria-disabled="looking || !canLook"
      @click="handleLook"
    >
      <RefreshCw :size="13" :class="looking ? 'animate-spin motion-reduce:animate-none' : ''" aria-hidden="true" />
      {{ t(looked ? 'notificationChannels.services.telegram.lookAgain' : 'notificationChannels.services.telegram.look') }}
    </Button>
  </div>
</template>
