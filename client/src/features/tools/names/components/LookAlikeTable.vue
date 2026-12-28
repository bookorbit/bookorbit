<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { EqualNot, GitMerge } from '@lucide/vue'
import type { LookAlikePair, NameId, NameRow } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { pairKey } from '../lib/groups'
import { OPEN_BAR, isRowClick, rowClass, type NamesColumn } from '../lib/table'
import NamesButton from './NamesButton.vue'
import NamesCheckbox from './NamesCheckbox.vue'
import NamesTableFrame from './NamesTableFrame.vue'

const props = defineProps<{
  pairs: readonly LookAlikePair[]
  ticked: (pair: LookAlikePair) => boolean
  openId: NameId | null
  loading: boolean
}>()
const emit = defineEmits<{
  toggle: [pair: LookAlikePair]
  togglePage: []
  open: [id: NameId]
  merge: [pair: LookAlikePair]
  keepApart: [pair: LookAlikePair]
}>()

const { t } = useI18n()

const narrow = computed(() => props.openId !== null)
const columns = computed<NamesColumn[]>(() => {
  const name = { key: 'name', label: t('tools.names.columns.name') }
  const other = { key: 'other', label: t('tools.names.columns.looksLike') }
  return narrow.value
    ? [
        { key: 'tick', width: 8 },
        { ...name, width: 46 },
        { ...other, width: 46 },
      ]
    : [
        { key: 'tick', width: 5, px: 44 },
        { ...name, width: 29.5 },
        { ...other, width: 43 },
        { key: 'actions', width: 22.5, px: 214, end: true },
      ]
})

const isOpen = (pair: LookAlikePair): boolean => props.openId !== null && (pair.name.id === props.openId || pair.other.id === props.openId)
const sides = (pair: LookAlikePair): NameRow[] => [pair.name, pair.other]

function handleTogglePage() {
  emit('togglePage')
}

function handleToggle(pair: LookAlikePair) {
  emit('toggle', pair)
}

function handleOpen(id: NameId) {
  emit('open', id)
}

function handleRowClick(event: MouseEvent, pair: LookAlikePair) {
  if (isRowClick(event)) emit('open', pair.name.id)
}

function handleMerge(pair: LookAlikePair) {
  emit('merge', pair)
}

function handleKeepApart(pair: LookAlikePair) {
  emit('keepApart', pair)
}
</script>

<template>
  <NamesTableFrame :columns="columns" :label="t('tools.names.filters.similar')" :busy="loading">
    <template #head-tick>
      <NamesCheckbox :checked="false" :label="t('tools.names.selection.togglePage')" @toggle="handleTogglePage" />
    </template>
    <template #head-actions>
      <span class="sr-only">{{ t('tools.names.columns.actions') }}</span>
    </template>

    <tr v-for="pair in pairs" :key="pairKey(pair)" :class="rowClass({ open: isOpen(pair), on: ticked(pair) })" @click="handleRowClick($event, pair)">
      <td class="px-3" :class="isOpen(pair) ? OPEN_BAR : ''">
        <NamesCheckbox
          :checked="ticked(pair)"
          :label="t('tools.names.similar.selectPair', { first: pair.name.name, second: pair.other.name })"
          @toggle="handleToggle(pair)"
        />
      </td>
      <td v-for="side in sides(pair)" :key="side.id" class="px-3">
        <span class="flex items-baseline gap-2">
          <button
            type="button"
            class="min-w-0 truncate rounded-xs text-start font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :title="side.name"
            @click="handleOpen(side.id)"
          >
            {{ side.name }}
          </button>
          <span class="text-xs tabular-nums text-muted-foreground">{{ formatNumber(side.bookCount) }}</span>
        </span>
      </td>
      <td v-if="!narrow" class="px-3 text-end">
        <div class="flex items-center justify-end gap-1.5">
          <NamesButton :label="t('tools.names.actions.mergeNow')" size="row" :icon="GitMerge" @click="handleMerge(pair)" />
          <NamesButton :label="t('tools.names.actions.keep-apart')" size="row" :icon="EqualNot" @click="handleKeepApart(pair)" />
        </div>
      </td>
    </tr>

    <template #strip><slot name="strip" /></template>
  </NamesTableFrame>
</template>
