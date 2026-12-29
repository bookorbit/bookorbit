<script setup lang="ts">
import { computed } from 'vue'
import BrandMark from '@/components/BrandMark.vue'
import { BRAND_WORDMARK } from '@/lib/brand-mark'

const props = withDefaults(defineProps<{ height?: number }>(), { height: 16 })

const width = computed(() => Math.round((props.height * BRAND_WORDMARK.width) / BRAND_WORDMARK.height))
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="width"
    :height="height"
    :viewBox="`0 0 ${BRAND_WORDMARK.width} ${BRAND_WORDMARK.height}`"
    aria-hidden="true"
  >
    <path :d="BRAND_WORDMARK.book" class="fill-current" />
    <BrandMark :x="BRAND_WORDMARK.galaxy.x" :y="BRAND_WORDMARK.galaxy.y" :size="BRAND_WORDMARK.galaxy.size" />
    <path :d="BRAND_WORDMARK.rbit" class="fill-primary" />
  </svg>
</template>
