<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_LIMITS } from '@bookorbit/types'

import ChannelSecretField from '../components/ChannelSecretField.vue'
import type { ChannelServiceFormEvents, ChannelServiceFormProps, SecretDraft } from './channel-service'
import type { DiscordDraft } from './discord'

const props = defineProps<ChannelServiceFormProps<DiscordDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<DiscordDraft>>()

const { t } = useI18n()

const problem = computed(() => (props.problems.url ? t(props.problems.url) : null))

function handleUrl(url: SecretDraft) {
  emit('update:draft', { url })
}
</script>

<template>
  <ChannelSecretField
    input-id="channel-discord-url"
    :model-value="draft.url"
    :label="t('notificationChannels.services.discord.url')"
    required
    :usable="saved?.discord?.hasSecret === true"
    :hint="t('notificationChannels.services.discord.urlHint')"
    :error="problem"
    :maxlength="CHANNEL_LIMITS.urlLength"
    @update:model-value="handleUrl"
  />
</template>
