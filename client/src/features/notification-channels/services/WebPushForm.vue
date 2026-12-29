<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { CHANNEL_LIMITS } from '@bookorbit/types'

const { t } = useI18n()
</script>

<template>
  <p class="text-[13px] leading-[1.5] text-muted-foreground">
    {{ t('notificationChannels.services.web_push.explains', { days: CHANNEL_LIMITS.deviceDays }) }}
  </p>
</template>
