<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ChannelReaderConfig } from '@bookorbit/types'

import SettingsField from '@/features/settings/components/SettingsField.vue'
import type { FieldProblems } from './channel-service'

/** The address readers are shown, which may be another one than BookOrbit sends to. */
const props = defineProps<{ config: ChannelReaderConfig; problems: FieldProblems }>()
const emit = defineEmits<{ 'update:config': [config: ChannelReaderConfig] }>()

const { t } = useI18n()

const problem = computed(() => {
  const key = props.problems['readerConfig.server']
  return key ? t(key) : null
})

function handleServer(event: Event) {
  emit('update:config', { ...props.config, server: (event.target as HTMLInputElement).value })
}
</script>

<template>
  <SettingsField
    :label="t('notificationChannels.services.ntfy.readerServer')"
    input-id="channel-ntfy-reader-server"
    required
    :brief="t('notificationChannels.services.ntfy.readerServerHint')"
    :error="problem"
  >
    <template #default="{ describedBy, invalid }">
      <input
        id="channel-ntfy-reader-server"
        type="url"
        inputmode="url"
        dir="ltr"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        class="settings-control font-mono text-[13px]"
        placeholder="https://ntfy.example.com"
        :value="config.server ?? ''"
        :aria-describedby="describedBy"
        :aria-invalid="invalid || undefined"
        @input="handleServer"
      />
    </template>
  </SettingsField>
</template>
