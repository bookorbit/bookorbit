<script setup lang="ts">
import { BRAND_GALAXY } from '@/lib/brand-mark'

withDefaults(defineProps<{ size?: number }>(), { size: 24 })
</script>

<template>
  <svg xmlns="http://www.w3.org/2000/svg" :width="size" :height="size" viewBox="0 0 24 24" stroke-linejoin="round" aria-hidden="true">
    <path v-for="arm in BRAND_GALAXY.arms" :key="arm" :d="arm" :stroke-width="BRAND_GALAXY.armStroke" class="fill-primary stroke-primary" />
    <!-- Bright only on dark grounds: a dark core on a light ground reads as an eye. -->
    <circle cx="12" cy="12" :r="BRAND_GALAXY.coreRadius" class="fill-primary dark:fill-current" />
  </svg>
</template>
