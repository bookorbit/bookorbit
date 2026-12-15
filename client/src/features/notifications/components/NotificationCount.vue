<script setup lang="ts">
defineProps<{ count: number }>()
</script>

<template>
  <span
    v-if="count > 1"
    class="ms-1.5 inline-block rounded-full bg-muted px-1.5 align-[1px] text-[10.5px] font-semibold tabular-nums text-muted-foreground"
    :aria-label="$t('notifications.occurrences', { count })"
  >
    {{ $t('notifications.occurrencesShort', { count }) }}
  </span>
</template>
