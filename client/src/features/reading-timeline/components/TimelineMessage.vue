<script setup lang="ts">
import type { Component } from 'vue'

defineProps<{ icon: Component; title: string; body: string }>()
</script>

<template>
  <div class="grid justify-items-center gap-2 px-6 pt-24 pb-[120px] text-center">
    <component :is="icon" class="mb-1 size-[26px] text-muted-foreground" aria-hidden="true" />
    <p class="text-[15px] font-[650] text-foreground">{{ title }}</p>
    <p class="mb-2 max-w-[44ch] text-[13px] leading-[19px] text-muted-foreground">{{ body }}</p>
    <slot />
  </div>
</template>
