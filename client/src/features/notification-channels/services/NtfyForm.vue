<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import SettingsField from '@/features/settings/components/SettingsField.vue'
import ChannelSecretField from '../components/ChannelSecretField.vue'
import { SECRET_AGAIN, type ChannelServiceFormEvents, type ChannelServiceFormProps, type SecretDraft } from './channel-service'
import { canKeepNtfyToken, isNtfyTokenOpen, isPublicNtfy, type NtfyDraft } from './ntfy'

const props = defineProps<ChannelServiceFormProps<NtfyDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<NtfyDraft>>()

const { t } = useI18n()

const TOKEN = 'channel-ntfy-token'

const canKeep = computed(() => canKeepNtfyToken(props.draft, props.saved))
/** A token is saved, and nothing says yet what becomes of it. */
const tokenOpen = computed(() => isNtfyTokenOpen(props.draft, props.saved))
const mayLeaveOut = computed(() => tokenOpen.value || (!props.draft.token.none && props.problems.token === SECRET_AGAIN))
const tokenHint = computed(() => {
  if (props.draft.token.none) return t('notificationChannels.form.withoutTokenHint')
  if (!tokenOpen.value) return t('notificationChannels.form.tokenHint')
  if (canKeep.value) return t('notificationChannels.form.tokenReplace')
  return t('notificationChannels.form.tokenOtherServer', { server: props.saved?.ntfy?.server ?? '' })
})
const problem = (field: string) => (props.problems[field] ? t(props.problems[field]) : null)

function handleServer(event: Event) {
  emit('update:draft', { ...props.draft, server: (event.target as HTMLInputElement).value })
}
function handleTopic(event: Event) {
  emit('update:draft', { ...props.draft, topic: (event.target as HTMLInputElement).value })
}
function handleToken(token: SecretDraft) {
  emit('update:draft', { ...props.draft, token })
}
</script>

<template>
  <div class="grid items-start gap-4 sm:grid-cols-2">
    <SettingsField
      :label="t('notificationChannels.form.server')"
      input-id="channel-ntfy-server"
      required
      :brief="isPublicNtfy(draft.server) ? t('notificationChannels.form.publicServer') : undefined"
      :error="problem('server')"
    >
      <template #default="{ describedBy, invalid }">
        <input
          id="channel-ntfy-server"
          type="url"
          inputmode="url"
          dir="ltr"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          class="settings-control font-mono text-[13px]"
          placeholder="https://ntfy.example.com"
          :value="draft.server"
          :aria-describedby="describedBy"
          :aria-invalid="invalid || undefined"
          @input="handleServer"
        />
      </template>
    </SettingsField>
    <SettingsField :label="t('notificationChannels.form.topic')" input-id="channel-ntfy-topic" required :error="problem('topic')">
      <template #default="{ describedBy, invalid }">
        <input
          id="channel-ntfy-topic"
          type="text"
          dir="ltr"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          class="settings-control font-mono text-[13px]"
          placeholder="bookorbit"
          :value="draft.topic"
          :aria-describedby="describedBy"
          :aria-invalid="invalid || undefined"
          @input="handleTopic"
        />
      </template>
    </SettingsField>
  </div>

  <ChannelSecretField
    :input-id="TOKEN"
    :model-value="draft.token"
    :label="t('notificationChannels.form.token')"
    :usable="canKeep"
    :hint="tokenHint"
    :error="problem('token')"
    :leave-out="mayLeaveOut ? t('notificationChannels.form.sendWithoutToken') : undefined"
    :none-text="t('notificationChannels.form.withoutToken')"
    @update:model-value="handleToken"
  />
</template>
