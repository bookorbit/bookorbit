<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookHeadphones, Check } from '@lucide/vue'
import type { BookRequestMediaKind } from '@bookorbit/types'
import { REQUEST_CHOICES, type RequestForm } from '../composables/useRequestForm'
import { requestMediaIcon } from '../requestMedia'
import type { RequestChoice } from '../requestSetup'

const props = withDefaults(defineProps<{ form: RequestForm; owned?: readonly BookRequestMediaKind[] }>(), { owned: () => [] })
const { t } = useI18n()

const library = computed(() => props.form.destination.value?.name ?? '')

function icon(choice: RequestChoice) {
  return choice === 'pair' ? BookHeadphones : requestMediaIcon(choice)
}

function label(choice: RequestChoice): string {
  return choice === 'pair' ? t('bookRequests.search.pair.choice') : t(`bookRequests.mediaKind.${choice}`)
}

function unavailable(choice: RequestChoice): boolean {
  return !props.form.isChoiceAvailable(choice)
}

function isOwned(choice: RequestChoice): boolean {
  return choice !== 'pair' && props.owned.includes(choice)
}

function choose(choice: RequestChoice) {
  props.form.chooseFormat(choice)
}
</script>

<template>
  <div
    role="group"
    :aria-label="t('bookRequests.search.mediaKindLabel')"
    class="flex h-[42px] gap-0.5 rounded-[10px] border border-border bg-background p-[3px] sm:h-[38px]"
  >
    <button
      v-for="choice in REQUEST_CHOICES"
      :key="choice"
      type="button"
      class="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[7px] text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 motion-reduce:transition-none"
      :class="
        form.choice.value === choice ? 'bg-card text-primary shadow-sm dark:bg-muted dark:shadow-none' : 'text-foreground enabled:hover:bg-accent'
      "
      :aria-pressed="form.choice.value === choice"
      :disabled="unavailable(choice)"
      :title="unavailable(choice) ? t('bookRequests.setup.unavailable', { library }) : undefined"
      @click="choose(choice)"
    >
      <component :is="icon(choice)" class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="truncate">{{ label(choice) }}</span>
      <template v-if="isOwned(choice)">
        <Check class="size-3.5 shrink-0 text-success" aria-hidden="true" />
        <span class="sr-only">{{ t('bookRequests.search.pair.state.owned') }}</span>
      </template>
    </button>
  </div>
</template>
