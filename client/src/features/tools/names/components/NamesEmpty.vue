<script setup lang="ts">
import type { Component } from 'vue'

withDefaults(defineProps<{ icon: Component; title: string; text?: string; good?: boolean }>(), { text: '', good: false })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
    <div class="rounded-full p-3" :class="good ? 'bg-success/12' : 'bg-muted'">
      <component :is="icon" :size="22" class="shrink-0" :class="good ? 'text-success' : 'text-muted-foreground'" aria-hidden="true" />
    </div>
    <div class="space-y-1">
      <p class="text-sm font-medium text-foreground">{{ title }}</p>
      <p v-if="text" class="text-xs text-muted-foreground">{{ text }}</p>
    </div>
    <slot />
  </div>
</template>
