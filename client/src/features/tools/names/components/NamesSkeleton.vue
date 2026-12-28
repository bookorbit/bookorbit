<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{ phone?: boolean }>()

const { t } = useI18n()

/** Uneven, so it reads as names on their way and not as a finished grid. */
const WIDTHS = [38, 26, 44, 31, 22, 40, 28, 35, 24, 42, 30, 37]
</script>

<template>
  <div class="min-h-0 flex-1 overflow-hidden" role="status">
    <span class="sr-only">{{ t('common.loading') }}</span>
    <div v-if="!phone" class="h-10 border-b border-border bg-secondary"></div>
    <div
      v-for="(width, index) in WIDTHS"
      :key="index"
      class="flex items-center gap-7 border-b border-border px-3"
      :class="phone ? 'h-[60px]' : 'h-[41px]'"
      aria-hidden="true"
    >
      <span class="size-4 shrink-0 rounded-xs bg-muted"></span>
      <span class="h-3 animate-pulse rounded-full bg-muted motion-reduce:animate-none" :style="{ width: `${width}%` }"></span>
    </div>
  </div>
</template>
