<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import SettingsField from '@/features/settings/components/SettingsField.vue'
import { focusField, isKept, type SecretDraft } from '../services/channel-service'
import ChannelSecretInput from './ChannelSecretInput.vue'
import ChannelTextButton from './ChannelTextButton.vue'

/** A secret with its label, its hint and the ways back: to the saved one, or to none at all. */
const props = defineProps<{
  modelValue: SecretDraft
  inputId: string
  label: string
  required?: boolean
  /** Whether there is a saved one that may stay. */
  usable: boolean
  hint?: string
  error?: string | null
  /** What the button says that leaves it out. There is none without it. */
  leaveOut?: string
  /** What the field says once it was left out. */
  noneText?: string
  /** Typed in the open. */
  open?: boolean
  maxlength?: number
  placeholder?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: SecretDraft] }>()

const { t } = useI18n()

const kept = computed(() => isKept(props.modelValue, props.usable))
const canGoBack = computed(() => props.usable && !props.modelValue.keep)

function handleValue(value: SecretDraft) {
  emit('update:modelValue', value)
}
function handleKeep() {
  handleValue({ keep: true, value: '' })
  void focusField(props.inputId)
}
function handleLeaveOut() {
  handleValue({ keep: false, value: '', none: true })
  void focusField(props.inputId)
}
</script>

<template>
  <SettingsField
    :label="label"
    :input-id="inputId"
    :required="required"
    :brief="kept ? t('notificationChannels.form.savedSecret') : hint"
    :error="error"
  >
    <template v-if="$slots.hint && !kept" #hint><slot name="hint" /></template>
    <template #default="{ describedBy, invalid }">
      <ChannelSecretInput
        :input-id="inputId"
        :model-value="modelValue"
        :label="label"
        :saved="usable"
        :none-text="noneText"
        :open="open"
        :maxlength="maxlength"
        :placeholder="placeholder"
        :described-by="describedBy"
        :invalid="invalid"
        @update:model-value="handleValue"
      />
      <div v-if="leaveOut || canGoBack" class="order-last flex flex-wrap gap-x-4 gap-y-1">
        <ChannelTextButton v-if="canGoBack" @click="handleKeep">{{ t('notificationChannels.form.keepSaved') }}</ChannelTextButton>
        <ChannelTextButton v-if="leaveOut" @click="handleLeaveOut">{{ leaveOut }}</ChannelTextButton>
      </div>
    </template>
  </SettingsField>
</template>
