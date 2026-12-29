<script setup lang="ts">
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Copy, Shuffle } from '@lucide/vue'

import { Button } from '@/components/ui/button'
import SettingsField from '@/features/settings/components/SettingsField.vue'
import { formatNumber } from '@/i18n/formatters'
import { copyToClipboard } from '@/lib/clipboard'
import type { ChannelServiceFormEvents, ChannelServiceFormProps } from './channel-service'
import { suggestTopic, type NtfyReaderDraft } from './ntfy-sharing'

/** The topic on a shared server, and what to enter on the phone. */
const props = defineProps<ChannelServiceFormProps<NtfyReaderDraft>>()
const emit = defineEmits<ChannelServiceFormEvents<NtfyReaderDraft>>()

const { t } = useI18n()

const TOPIC = 'channel-ntfy-topic'
const headingId = useId()

const problem = computed(() => (props.problems.topic ? t(props.problems.topic) : null))
const steps = computed<{ id: string; label: string; value: string | null }[]>(() => [
  { id: 'install', label: t('notificationChannels.services.ntfy.install'), value: null },
  { id: 'server', label: t('notificationChannels.form.server'), value: props.context.shared?.readerConfig.server ?? '' },
  { id: 'topic', label: t('notificationChannels.form.topic'), value: props.draft.topic.trim() },
])

function handleTopic(event: Event) {
  emit('update:draft', { topic: (event.target as HTMLInputElement).value })
}
function handleAnother() {
  emit('update:draft', { topic: suggestTopic(props.context.username) })
}
async function handleCopy(value: string) {
  if (await copyToClipboard(value)) toast.success(t('notificationChannels.form.copied'))
  else toast.error(t('notificationChannels.form.copyFailed'))
}
</script>

<template>
  <!-- Without the shared channel nothing about this one can change any more. -->
  <SettingsField
    :label="t('notificationChannels.form.topic')"
    :input-id="TOPIC"
    required
    :brief="context.shared ? t('notificationChannels.form.topicHint') : undefined"
    :error="problem"
  >
    <template #default="{ describedBy, invalid }">
      <div class="flex min-w-0 gap-2">
        <input
          :id="TOPIC"
          type="text"
          dir="ltr"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          class="settings-control min-w-0 font-mono text-[13px]"
          :class="context.shared ? '' : 'text-muted-foreground'"
          :readonly="context.shared === null"
          :value="draft.topic"
          :aria-describedby="describedBy"
          :aria-invalid="invalid || undefined"
          @input="handleTopic"
        />
        <Button
          v-if="context.shared"
          size="sm"
          variant="outline"
          type="button"
          class="h-9 shrink-0 max-sm:w-10 max-sm:px-0"
          :aria-label="t('notificationChannels.form.anotherTopic')"
          @click="handleAnother"
        >
          <Shuffle :size="14" aria-hidden="true" />
          <span class="max-sm:hidden">{{ t('notificationChannels.form.another') }}</span>
        </Button>
      </div>
    </template>
  </SettingsField>

  <section v-if="context.shared" class="mt-2 flex flex-col gap-3" :aria-labelledby="headingId">
    <h3 :id="headingId" class="settings-group-label mb-0">{{ t('notificationChannels.services.ntfy.app') }}</h3>
    <ol class="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card shadow-xs">
      <li v-for="(step, index) in steps" :key="step.id" class="flex min-h-12 items-center gap-3 py-1.5 ps-3.5 pe-2.5">
        <!-- The list counts by itself for whoever hears it. -->
        <span
          class="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground"
          aria-hidden="true"
          >{{ formatNumber(index + 1) }}</span
        >
        <span class="text-[13px] text-foreground">{{ step.label }}</span>
        <span
          v-if="step.value !== null"
          class="ms-auto min-w-0 text-end font-mono text-[12.5px] [overflow-wrap:anywhere] text-foreground"
          :data-testid="`ntfy-app-${step.id}`"
          ><bdi dir="ltr">{{ step.value }}</bdi></span
        >
        <Button
          v-if="step.value !== null"
          size="icon-sm"
          variant="ghost"
          type="button"
          class="size-8 shrink-0"
          :aria-label="t('notificationChannels.form.copyField', { field: step.label })"
          :disabled="step.value === ''"
          @click="handleCopy(step.value)"
        >
          <Copy :size="15" aria-hidden="true" />
        </Button>
      </li>
    </ol>
  </section>
</template>
