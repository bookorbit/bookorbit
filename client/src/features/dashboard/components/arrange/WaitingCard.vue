<script setup lang="ts">
import { useDashboardLabels } from '../../composables/useDashboardLabels'
import { WIDGET_ICONS } from '../../lib/widget-icons'
import type { DashboardWidgetType } from '../../lib/widget-lineup'

/** Keeps the place of a card that has nothing to show yet, and says what brings it onto the page. */
const props = defineProps<{ type: DashboardWidgetType }>()

const { widgetName, widgetWait } = useDashboardLabels()
</script>

<template>
  <section
    class="flex h-55 flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-primary/60 bg-card/30 px-6 text-center"
  >
    <component :is="WIDGET_ICONS[props.type]" :size="22" class="text-primary" aria-hidden="true" />
    <p class="text-[15px] font-semibold text-foreground">{{ widgetName(props.type) }}</p>
    <p class="max-w-64 text-[13px] leading-snug text-balance text-muted-foreground">{{ widgetWait(props.type) }}</p>
  </section>
</template>
