<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeftRight } from '@lucide/vue'
import type { EntityType, NameId } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import type { CheckedGroup } from '../composables/useSameNameGroups'
import type { PickedState } from '../composables/usePicked'
import { OPEN_BAR, isRowClick, rowClass, type NameAction, type NamesColumn } from '../lib/table'
import NameJoins from './NameJoins.vue'
import NameRowMenu from './NameRowMenu.vue'
import NamesCheckbox from './NamesCheckbox.vue'
import NamesIconButton from './NamesIconButton.vue'
import NamesTableFrame from './NamesTableFrame.vue'

const props = defineProps<{
  kind: EntityType
  groups: readonly CheckedGroup[]
  state: PickedState
  openId: NameId | null
  loading: boolean
}>()
const emit = defineEmits<{
  toggle: [key: string]
  toggleAll: []
  swap: [key: string]
  open: [id: NameId]
  act: [action: NameAction, group: CheckedGroup]
}>()

const { t } = useI18n()

const narrow = computed(() => props.openId !== null)
const columns = computed<NamesColumn[]>(() => {
  const keep = { key: 'keep', label: t('tools.names.columns.keep') }
  const joins = { key: 'joins', label: t('tools.names.columns.joins') }
  return narrow.value
    ? [
        { key: 'tick', width: 8 },
        { ...keep, width: 42 },
        { ...joins, width: 50 },
      ]
    : [
        { key: 'tick', width: 5, px: 44 },
        { ...keep, width: 31 },
        { ...joins, width: 38 },
        { key: 'books', width: 9, px: 84, end: true, label: t('tools.names.columns.books') },
        { key: 'actions', width: 17, px: 84, end: true },
      ]
})

const MENU: readonly NameAction[] = ['open', 'merge', 'keep-apart']

const isOpen = (group: CheckedGroup): boolean => props.openId !== null && [group.keep, ...group.rest].some((row) => row.id === props.openId)

function handleToggleAll() {
  emit('toggleAll')
}

function handleToggle(group: CheckedGroup) {
  emit('toggle', group.key)
}

function handleSwap(group: CheckedGroup) {
  emit('swap', group.key)
}

function handleOpen(id: NameId) {
  emit('open', id)
}

function handleRowClick(event: MouseEvent, group: CheckedGroup) {
  if (isRowClick(event)) emit('open', group.keep.id)
}

function handlePick(action: NameAction, group: CheckedGroup) {
  if (action === 'open') emit('open', group.keep.id)
  else emit('act', action, group)
}
</script>

<template>
  <NamesTableFrame :columns="columns" :label="t('tools.names.filters.same')" :busy="loading">
    <template #head-tick>
      <NamesCheckbox :checked="state === 'all'" :mixed="state === 'some'" :label="t('tools.names.same.toggleAll')" @toggle="handleToggleAll" />
    </template>
    <template #head-actions>
      <span class="sr-only">{{ t('tools.names.columns.actions') }}</span>
    </template>

    <tr v-for="group in groups" :key="group.key" :class="rowClass({ open: isOpen(group) })" @click="handleRowClick($event, group)">
      <td class="px-3" :class="isOpen(group) ? OPEN_BAR : ''">
        <NamesCheckbox :checked="group.ticked" :label="t('tools.names.select', { name: group.keep.name })" @toggle="handleToggle(group)" />
      </td>
      <td class="px-3">
        <button
          type="button"
          class="block max-w-full truncate rounded-xs text-start font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :title="group.keep.name"
          @click="handleOpen(group.keep.id)"
        >
          {{ group.keep.name }}
        </button>
      </td>
      <td class="px-3"><NameJoins :names="group.rest.map((row) => row.name)" /></td>
      <td v-if="!narrow" class="px-3 text-end">
        <span class="tabular-nums" :class="group.bookCount > 0 ? 'text-foreground' : 'text-muted-foreground'">{{
          formatNumber(group.bookCount)
        }}</span>
      </td>
      <td v-if="!narrow" class="px-3 text-end">
        <div class="flex items-center justify-end gap-0.5">
          <NamesIconButton :icon="ArrowLeftRight" :label="t('tools.names.same.swap', { name: group.keep.name })" @click="handleSwap(group)" />
          <NameRowMenu :id="group.keep.id" :kind="kind" :name="group.keep.name" :actions="MENU" @pick="(action) => handlePick(action, group)" />
        </div>
      </td>
    </tr>
  </NamesTableFrame>
</template>
