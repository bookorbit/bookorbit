<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CHANNEL_SAMPLES,
  channelBodyValues,
  channelMessagePath,
  channelWebhookBody,
  fillChannelBody,
  hideChannelDetails,
  type ChannelKind,
  type Locale,
} from '@bookorbit/types'

import { useChannelWords } from '../composables/useChannelWords'
import { useShownLocale } from '../composables/useShownLocale'
import { jsonTokens, prettyJson, type JsonToken } from '../lib/json-tokens'

/** What a program at the other end receives, made by the function that makes the real one. */
const props = defineProps<{
  kind: ChannelKind
  hideDetails: boolean
  linkBase: string | null
  /** The words in a text of one's own are in it. The standard body has none. */
  locale: Locale
  /** A text of one's own, filled in as it is. */
  template: string | null
}>()

const { t } = useI18n()
const { message } = useChannelWords()
const shownLocale = useShownLocale(() => props.locale)

const SAMPLE_TIME = '2026-12-27T14:02:11Z'
const COLORS: Record<JsonToken['kind'], string> = {
  key: 'text-[var(--code-name)]',
  string: 'text-[var(--code-value)]',
  other: '',
}

const tokens = computed(() => {
  const { event, facts, count } = CHANNEL_SAMPLES[props.kind]
  const [sample = {}] = facts
  const { hideDetails } = props
  const shown = hideDetails ? hideChannelDetails(sample) : sample
  const url = props.linkBase === null ? null : `${props.linkBase}${channelMessagePath(event, facts)}`
  if (props.template === null) return jsonTokens(prettyJson(channelWebhookBody(event, shown, { url, timestamp: SAMPLE_TIME })))
  const words = message({ event, facts: [shown], count, hideDetails }, shownLocale.value)
  return jsonTokens(fillChannelBody(props.template, channelBodyValues(event, shown, { message: words, url })))
})
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <p v-if="template !== null" class="text-xs text-muted-foreground">{{ t('notificationChannels.sheet.body.sample') }}</p>
    <!-- prettier-ignore -->
    <pre
      dir="ltr"
      role="group"
      :aria-label="t('notificationChannels.sheet.sampleLabel')"
      class="rounded-lg border border-border bg-background px-3.5 py-3 font-mono text-[12px] leading-[19px] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
      :class="template === null ? 'min-h-[195px]' : 'min-h-[45px]'"
      data-testid="channel-body-sample"
    ><span v-for="(token, index) in tokens" :key="index" :class="COLORS[token.kind]">{{ token.text }}</span></pre>
    <p v-if="template === null" class="text-xs text-muted-foreground">{{ t('notificationChannels.sheet.receivesHint') }}</p>
  </div>
</template>
