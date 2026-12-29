<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_BODY_VARIABLES, CHANNEL_LIMITS, findChannelBodyFault, type ChannelBodyFault, type ChannelBodyVariable } from '@bookorbit/types'

import { formatNumber } from '@/i18n/formatters'
import { bodyTokens, lastTextEnd, type BodyToken } from '../lib/body-template'
import ChannelNotice from './ChannelNotice.vue'

/** A webhook text of one's own: JSON with variables in it, and what is wrong with it right now. */
const props = defineProps<{
  modelValue: string
  /** What the server said about it, when the form finds nothing. */
  refused: string | null
}>()
const emit = defineEmits<{ 'update:modelValue': [text: string] }>()

const { t } = useI18n()

const INPUT = 'channel-webhook-body'
const COLORS: Record<BodyToken['kind'], string> = {
  key: 'text-[var(--code-name)]',
  string: '',
  other: '',
  // Painted around it and not as space, or the letters would not be under those that are typed.
  variable: 'rounded-xs bg-success/15 text-[var(--code-value)] shadow-[0_0_0_2px_color-mix(in_oklch,var(--success)_15%,transparent)]',
  unknown: 'rounded-xs bg-destructive/15 text-[var(--code-fault)] shadow-[0_0_0_2px_color-mix(in_oklch,var(--destructive)_15%,transparent)]',
}
const REASONS: Record<ChannelBodyFault['reason'], string> = {
  empty: 'empty',
  too_long: 'tooLong',
  unknown_variable: 'unknownVariable',
  not_quoted: 'notQuoted',
  not_json: 'notJson',
}

const input = useTemplateRef<HTMLTextAreaElement>('input')
/** The browser puts the cursor of a box nobody was in somewhere, which is not where anybody wants a variable. */
let wasIn = false

const tokens = computed(() => bodyTokens(props.modelValue))
const problem = computed(() => {
  const fault = findChannelBodyFault(props.modelValue)
  if (!fault) return props.refused
  return t(`notificationChannels.sheet.body.${REASONS[fault.reason]}`, {
    line: formatNumber(fault.line),
    column: formatNumber(fault.column),
    variable: `{{${fault.variable ?? ''}}}`,
    limit: formatNumber(CHANNEL_LIMITS.bodyTemplateLength),
  })
})

function handleInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}
function handleFocus() {
  wasIn = true
}
async function handlePutIn(variable: ChannelBodyVariable) {
  const box = input.value
  if (!box) return
  const text = props.modelValue
  const [start, end] = wasIn ? [box.selectionStart, box.selectionEnd] : [lastTextEnd(text), lastTextEnd(text)]
  const added = `{{${variable}}}`
  box.focus()
  box.setSelectionRange(start, end)
  // As if it was typed, which is all that undo takes back. `handleInput` hears of it like of a key.
  if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, added)) return
  emit('update:modelValue', text.slice(0, start) + added + text.slice(end))
  await nextTick()
  box.setSelectionRange(start + added.length, start + added.length)
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- The box is as high as the colored text under it, whose letters it only lets through. -->
    <div class="grid font-mono text-[12px] leading-[19px] *:col-start-1 *:row-start-1 *:px-3.5 *:py-3" dir="ltr">
      <!-- prettier-ignore -->
      <pre
        class="pointer-events-none min-h-[121px] rounded-md border border-transparent whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
        aria-hidden="true"
      ><span v-for="(token, index) in tokens" :key="index" :class="COLORS[token.kind]">{{ token.text }}</span>&#8203;</pre>
      <textarea
        :id="INPUT"
        ref="input"
        class="settings-control h-full resize-none overflow-hidden rounded-lg bg-transparent font-mono text-[12px] leading-[19px] whitespace-pre-wrap text-transparent caret-foreground [overflow-wrap:anywhere] selection:bg-primary/30 selection:text-transparent"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        :value="modelValue"
        :aria-label="t('notificationChannels.sheet.body.editor')"
        :aria-invalid="problem !== null || undefined"
        :aria-describedby="`${INPUT}-notice ${INPUT}-hint`"
        @input="handleInput"
        @focus="handleFocus"
      />
    </div>
    <p :id="`${INPUT}-hint`" class="-mt-1.5 text-xs text-muted-foreground">{{ t('notificationChannels.sheet.body.noSecrets') }}</p>
    <div role="group" :aria-labelledby="`${INPUT}-variables`" class="flex flex-wrap items-center gap-1.5">
      <span :id="`${INPUT}-variables`" class="me-1 text-xs text-muted-foreground">{{ t('notificationChannels.sheet.body.putIn') }}</span>
      <button
        v-for="variable in CHANNEL_BODY_VARIABLES"
        :key="variable"
        type="button"
        dir="ltr"
        class="inline-flex min-h-6 items-center rounded-sm border border-input px-2 font-mono text-[11.5px] text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="t('notificationChannels.sheet.body.putInVariable', { variable })"
        @click="handlePutIn(variable)"
      >
        {{ variable }}
      </button>
    </div>
    <ChannelNotice :id="`${INPUT}-notice`" :tone="problem === null ? 'ok' : 'err'" data-testid="channel-body-notice">
      {{ problem ?? t('notificationChannels.sheet.body.valid') }}
    </ChannelNotice>
  </div>
</template>
