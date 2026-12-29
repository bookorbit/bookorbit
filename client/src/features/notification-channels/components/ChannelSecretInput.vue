<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Copy } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import { copyToClipboard } from '@/lib/clipboard'
import { SECRET_INPUT_ATTRS } from '@/lib/secret-input'
import type { SecretDraft } from '../services/channel-service'
import ChannelSwapLabel from './ChannelSwapLabel.vue'

/**
 * A field the server only ever takes. What is saved shows as set and can be replaced, never read;
 * Show and Copy are for what was just typed.
 */
const props = withDefaults(
  defineProps<{
    modelValue: SecretDraft
    inputId: string
    /** Names the buttons for somebody who cannot see which field they stand beside. */
    label: string
    /** Whether there is a saved one that may stay. */
    saved: boolean
    /** What the saved one shows as. */
    savedText?: string
    /** What it says when it was left out on purpose. */
    noneText?: string
    /** Typed in the open, such as an address. */
    open?: boolean
    copyable?: boolean
    placeholder?: string
    maxlength?: number
    describedBy?: string
    invalid?: boolean
    ariaLabel?: string
  }>(),
  {
    savedText: '••••••••••••••••••••',
    noneText: '',
    open: false,
    copyable: false,
    placeholder: '',
    maxlength: undefined,
    describedBy: undefined,
    invalid: false,
    ariaLabel: undefined,
  },
)
const emit = defineEmits<{ 'update:modelValue': [value: SecretDraft] }>()

const { t } = useI18n()

const input = useTemplateRef<HTMLInputElement>('input')
const visible = ref(false)
const kept = computed(() => props.saved && props.modelValue.keep)
/** Nothing to type here until it is replaced. */
const settled = computed(() => kept.value || props.modelValue.none === true)

async function handleReplace() {
  emit('update:modelValue', { keep: false, value: '' })
  await nextTick()
  input.value?.focus()
}
function handleInput(event: Event) {
  emit('update:modelValue', { keep: false, value: (event.target as HTMLInputElement).value })
}
function handleToggleVisible() {
  visible.value = !visible.value
}
async function handleCopy() {
  if (await copyToClipboard(props.modelValue.value)) toast.success(t('notificationChannels.form.copied'))
  else toast.error(t('notificationChannels.form.copyFailed'))
}
</script>

<template>
  <div class="flex min-w-0 gap-2">
    <input
      v-if="settled"
      :id="inputId"
      type="text"
      readonly
      :dir="kept ? 'ltr' : undefined"
      class="settings-control min-w-0 text-[13px] text-muted-foreground"
      :class="kept ? 'font-mono' : ''"
      :value="kept ? savedText : noneText"
      :aria-label="ariaLabel"
      :aria-describedby="describedBy"
      :aria-invalid="invalid || undefined"
    />
    <input
      v-else
      :id="inputId"
      ref="input"
      v-bind="SECRET_INPUT_ATTRS"
      type="text"
      dir="ltr"
      class="settings-control min-w-0 font-mono text-[13px]"
      :class="{ 'input-secret': !open && !visible && modelValue.value !== '' }"
      :value="modelValue.value"
      :placeholder="placeholder"
      :maxlength="maxlength"
      :aria-label="ariaLabel"
      :aria-describedby="describedBy"
      :aria-invalid="invalid || undefined"
      @input="handleInput"
    />
    <Button
      v-if="settled"
      size="sm"
      variant="outline"
      type="button"
      class="h-9 shrink-0"
      :aria-label="t('notificationChannels.form.replaceField', { field: label })"
      @click="handleReplace"
    >
      {{ t('notificationChannels.form.replace') }}
    </Button>
    <template v-else>
      <Button
        v-if="!open"
        size="sm"
        variant="outline"
        type="button"
        class="h-9 shrink-0"
        :aria-label="t(visible ? 'notificationChannels.form.hideField' : 'notificationChannels.form.showField', { field: label })"
        @click="handleToggleVisible"
      >
        <ChannelSwapLabel :first="t('common.show')" :second="t('common.hide')" :show-second="visible" />
      </Button>
      <Button v-if="copyable" size="sm" variant="outline" type="button" class="h-9 shrink-0" :disabled="modelValue.value === ''" @click="handleCopy">
        <Copy :size="14" aria-hidden="true" />
        <span class="max-sm:sr-only">{{ t('notificationChannels.form.copy') }}</span>
      </Button>
    </template>
  </div>
</template>
