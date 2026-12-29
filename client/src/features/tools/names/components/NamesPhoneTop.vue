<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Plus, Search, X } from '@lucide/vue'
import type { NamesSummary } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { SECTION_ICONS, isRemembered, sectionCount, type NamesSection } from '../lib/kinds'
import KindSheet from './KindSheet.vue'
import NamesSearch from './NamesSearch.vue'

const props = defineProps<{ section: NamesSection; summary: NamesSummary | null; search: string; searchLabel: string; addLabel: string }>()
const emit = defineEmits<{ pick: [section: NamesSection]; search: [value: string]; add: [] }>()

const { t } = useI18n()

const picking = ref(false)
const searching = ref(props.search !== '')
const field = ref<InstanceType<typeof NamesSearch> | null>(null)

const title = computed(() => t(isRemembered(props.section) ? `tools.names.sectionsLong.${props.section}` : `tools.names.sections.${props.section}`))
const count = computed(() => {
  const value = sectionCount(props.section, props.summary)
  return value === null ? '' : formatNumber(value)
})

watch(
  () => props.section,
  () => {
    searching.value = props.search !== ''
  },
)

const SQUARE = 'grid size-11 shrink-0 place-items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

function handleOpenPicker() {
  picking.value = true
}

function handleClosePicker() {
  picking.value = false
}

function handlePick(section: NamesSection) {
  picking.value = false
  if (section !== props.section) emit('pick', section)
}

async function handleOpenSearch() {
  searching.value = true
  await nextTick()
  field.value?.focus()
}

function handleCloseSearch() {
  searching.value = false
  if (props.search) emit('search', '')
}

function handleSearch(value: string) {
  emit('search', value)
}

function handleAdd() {
  emit('add')
}
</script>

<template>
  <div class="flex flex-none gap-2">
    <template v-if="searching">
      <NamesSearch ref="field" :model-value="search" :label="searchLabel" phone class="min-w-0 flex-1" @update:model-value="handleSearch" />
      <button
        type="button"
        :aria-label="t('tools.names.closeSearch')"
        :class="SQUARE"
        class="border border-border bg-card text-foreground"
        @click="handleCloseSearch"
      >
        <X :size="18" class="shrink-0" aria-hidden="true" />
      </button>
    </template>
    <template v-else>
      <button
        type="button"
        aria-haspopup="dialog"
        class="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md border border-border bg-card px-3 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="handleOpenPicker"
      >
        <component :is="SECTION_ICONS[section]" :size="16" class="shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate text-start">{{ title }}</span>
        <span class="text-xs font-medium tabular-nums text-muted-foreground">{{ count }}</span>
        <ChevronDown :size="16" class="shrink-0" aria-hidden="true" />
      </button>
      <button
        v-if="!addLabel || section === 'kept-apart'"
        type="button"
        :aria-label="searchLabel"
        :class="SQUARE"
        class="border border-border bg-card text-foreground"
        @click="handleOpenSearch"
      >
        <Search :size="18" class="shrink-0" aria-hidden="true" />
      </button>
      <button v-if="addLabel" type="button" :aria-label="addLabel" :class="SQUARE" class="bg-primary text-primary-foreground" @click="handleAdd">
        <Plus :size="18" class="shrink-0" aria-hidden="true" />
      </button>
    </template>
  </div>
  <KindSheet v-if="picking" :section="section" :summary="summary" @pick="handlePick" @close="handleClosePicker" />
</template>
