<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_LIMITS } from '@bookorbit/types'

import SettingsField from '@/features/settings/components/SettingsField.vue'
import ChannelSecretField from '../components/ChannelSecretField.vue'
import ChannelTextButton from '../components/ChannelTextButton.vue'
import ChannelTextInput from '../components/ChannelTextInput.vue'
import { canKeepPassword, isPasswordOpen, keepsApprise, type AppriseDraft } from './apprise'
import { focusField, type ChannelServiceFormEvents, type ChannelServiceFormProps, type SecretDraft } from './channel-service'

const props = defineProps<ChannelServiceFormProps<AppriseDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<AppriseDraft>>()

const { t } = useI18n()

const USERNAME = 'channel-apprise-username'

const keepsKey = computed(() => keepsApprise(props.draft, props.saved))
const keyHint = computed(() =>
  props.saved?.apprise?.hasSecret && !keepsKey.value && !props.draft.key.value
    ? t('notificationChannels.services.apprise.keyAgain', { server: props.saved.apprise.server })
    : undefined,
)
const canKeep = computed(() => canKeepPassword(props.draft, props.saved))
const mayLeaveOut = computed(() => isPasswordOpen(props.draft, props.saved))

/** Most servers at home ask for none. */
const asked = ref(false)
const hasLogin = computed(() => {
  const { draft, problems, saved } = props
  return Boolean(asked.value || draft.username || draft.password.value || saved?.apprise?.hasPassword || problems.username || problems.password)
})

const problem = (field: string) => (props.problems[field] ? t(props.problems[field]) : null)

function change(part: Partial<AppriseDraft>) {
  emit('update:draft', { ...props.draft, ...part })
}
function handleServer(server: string) {
  change({ server })
}
function handleKey(key: SecretDraft) {
  change({ key })
}
function handleTags(tags: string) {
  change({ tags })
}
function handleUsername(username: string) {
  change({ username })
}
function handlePassword(password: SecretDraft) {
  change({ password })
}
function handleLogin() {
  asked.value = true
  void focusField(USERNAME)
}
</script>

<template>
  <div class="grid items-start gap-4 sm:grid-cols-2">
    <SettingsField :label="t('notificationChannels.services.apprise.server')" input-id="channel-apprise-server" required :error="problem('server')">
      <template #default="{ describedBy, invalid }">
        <ChannelTextInput
          input-id="channel-apprise-server"
          type="url"
          placeholder="http://apprise.home.lan:8000"
          :model-value="draft.server"
          :described-by="describedBy"
          :invalid="invalid"
          @update:model-value="handleServer"
        />
      </template>
    </SettingsField>
    <ChannelSecretField
      input-id="channel-apprise-key"
      :model-value="draft.key"
      :label="t('notificationChannels.services.apprise.key')"
      required
      open
      :usable="keepsKey"
      :hint="keyHint"
      :error="problem('key')"
      :maxlength="CHANNEL_LIMITS.appriseKeyLength"
      @update:model-value="handleKey"
    />
  </div>

  <SettingsField
    :label="t('notificationChannels.services.apprise.tags')"
    input-id="channel-apprise-tags"
    :brief="t('notificationChannels.services.apprise.tagsHint')"
    :error="problem('tags')"
  >
    <template #default="{ describedBy, invalid }">
      <ChannelTextInput
        input-id="channel-apprise-tags"
        :placeholder="t('notificationChannels.services.apprise.allTags')"
        :model-value="draft.tags"
        :maxlength="CHANNEL_LIMITS.appriseTagsLength"
        :described-by="describedBy"
        :invalid="invalid"
        @update:model-value="handleTags"
      />
    </template>
  </SettingsField>

  <div v-if="hasLogin" class="grid items-start gap-4 sm:grid-cols-2">
    <SettingsField
      :label="t('notificationChannels.services.apprise.username')"
      :input-id="USERNAME"
      :brief="t('notificationChannels.services.apprise.loginHint')"
      :error="problem('username')"
    >
      <template #default="{ describedBy, invalid }">
        <ChannelTextInput
          :input-id="USERNAME"
          :model-value="draft.username"
          :maxlength="CHANNEL_LIMITS.userNameLength"
          :described-by="describedBy"
          :invalid="invalid"
          @update:model-value="handleUsername"
        />
      </template>
    </SettingsField>
    <ChannelSecretField
      input-id="channel-apprise-password"
      :model-value="draft.password"
      :label="t('notificationChannels.services.apprise.password')"
      :usable="canKeep"
      :error="problem('password')"
      :leave-out="mayLeaveOut ? t('notificationChannels.services.apprise.withoutPassword') : undefined"
      :none-text="t('notificationChannels.services.apprise.withoutPassword')"
      :maxlength="CHANNEL_LIMITS.tokenLength"
      @update:model-value="handlePassword"
    />
  </div>
  <ChannelTextButton v-else @click="handleLogin">{{ t('notificationChannels.services.apprise.login') }}</ChannelTextButton>
</template>
