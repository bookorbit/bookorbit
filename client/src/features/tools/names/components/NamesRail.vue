<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import type { NamesSummary } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { NAME_KINDS, REMEMBERED_SECTIONS, SECTION_ICONS, sectionCount, type NamesSection } from '../lib/kinds'

const props = defineProps<{
  section: NamesSection
  summary: NamesSummary | null
  locationOf: (section: NamesSection) => RouteLocationRaw
}>()

const { t } = useI18n()

interface RailRow {
  section: NamesSection
  count: string
  to: RouteLocationRaw
}

function toRow(section: NamesSection): RailRow {
  const count = sectionCount(section, props.summary)
  return { section, count: count === null ? '' : formatNumber(count), to: props.locationOf(section) }
}

const parts = computed(() => [
  { key: 'names', heading: t('tools.names.types'), rows: NAME_KINDS.map(toRow) },
  {
    key: 'remembered',
    heading: t('tools.names.remembered'),
    rows: REMEMBERED_SECTIONS.filter((section) => props.summary === null || sectionCount(section, props.summary) !== null).map(toRow),
  },
])
</script>

<template>
  <nav :aria-label="t('tools.names.railLabel')" class="flex w-[200px] shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-border p-2">
    <template v-for="part in parts" :key="part.key">
      <p
        class="px-2.5 pb-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase"
        :class="part.key === 'names' ? 'pt-2' : 'mt-4 border-t border-border pt-4'"
      >
        {{ part.heading }}
      </p>
      <RouterLink
        v-for="row in part.rows"
        :key="row.section"
        :to="row.to"
        class="flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        :class="row.section === section ? 'bg-primary/10 font-semibold text-primary' : 'font-medium text-foreground hover:bg-accent'"
        :aria-current="row.section === section ? 'page' : undefined"
      >
        <component :is="SECTION_ICONS[row.section]" :size="16" class="shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate">{{ t(`tools.names.sections.${row.section}`) }}</span>
        <span class="text-xs tabular-nums" :class="row.section === section ? 'text-primary' : 'text-muted-foreground'">{{ row.count }}</span>
      </RouterLink>
    </template>
  </nav>
</template>
