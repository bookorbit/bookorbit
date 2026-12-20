<script setup lang="ts">
import { computed, useId, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertCircle } from '@lucide/vue'
import { Skeleton } from '@/components/ui/skeleton'
import { chipStyle } from '../composables/useStatisticsColors'

const props = defineProps<{
  title: string
  icon: Component
  /** Hue turn of the icon chip, as today's cards. */
  hue: number
  loading: boolean
  error: boolean
  /** Height of the loading placeholder, so a loading card holds its place. */
  skeletonHeight?: number
}>()

const { t } = useI18n()
const titleId = useId()
const chip = computed(() => chipStyle(props.hue))
</script>

<template>
  <section
    :aria-labelledby="titleId"
    class="bg-card text-card-foreground flex min-w-0 flex-col rounded-[var(--radius)] border px-[18px] pt-4 pb-[18px] shadow-[var(--elevation-sm)]"
  >
    <div class="flex items-center justify-between gap-3 border-b pb-3.5 max-md:flex-wrap max-md:gap-x-3 max-md:gap-y-2.5">
      <div class="flex min-w-0 items-center gap-3">
        <span class="grid size-9 shrink-0 place-items-center rounded-[calc(var(--radius)-2px)] max-md:size-8" :style="chip">
          <component :is="icon" class="size-[18px] max-md:size-4" aria-hidden="true" />
        </span>
        <div class="min-w-0">
          <h3 :id="titleId" class="text-foreground m-0 text-base leading-[22px] font-semibold tracking-[-0.01em]">{{ title }}</h3>
          <p
            v-if="$slots.insight && !loading && !error"
            class="text-muted-foreground m-0 mt-0.5 text-[13px] leading-[18px] text-pretty [&_b]:text-foreground [&_b]:font-semibold"
          >
            <slot name="insight" />
          </p>
        </div>
      </div>
      <div v-if="$slots.controls && !loading && !error" class="flex shrink-0 items-center max-md:basis-full">
        <slot name="controls" />
      </div>
    </div>

    <div class="mt-4 flex min-h-0 flex-1 flex-col">
      <Skeleton v-if="loading" class="w-full rounded-lg" :style="{ height: `${skeletonHeight ?? 250}px` }" />
      <div v-else-if="error" class="text-muted-foreground flex min-h-[150px] flex-1 flex-col items-center justify-center gap-2" role="status">
        <AlertCircle class="size-[22px]" aria-hidden="true" />
        <p class="text-[13px]">{{ t('statistics.card.loadError') }}</p>
      </div>
      <slot v-else />
    </div>
  </section>
</template>
