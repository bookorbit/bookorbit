<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { SHADE_CLASSES } from '../lib/timeline-styles'

const { t } = useI18n()
</script>

<template>
  <p class="flex items-center justify-end gap-[3px] text-[11px] text-muted-foreground" aria-hidden="true">
    <span class="me-1">{{ t('readingTimeline.calendar.less') }}</span>
    <span v-for="shade in SHADE_CLASSES" :key="shade" class="size-2.5 rounded-[3px]" :class="shade" />
    <span class="ms-1">{{ t('readingTimeline.calendar.more') }}</span>
  </p>
</template>
