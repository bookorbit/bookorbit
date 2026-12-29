<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ChannelReaderConfig, ChannelService } from '@bookorbit/types'

import SettingsSection from '@/features/settings/components/SettingsSection.vue'
import SettingsToggleField from '@/features/settings/components/SettingsToggleField.vue'
import type { SharedChannelDraft } from '../lib/channel-draft'
import { serviceDefinition, type FieldProblems } from '../services'

/** Whether readers can send through a shared channel, and what they are told about it. */
const props = defineProps<{ service: ChannelService; draft: SharedChannelDraft; problems: FieldProblems }>()
const emit = defineEmits<{ 'update:draft': [draft: SharedChannelDraft] }>()

const { t } = useI18n()

const config = useTemplateRef<HTMLElement>('config')

const configForm = computed(() => serviceDefinition(props.service)?.sharing?.configForm)

async function handleOpen(openToReaders: boolean) {
  emit('update:draft', { ...props.draft, openToReaders })
  await nextTick()
  // It is the end of the sheet, so what opens there would be out of sight.
  config.value?.scrollIntoView({ block: 'nearest' })
}
function handleConfig(readerConfig: ChannelReaderConfig) {
  emit('update:draft', { ...props.draft, readerConfig })
}
</script>

<template>
  <SettingsSection :title="t('notificationChannels.sheet.readers')">
    <SettingsToggleField
      :model-value="draft.openToReaders"
      :label="t(`notificationChannels.services.${service}.openToReaders`)"
      :brief="t(`notificationChannels.services.${service}.openToReadersHint`)"
      input-id="channel-open-to-readers"
      @update:model-value="handleOpen"
    />
    <div v-if="configForm && draft.openToReaders" ref="config" class="scroll-mb-5 sm:ps-[2.875rem]">
      <component :is="configForm" :config="draft.readerConfig" :problems="problems" @update:config="handleConfig" />
    </div>
  </SettingsSection>
</template>
