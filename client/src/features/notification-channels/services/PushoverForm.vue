<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import ChannelSecretField from '../components/ChannelSecretField.vue'
import type { ChannelServiceFormEvents, ChannelServiceFormProps, SecretDraft } from './channel-service'
import type { PushoverDraft } from './pushover'

const props = defineProps<ChannelServiceFormProps<PushoverDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<PushoverDraft>>()

const { t } = useI18n()

const usable = computed(() => props.saved?.pushover?.hasSecret === true)
const problem = (field: string) => (props.problems[field] ? t(props.problems[field]) : null)

function handleToken(applicationToken: SecretDraft) {
  emit('update:draft', { ...props.draft, applicationToken })
}
function handleUserKey(userKey: SecretDraft) {
  emit('update:draft', { ...props.draft, userKey })
}
</script>

<template>
  <ChannelSecretField
    input-id="channel-pushover-token"
    :model-value="draft.applicationToken"
    :label="t('notificationChannels.services.pushover.token')"
    required
    :usable="usable"
    :hint="t('notificationChannels.services.pushover.tokenHint')"
    :error="problem('applicationToken')"
    @update:model-value="handleToken"
  />
  <ChannelSecretField
    input-id="channel-pushover-user"
    :model-value="draft.userKey"
    :label="t('notificationChannels.services.pushover.userKey')"
    required
    :usable="usable"
    :hint="t('notificationChannels.services.pushover.userKeyHint')"
    :error="problem('userKey')"
    @update:model-value="handleUserKey"
  />
</template>
