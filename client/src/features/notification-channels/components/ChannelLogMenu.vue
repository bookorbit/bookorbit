<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pencil, RotateCcw } from '@lucide/vue'
import type { ChannelDelivery, SharedChannel } from '@bookorbit/types'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useChannelWords } from '../composables/useChannelWords'
import { deliveryState } from '../lib/channel-status'

/** What can be done with one message of the log. The slot is the button that opens it. */
const props = defineProps<{ delivery: ChannelDelivery; busy: boolean; channel: SharedChannel | null }>()
const emit = defineEmits<{ resend: [delivery: ChannelDelivery]; openChannel: [delivery: ChannelDelivery] }>()

const { t } = useI18n()
const { problem, summary } = useChannelWords()

const state = computed(() => deliveryState(props.delivery))
/** What the line leaves out: a title that was cut, and why the message is not where it should be. */
const cutMessage = computed(() => {
  const { full, short } = summary(props.delivery)
  return full === short ? null : full
})
const reason = computed(() => {
  if (state.value === 'held') return t('notificationChannels.log.heldReason')
  return props.delivery.errorCode === null ? null : problem(props.delivery.errorCode, props.channel?.service ?? null)
})
const sendLabel = computed(() => {
  if (state.value === 'held') return t('notificationChannels.log.sendNow')
  return state.value === 'waiting' || state.value === 'retrying' || state.value === 'sending'
    ? t('notificationChannels.log.tryNow')
    : t('notificationChannels.log.sendAgain')
})

function handleResend() {
  emit('resend', props.delivery)
}
function handleOpenChannel() {
  emit('openChannel', props.delivery)
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child><slot /></DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-64 max-w-[calc(100vw-2rem)]">
      <template v-if="cutMessage || reason">
        <DropdownMenuLabel class="flex flex-col gap-1 text-xs leading-[1.5] font-normal text-muted-foreground">
          <span v-if="cutMessage" class="text-foreground [overflow-wrap:anywhere]">{{ cutMessage }}</span>
          <span v-if="reason">{{ reason }}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
      </template>
      <DropdownMenuItem v-if="!delivery.outOfSight" :disabled="busy || delivery.status === 'sending'" @select="handleResend">
        <RotateCcw :size="15" aria-hidden="true" />{{ sendLabel }}
      </DropdownMenuItem>
      <DropdownMenuItem v-if="channel !== null" @select="handleOpenChannel">
        <Pencil :size="15" aria-hidden="true" />{{ t('notificationChannels.log.openChannel') }}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
