<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{
  icon: Component
  title: string
  text: string
}>()
</script>

<template>
  <div class="text-muted-foreground grid min-h-[150px] flex-1 place-content-center justify-items-center gap-2 p-4 text-center text-[13px]">
    <component :is="icon" class="size-[22px]" aria-hidden="true" />
    <b class="text-foreground text-[13.5px] font-semibold">{{ title }}</b>
    <span>{{ text }}</span>
  </div>
</template>
