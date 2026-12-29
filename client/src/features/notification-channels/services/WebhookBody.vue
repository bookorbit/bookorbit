<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_BODY_EXAMPLE, findChannelBodyFault } from '@bookorbit/types'

import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { handleRadioGroupKeydown } from '@/lib/roving-index'
import ChannelBodyEditor from '../components/ChannelBodyEditor.vue'
import ChannelBodySample from '../components/ChannelBodySample.vue'
import type { ChannelServiceBodyProps } from './channel-service'
import type { WebhookDraft } from './webhook'

/** What the address receives: the standard body, or a text of one's own. */
const props = defineProps<ChannelServiceBodyProps<WebhookDraft>>()
const emit = defineEmits<{ 'update:draft': [draft: WebhookDraft] }>()

const { t } = useI18n()

const CHOICES = [
  { own: false, label: 'notificationChannels.sheet.body.standard' },
  { own: true, label: 'notificationChannels.sheet.body.own' },
] as const

const choices = useTemplateRef<HTMLElement>('choices')
const leaving = ref(false)
const body = computed(() => props.draft.body)
const refused = computed(() => (props.problems.bodyTemplate ? t(props.problems.bodyTemplate) : null))
/** A text that is not right yet is not sent, so there is no sample of it. */
const isSent = computed(() => !body.value.own || (refused.value === null && findChannelBodyFault(body.value.text) === null))

function change(next: WebhookDraft['body']) {
  emit('update:draft', { ...props.draft, body: next })
}
function handleChoice(own: boolean) {
  if (own === body.value.own) return
  if (own) change({ own, text: body.value.text || CHANNEL_BODY_EXAMPLE })
  else if (body.value.text.trim() === '' || body.value.text === CHANNEL_BODY_EXAMPLE) change({ own, text: '' })
  else leaving.value = true
}
function handleText(text: string) {
  change({ own: true, text })
}
/** The text stays in the form until it is saved or closed. */
function handleLeave() {
  leaving.value = false
  change({ own: false, text: body.value.text })
}
function handleStay() {
  leaving.value = false
}
/** An arrow key took the focus to the other choice before the question, and the answer decides which one it is. */
function handleAnswered(event: Event) {
  event.preventDefault()
  choices.value?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
}
</script>

<template>
  <div class="flex flex-col gap-3.5">
    <div
      ref="choices"
      role="radiogroup"
      :aria-label="t('notificationChannels.sheet.body.label')"
      class="inline-flex gap-0.5 self-start rounded-md border border-input bg-background p-0.5"
      @keydown="handleRadioGroupKeydown"
    >
      <button
        v-for="choice in CHOICES"
        :key="choice.label"
        type="button"
        role="radio"
        :aria-checked="body.own === choice.own"
        :tabindex="body.own === choice.own ? 0 : -1"
        class="inline-flex min-h-7 items-center rounded-sm px-3 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="body.own === choice.own ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'"
        @click="handleChoice(choice.own)"
      >
        {{ t(choice.label) }}
      </button>
    </div>

    <ChannelBodyEditor v-if="body.own" :model-value="body.text" :refused="refused" @update:model-value="handleText" />
    <!-- Keeps its place, or the form would jump with every key. -->
    <ChannelBodySample
      :class="isSent ? '' : 'invisible'"
      :kind="kind"
      :locale="locale"
      :hide-details="hideDetails"
      :link-base="linkBase"
      :template="body.own ? body.text : null"
    />

    <ConfirmDialog
      :open="leaving"
      :title="t('notificationChannels.sheet.body.leaveTitle')"
      :description="t('notificationChannels.sheet.body.leaveDescription')"
      :confirm-label="t('notificationChannels.sheet.body.leaveConfirm')"
      @confirm="handleLeave"
      @cancel="handleStay"
      @close-auto-focus="handleAnswered"
    />
  </div>
</template>
