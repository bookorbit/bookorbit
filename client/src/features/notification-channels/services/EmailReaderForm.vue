<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_LIMITS } from '@bookorbit/types'

import SettingsField from '@/features/settings/components/SettingsField.vue'
import ChannelTextInput from '../components/ChannelTextInput.vue'
import type { ChannelServiceFormEvents, ChannelServiceFormProps } from './channel-service'
import type { EmailReaderDraft } from './email'

/** The address of one reader. It gets nothing but a code until that was typed in. */
const props = defineProps<ChannelServiceFormProps<EmailReaderDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<EmailReaderDraft>>()

const { t } = useI18n()

const ADDRESS = 'channel-email-address'

const problem = computed(() => (props.problems.address ? t(props.problems.address) : null))
const hint = computed(() => {
  if (!props.context.shared) return undefined
  const isConfirmed = props.saved?.confirmed === true && props.draft.address.trim() === props.saved.readerPart?.email?.address
  return t(isConfirmed ? 'notificationChannels.services.email.addressConfirmed' : 'notificationChannels.services.email.addressHint')
})

function handleAddress(address: string) {
  emit('update:draft', { address })
}
</script>

<template>
  <!-- Without the shared channel nothing about this one can change any more. -->
  <SettingsField :label="t('notificationChannels.services.email.address')" :input-id="ADDRESS" required :brief="hint" :error="problem">
    <template #default="{ describedBy, invalid }">
      <ChannelTextInput
        :input-id="ADDRESS"
        type="email"
        placeholder="name@example.com"
        :model-value="draft.address"
        :maxlength="CHANNEL_LIMITS.emailAddressLength"
        :readonly="context.shared === null"
        :described-by="describedBy"
        :invalid="invalid"
        @update:model-value="handleAddress"
      />
    </template>
  </SettingsField>
</template>
