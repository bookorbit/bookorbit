<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Loader2 } from '@lucide/vue'
import { CHANNEL_CODE_PATTERN, type ChannelCodeSent, type ChannelRequestError } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import SettingsSection from '@/features/settings/components/SettingsSection.vue'
import { formatDate } from '@/i18n/formatters'
import { ApiError, errorMessage } from '@/lib/api-json'
import { confirmChannel, sendChannelCode } from '../api/email-channels'
import ChannelTextButton from '../components/ChannelTextButton.vue'
import { isPassing, type ChannelConfirmEvents, type ChannelConfirmProps } from './channel-service'

/** The reader types the code that was mailed to them, which shows that the address is theirs. */
const props = defineProps<ChannelConfirmProps>()
const emit = defineEmits<ChannelConfirmEvents>()

const { t } = useI18n()

const CODE = 'channel-code'
const DIGITS = 6

const code = ref('')
const sent = ref<ChannelCodeSent | null>(null)
const busy = ref<'sending' | 'confirming' | null>(null)
const failure = ref<string | null>(null)
const input = useTemplateRef<HTMLInputElement>('input')
const again = useTemplateRef<InstanceType<typeof ChannelTextButton>>('again')

const about = computed(() => t('notificationChannels.services.email.confirm.about', { address: props.channel.readerPart?.email?.address ?? '' }))
const progress = computed(() => {
  if (busy.value === 'sending') return t('notificationChannels.services.email.confirm.sending')
  if (!sent.value) return ''
  const time = formatDate(new Date(sent.value.expiresAt), { hour: 'numeric', minute: '2-digit' })
  return t('notificationChannels.services.email.confirm.sent', { time, count: sent.value.codesLeft })
})

async function focusInput() {
  await nextTick()
  input.value?.focus()
  input.value?.select()
}

async function send() {
  if (busy.value) return
  busy.value = 'sending'
  failure.value = null
  void focusInput()
  try {
    sent.value = await sendChannelCode(props.channel.id)
    // What is in the field was the code from before.
    code.value = ''
  } catch (reason) {
    refuse(reason, 'notificationChannels.failures.code')
  } finally {
    busy.value = null
  }
}
onMounted(() => {
  if (props.fresh) void send()
  else void focusInput()
})

async function handleConfirm() {
  if (busy.value) return
  if (!CHANNEL_CODE_PATTERN.test(code.value)) {
    failure.value = t('notificationChannels.services.email.confirm.missing')
    void focusInput()
    return
  }
  busy.value = 'confirming'
  failure.value = null
  try {
    const channel = await confirmChannel(props.channel.id, code.value)
    toast.success(t('notificationChannels.services.email.confirm.done', { name: channel.name }))
    emit('confirmed', channel)
  } catch (reason) {
    refuseCode(reason)
  } finally {
    busy.value = null
  }
}

function refuseCode(reason: unknown) {
  const { errorCode, errorMeta } = reason instanceof ApiError ? reason : { errorCode: null, errorMeta: {} as Record<string, unknown> }
  sent.value = null
  if (errorCode === ('CODE_WRONG' satisfies ChannelRequestError)) {
    failure.value = t('notificationChannels.services.email.confirm.wrong', { count: Number(errorMeta.left ?? 0) })
    void focusInput()
  } else if (errorCode === ('CODE_EXPIRED' satisfies ChannelRequestError)) {
    failure.value = t('notificationChannels.services.email.confirm.expired')
    code.value = ''
    // The next thing to do.
    ;(again.value?.$el as HTMLElement | undefined)?.focus()
  } else {
    refuse(reason, 'notificationChannels.failures.confirm')
  }
}

function refuse(reason: unknown, fallbackKey: string) {
  if (isPassing(reason)) failure.value = errorMessage(reason, fallbackKey)
  else emit('refused', reason)
}

/** Codes are pasted with a space in the middle, or with the words around them. */
function handleCode(event: Event) {
  const field = event.target as HTMLInputElement
  code.value = field.value.replace(/\D/g, '').slice(0, DIGITS)
  field.value = code.value
}
function handleAgain() {
  void send()
}
</script>

<template>
  <SettingsSection :title="t('notificationChannels.services.email.confirm.title')" :brief="about">
    <form class="contents" novalidate @submit.prevent="handleConfirm">
      <SettingsField
        :label="t('notificationChannels.services.email.confirm.code')"
        :input-id="CODE"
        :brief="progress || t('notificationChannels.services.email.confirm.hint')"
        :error="failure"
      >
        <template #default="{ describedBy, invalid }">
          <div class="flex gap-2">
            <input
              :id="CODE"
              ref="input"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              dir="ltr"
              class="settings-control w-36 font-mono text-base tracking-[0.2em]"
              placeholder="000000"
              :value="code"
              :aria-describedby="describedBy"
              :aria-invalid="invalid || undefined"
              @input="handleCode"
            />
            <Button size="sm" type="submit" class="h-9 shrink-0 aria-disabled:cursor-default aria-disabled:opacity-50" :aria-disabled="busy !== null">
              <Loader2 v-if="busy === 'confirming'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ t('notificationChannels.services.email.confirm.submit') }}
            </Button>
          </div>
        </template>
      </SettingsField>
    </form>
    <p role="status" class="sr-only">{{ progress }}</p>
    <ChannelTextButton ref="again" @click="handleAgain">{{ t('notificationChannels.services.email.confirm.another') }}</ChannelTextButton>
  </SettingsSection>
</template>
