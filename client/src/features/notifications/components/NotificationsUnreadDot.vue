<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNotifications } from '../composables/useNotifications'

/** A dot on a phone menu button while notifications are unread, since the bell sits behind that button. */
const props = withDefaults(defineProps<{ descriptionId: string; ring?: 'background' | 'shell' }>(), { ring: 'background' })

const { t } = useI18n()
const { visibleUnreadCount } = useNotifications()

const ringClass = computed(() => (props.ring === 'shell' ? 'ring-(--shell-surface)' : 'ring-background'))
</script>

<template>
  <template v-if="visibleUnreadCount > 0">
    <span class="pointer-events-none absolute end-1.5 top-1.5 size-2 rounded-full bg-primary ring-2" :class="ringClass" aria-hidden="true" />
    <span :id="descriptionId" hidden>{{ t('notifications.unreadDescription', { count: visibleUnreadCount }) }}</span>
  </template>
</template>
