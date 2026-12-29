<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_LIMITS } from '@bookorbit/types'

import ChannelSecretField from '../components/ChannelSecretField.vue'
import type { AppriseReaderDraft } from './apprise'
import type { ChannelServiceFormEvents, ChannelServiceFormProps, SecretDraft } from './channel-service'

/** A configuration of one reader on the server of the admin. */
const props = defineProps<ChannelServiceFormProps<AppriseReaderDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<AppriseReaderDraft>>()

const { t } = useI18n()

const problem = computed(() => (props.problems.key ? t(props.problems.key) : null))

function handleKey(key: SecretDraft) {
  emit('update:draft', { key })
}
</script>

<template>
  <ChannelSecretField
    input-id="channel-apprise-key"
    :model-value="draft.key"
    :label="t('notificationChannels.services.apprise.ownKey')"
    required
    open
    :usable="saved?.readerPart?.apprise?.hasSecret === true"
    :hint="t('notificationChannels.services.apprise.ownKeyHint')"
    :error="problem"
    :maxlength="CHANNEL_LIMITS.appriseKeyLength"
    @update:model-value="handleKey"
  />
</template>
