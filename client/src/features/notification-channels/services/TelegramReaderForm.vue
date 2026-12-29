<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
import type { ChannelServiceFormEvents, ChannelServiceFormProps } from './channel-service'
import { CHAT_ICONS } from './telegram'

/** Nothing to fill in: the chat comes from starting the bot, once the channel is saved. */
const props = defineProps<ChannelServiceFormProps<Record<string, never>>>()
const emit = defineEmits<ChannelServiceFormEvents<Record<string, never>>>()

const { t } = useI18n()

const chat = computed(() => props.saved?.readerPart?.telegram?.chat ?? null)

function handleAnother() {
  emit('confirm')
}
</script>

<template>
  <div v-if="chat" class="flex min-w-0 flex-col gap-1.5">
    <p class="settings-label">{{ t('notificationChannels.services.telegram.linkedTo') }}</p>
    <div class="flex min-h-[54px] items-center gap-3 rounded-lg border border-border bg-card py-1.5 ps-3.5 pe-2.5 shadow-xs">
      <component :is="CHAT_ICONS[chat.kind]" :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
      <span class="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere] text-foreground"
        ><bdi>{{ chat.name }}</bdi></span
      >
      <!-- Without the shared channel nothing about this one can change any more. -->
      <Button
        v-if="context.shared"
        size="sm"
        variant="outline"
        type="button"
        class="h-7 shrink-0 rounded-[7px] px-[9px] text-[13px]"
        @click="handleAnother"
      >
        {{ t('notificationChannels.services.telegram.anotherChat') }}
      </Button>
    </div>
  </div>
  <p v-else class="text-[13px] leading-[1.5] text-muted-foreground">{{ t('notificationChannels.services.telegram.linkBefore') }}</p>
</template>
