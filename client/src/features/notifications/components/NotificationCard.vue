<script setup lang="ts">
import { ArrowRight, X } from '@lucide/vue'
import type { NotificationItem } from '@bookorbit/types'
import { useNotificationPresentation, type NotificationTone } from '../composables/useNotificationPresentation'
import NotificationCount from './NotificationCount.vue'

const props = defineProps<{ notification: NotificationItem }>()
const emit = defineEmits<{ read: [id: number]; dismiss: [id: number]; navigate: []; openAuthorReport: [] }>()

const CARD_CLASSES: Record<NotificationTone, string> = {
  error: 'border-s-destructive bg-destructive/6',
  warning: 'border-s-warning bg-warning/6',
  success: 'border-s-success bg-success/6',
}
const TILE_CLASSES: Record<NotificationTone, string> = {
  error: 'bg-destructive/14 text-destructive',
  warning: 'bg-warning/14 text-warning',
  success: 'bg-success/14 text-success',
}

const { copy, icon, tone, time, link, opensAuthorReport, actionLabel, follow } = useNotificationPresentation(() => props.notification)

function handleOpen() {
  emit('read', props.notification.id)
  if (opensAuthorReport.value) emit('openAuthorReport')
  else if (follow()) emit('navigate')
}

function handleDismiss() {
  emit('dismiss', props.notification.id)
}
</script>

<template>
  <article class="relative flex gap-2.5 rounded-lg border border-s-[3px] border-border py-2.5 ps-2.5 pe-10" :class="CARD_CLASSES[tone]">
    <span class="grid size-7 shrink-0 place-items-center rounded-lg" :class="TILE_CLASSES[tone]">
      <component :is="icon" :size="15" aria-hidden="true" />
    </span>
    <div class="min-w-0 flex-1 wrap-anywhere">
      <p class="text-[13.5px] font-semibold leading-snug text-foreground">
        {{ copy.title }}
        <NotificationCount :count="notification.count" />
      </p>
      <p v-if="copy.message" class="mt-0.5 text-[12.5px] leading-normal text-muted-foreground">{{ copy.message }}</p>
      <div class="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <!-- The pseudo-element stretches the one button over the card, so all of it opens. -->
        <button
          type="button"
          class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-primary/45 px-2.5 py-1 text-[12.5px] font-semibold text-primary transition-colors after:absolute after:inset-0 after:rounded-lg hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :aria-haspopup="opensAuthorReport ? 'dialog' : undefined"
          @click="handleOpen"
        >
          <template v-if="link || opensAuthorReport">
            {{ actionLabel }}
            <ArrowRight :size="13" class="rtl:rotate-180" aria-hidden="true" />
          </template>
          <template v-else>{{ $t('notifications.markRead') }}</template>
        </button>
        <span class="text-[11.5px] text-muted-foreground">{{ time }}</span>
      </div>
    </div>

    <button
      type="button"
      :aria-label="$t('notifications.dismiss')"
      class="absolute end-1.5 top-1.5 z-10 grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="handleDismiss"
    >
      <X :size="14" aria-hidden="true" />
    </button>
  </article>
</template>
