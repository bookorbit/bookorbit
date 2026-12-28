<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { describeDay } from '../lib/since'

const props = defineProps<{ since: string | null }>()

const { t } = useI18n()

const text = computed(() => {
  if (!props.since) return ''
  const day = describeDay(props.since)
  return day.day ? t(`tools.names.${day.day}`) : day.date
})
</script>

<template>
  <span class="text-muted-foreground">{{ text }}</span>
</template>
