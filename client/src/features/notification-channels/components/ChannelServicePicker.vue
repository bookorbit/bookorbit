<script setup lang="ts">
import { useId } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { ChannelKind } from '@bookorbit/types'

import { useChannelWords } from '../composables/useChannelWords'
import { choiceKey, type ChannelChoice, type ChannelChoiceGroup } from '../lib/channel-choices'
import ChannelTile from './ChannelTile.vue'

defineProps<{ kind: ChannelKind; groups: readonly ChannelChoiceGroup[] }>()
const emit = defineEmits<{ pick: [choice: ChannelChoice] }>()

const { t } = useI18n()
const { serviceName, choiceAbout } = useChannelWords()

/** Also shown on the page behind the sheet. */
const headingId = useId()

/** The last one of an odd number takes the whole line. */
function spans(choices: readonly ChannelChoice[], index: number): boolean {
  return choices.length % 2 === 1 && index === choices.length - 1
}
function handlePick(choice: ChannelChoice) {
  emit('pick', choice)
}
</script>

<template>
  <section v-for="group in groups" :key="group.id" class="flex flex-col gap-2.5" :aria-labelledby="`${headingId}-${group.id}`">
    <h3 :id="`${headingId}-${group.id}`" class="settings-group-label mb-0">{{ t(`notificationChannels.sheet.groups.${group.id}`) }}</h3>
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <button
        v-for="(choice, index) in group.choices"
        :key="choiceKey(choice)"
        type="button"
        class="flex min-h-[68px] min-w-0 items-center gap-3 rounded-lg border border-border bg-card p-3 text-start transition-colors outline-none hover:border-ring focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-[76px]"
        :class="spans(group.choices, index) ? 'sm:col-span-full' : ''"
        :data-testid="`channel-service-${choiceKey(choice)}`"
        @click="handlePick(choice)"
      >
        <ChannelTile :service="choice.service" />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-medium text-foreground">{{ serviceName(choice.service) }}</span>
          <span class="mt-0.5 block text-xs leading-[1.45] [overflow-wrap:anywhere] text-muted-foreground">{{ choiceAbout(choice, kind) }}</span>
        </span>
        <ChevronRight :size="16" class="shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden="true" />
      </button>
    </div>
  </section>
</template>
