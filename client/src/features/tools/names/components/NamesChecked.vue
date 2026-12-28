<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleCheck } from '@lucide/vue'
import { formatDate } from '@/i18n/formatters'
import { describeDay } from '../lib/since'

const props = defineProps<{ at: string }>()

const { t } = useI18n()

const text = computed(() => {
  const time = formatDate(new Date(props.at), { hour: '2-digit', minute: '2-digit' })
  const day = describeDay(props.at)
  if (day.day === null) return t('tools.names.checked.on', { date: day.date, time })
  return t(`tools.names.checked.${day.day}`, { time })
})
</script>

<template>
  <span class="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
    <CircleCheck :size="13" class="shrink-0 text-success" aria-hidden="true" />
    {{ text }}
  </span>
</template>
