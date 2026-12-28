<script setup lang="ts">
import { computed } from 'vue'
import { emphasisParts } from '../lib/emphasis'

const props = defineProps<{ text: string }>()

const parts = computed(() => emphasisParts(props.text))
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <b v-if="part.strong" class="font-semibold text-foreground">{{ part.text }}</b>
    <template v-else>{{ part.text }}</template>
  </template>
</template>
