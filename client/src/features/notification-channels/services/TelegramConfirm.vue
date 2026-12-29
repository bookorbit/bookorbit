<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDocumentVisibility, useTimeoutFn, useWindowFocus } from '@vueuse/core'
import { toast } from 'vue-sonner'
import { ExternalLink, Loader2 } from '@lucide/vue'
import type { ChannelTelegramLink } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import SettingsSection from '@/features/settings/components/SettingsSection.vue'
import { formatDate } from '@/i18n/formatters'
import { errorMessage } from '@/lib/api-json'
import { checkTelegramLink, createTelegramLink } from '../api/telegram-chats'
import ChannelTextButton from '../components/ChannelTextButton.vue'
import { isPassing, type ChannelConfirmEvents, type ChannelConfirmProps } from './channel-service'

/** The reader starts the bot with a link that only they have, which tells it whose chat it is in. */
const props = defineProps<ChannelConfirmProps>()
const emit = defineEmits<ChannelConfirmEvents>()

const { t } = useI18n()

const link = ref<ChannelTelegramLink | null>(null)
const expired = ref(false)
const opened = ref(false)
const making = ref(false)
const checking = ref(false)
const notYet = ref(false)
const failure = ref<string | null>(null)
const opener = useTemplateRef<HTMLAnchorElement>('opener')

const about = computed(() =>
  t(`notificationChannels.services.telegram.confirm.${props.channel.readerPart?.telegram?.chat ? 'aboutAnother' : 'about'}`),
)
const hint = computed(() => {
  if (expired.value) return t('notificationChannels.services.telegram.confirm.expired')
  if (!link.value) return making.value ? t('notificationChannels.services.telegram.confirm.opening') : ''
  const time = formatDate(new Date(link.value.expiresAt), { hour: 'numeric', minute: '2-digit' })
  return t('notificationChannels.services.telegram.confirm.validUntil', { time })
})
const problem = computed(() => failure.value ?? (notYet.value ? t('notificationChannels.services.telegram.confirm.notYet') : null))

const { start: expireLater } = useTimeoutFn(
  () => {
    link.value = null
    expired.value = true
  },
  () => (link.value ? Math.max(0, Date.parse(link.value.expiresAt) - Date.now()) : 0),
  { immediate: false },
)

async function makeLink() {
  if (making.value) return
  making.value = true
  failure.value = null
  try {
    link.value = await createTelegramLink(props.channel.id)
    expired.value = opened.value = notYet.value = false
    expireLater()
  } catch (reason) {
    refuse(reason, 'notificationChannels.failures.link')
  } finally {
    making.value = false
  }
}
onMounted(() => {
  opener.value?.focus()
  void makeLink()
})

async function check() {
  if (checking.value) return
  checking.value = true
  failure.value = null
  try {
    const { found, channel } = await checkTelegramLink(props.channel.id)
    if (found) {
      toast.success(t('notificationChannels.services.telegram.confirm.done', { name: channel.name }))
      emit('confirmed', channel)
    } else {
      notYet.value = true
    }
  } catch (reason) {
    refuse(reason, 'notificationChannels.failures.look')
  } finally {
    checking.value = false
  }
}

function refuse(reason: unknown, fallbackKey: string) {
  if (isPassing(reason)) failure.value = errorMessage(reason, fallbackKey)
  else emit('refused', reason)
}

// Back from Telegram, which is another tab, another window, or another app.
const visibility = useDocumentVisibility()
const focused = useWindowFocus()
watch([visibility, focused], ([isVisible, isFocused]) => {
  if (opened.value && isVisible === 'visible' && isFocused) void check()
})

function handleOpened(event: Event) {
  if (!link.value) event.preventDefault()
  else opened.value = true
}
function handleNewLink() {
  void makeLink()
  opener.value?.focus()
}
function handleCheck() {
  void check()
}
</script>

<template>
  <SettingsSection :title="t('notificationChannels.services.telegram.confirm.title')" :brief="about">
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap gap-2">
        <!-- The same element before and after the link is made, so the focus stays on it. -->
        <Button size="sm" as-child class="aria-disabled:cursor-default aria-disabled:opacity-50">
          <a
            ref="opener"
            role="link"
            tabindex="0"
            target="_blank"
            rel="noopener noreferrer"
            :href="link?.url"
            :aria-disabled="link === null"
            @click="handleOpened"
          >
            <Loader2 v-if="making" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            <ExternalLink v-else :size="14" aria-hidden="true" />
            {{ t('notificationChannels.services.telegram.confirm.open') }}
          </a>
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          class="aria-disabled:cursor-default aria-disabled:opacity-50"
          :aria-disabled="checking"
          @click="handleCheck"
        >
          <Loader2 v-if="checking" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('notificationChannels.services.telegram.confirm.check') }}
        </Button>
      </div>
      <p class="settings-hint mt-0 min-h-4">{{ hint }}</p>
      <ChannelTextButton v-if="link === null && !making" @click="handleNewLink">
        {{ t('notificationChannels.services.telegram.confirm.newLink') }}
      </ChannelTextButton>
      <p role="status" class="min-h-4 text-xs text-destructive">
        <span v-if="checking" class="text-muted-foreground">{{ t('notificationChannels.services.telegram.confirm.checking') }}</span>
        <template v-else>{{ problem }}</template>
      </p>
    </div>
  </SettingsSection>
</template>
