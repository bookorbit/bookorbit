<script setup lang="ts">
import { X } from '@lucide/vue'
import type { NotificationItem } from '@bookorbit/types'
import { useNotificationPresentation, type NotificationTone } from '../composables/useNotificationPresentation'
import NotificationCount from './NotificationCount.vue'

const props = defineProps<{ notification: NotificationItem }>()
const emit = defineEmits<{ read: [id: number]; dismiss: [id: number]; navigate: []; openAuthorReport: [] }>()

const ICON_CLASSES: Record<NotificationTone, string> = { error: 'text-destructive', warning: 'text-warning', success: 'text-success' }

const { copy, icon, tone, time, opensAuthorReport, actionLabel, follow } = useNotificationPresentation(() => props.notification)

function handleClick() {
  if (!props.notification.read) emit('read', props.notification.id)
  if (opensAuthorReport.value) emit('openAuthorReport')
  else if (follow()) emit('navigate')
}

function handleDismiss() {
  emit('dismiss', props.notification.id)
}
</script>

<template>
  <div class="group relative" :class="notification.read ? '' : 'bg-primary/6'">
    <button
      type="button"
      class="flex w-full cursor-pointer items-start gap-2.5 px-4 py-2 text-start transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      :aria-haspopup="opensAuthorReport ? 'dialog' : undefined"
      @click="handleClick"
    >
      <component :is="icon" :size="15" class="mt-0.5 shrink-0" :class="ICON_CLASSES[tone]" aria-hidden="true" />
      <span class="min-w-0 flex-1 wrap-anywhere">
        <span class="block text-[13.5px] leading-snug text-foreground" :class="notification.read ? 'font-medium' : 'font-semibold'">
          <span v-if="!notification.read" class="sr-only">{{ $t('notifications.unread') }}</span>
          {{ copy.title }}
          <NotificationCount :count="notification.count" />
        </span>
        <span v-if="copy.message" class="mt-0.5 block text-[12.5px] leading-normal text-muted-foreground">{{ copy.message }}</span>
        <span v-if="opensAuthorReport" class="mt-1 block text-xs font-medium text-foreground underline underline-offset-2">{{ actionLabel }}</span>
      </span>
      <span
        class="min-w-7 shrink-0 whitespace-nowrap text-end text-[11.5px] text-muted-foreground group-focus-within:opacity-0 group-hover:opacity-0 pointer-coarse:me-8 pointer-coarse:group-focus-within:opacity-100 pointer-coarse:group-hover:opacity-100"
      >
        {{ time }}
      </span>
    </button>

    <button
      type="button"
      :aria-label="$t('notifications.dismiss')"
      class="absolute end-2.5 top-1 grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100 pointer-coarse:opacity-100"
      @click="handleDismiss"
    >
      <X :size="14" aria-hidden="true" />
    </button>
  </div>
</template>
