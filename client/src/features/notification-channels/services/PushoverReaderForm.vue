<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import ChannelSecretField from '../components/ChannelSecretField.vue'
import type { ChannelServiceFormEvents, ChannelServiceFormProps, SecretDraft } from './channel-service'
import type { PushoverReaderDraft } from './pushover'

/** The key of one reader. The application it is used with is the admin's. */
const props = defineProps<ChannelServiceFormProps<PushoverReaderDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<PushoverReaderDraft>>()

const { t } = useI18n()

const problem = computed(() => (props.problems.userKey ? t(props.problems.userKey) : null))

function handleUserKey(userKey: SecretDraft) {
  emit('update:draft', { userKey })
}
</script>

<template>
  <ChannelSecretField
    input-id="channel-pushover-user"
    :model-value="draft.userKey"
    :label="t('notificationChannels.services.pushover.ownKey')"
    required
    :usable="saved?.readerPart?.pushover?.hasSecret === true"
    :hint="t('notificationChannels.services.pushover.ownKeyHint')"
    :error="problem"
    @update:model-value="handleUserKey"
  />
</template>
